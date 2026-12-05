// 一期 A 内部收割（harvest）：每周扫描 devices / service_order_devices 出现过的型号字符串，
// 走与 suggest 同口径的目录匹配（findCatalogMatch：标准型号 / PN / 别名），匹配不上的是候选——
// - 出现次数 ≥2 且品牌/类别推断有把握（命中具体型号家族正则，非品牌词兜底）→ 新增进 catalog
//   （source_provider='harvest'，只 INSERT IGNORE 新增，不改不删现有行；同时补别名）
// - 出现 1 次或推断没把握 → 落 device_model_catalog_pending 待审清单，周报列出，不静默丢弃
// 铁律：对 devices / service_order_devices 只读，绝不回写。
const { query: defaultQuery } = require('../../config/db')
const {
  ensureDeviceModelCatalogTable,
  ensureDeviceModelAliasesTable,
  ensureDeviceModelCatalogPendingTable,
} = require('./schema')
const { normalizeAlias, deduplicateAliases } = require('./normalize')
const { findCatalogMatch, extractKnownModel, aliasesForCandidate } = require('./asset-normalization')
const { writeSyncReport } = require('./report')

const catalogCategories = new Set(['server', 'storage', 'network'])
const HARVEST_CONFIDENCE = 0.6
const MIN_AUTO_OCCURRENCES = 2

function normalizeObserved(value) {
  return String(value || '').trim().replace(/\s+/g, ' ')
}

// 观察到的型号字符串与出现次数：设备数 + 工单关联数（只读）
async function collectObservedModels(runQuery) {
  const rows = await runQuery(
    `SELECT d.model AS model,
            COUNT(DISTINCT d.id) AS device_count,
            COUNT(DISTINCT sod.service_order_id) AS order_count
     FROM devices d
     LEFT JOIN service_order_devices sod ON sod.device_id = d.id
     WHERE d.model IS NOT NULL AND TRIM(d.model) <> ''
     GROUP BY d.model
     ORDER BY (COUNT(DISTINCT d.id) + COUNT(DISTINCT sod.service_order_id)) DESC
     LIMIT 2000`,
  )
  return (Array.isArray(rows) ? rows : []).map((row) => ({
    model: normalizeObserved(row.model),
    deviceCount: Number(row.device_count || 0),
    orderCount: Number(row.order_count || 0),
    occurrences: Number(row.device_count || 0) + Number(row.order_count || 0),
  })).filter((row) => row.model)
}

function classifyCandidate(parsed) {
  if (!parsed) return { confident: false, reason: 'no_inference' }
  if (parsed.genericFallback) return { confident: false, reason: 'low_confidence', parsed }
  if (!parsed.brand || !catalogCategories.has(parsed.category) || !parsed.canonicalModel) {
    return { confident: false, reason: 'low_confidence', parsed }
  }
  return { confident: true, parsed }
}

// 新增 catalog 行 + 别名；已存在（唯一键冲突）则不动（铁律：只新增）
async function insertHarvestEntry(runQuery, candidate, observed) {
  const inserted = await runQuery(
    `INSERT IGNORE INTO device_model_catalog (
       brand, category, canonical_model, part_number, source_provider, source_reference,
       confidence, is_active, synced_at
     ) VALUES (
       :brand, :category, :canonicalModel, :partNumber, 'harvest', :sourceReference,
       :confidence, 1, CURRENT_TIMESTAMP
     )`,
    {
      brand: candidate.brand,
      category: candidate.category,
      canonicalModel: candidate.canonicalModel,
      partNumber: candidate.partNumber || null,
      sourceReference: 'harvest:devices',
      confidence: HARVEST_CONFIDENCE,
    },
  )
  if (!inserted || Number(inserted.affectedRows || 0) === 0) return null

  const rows = await runQuery(
    `SELECT id FROM device_model_catalog
     WHERE brand = :brand AND category = :category AND canonical_model = :canonicalModel
     LIMIT 1`,
    { brand: candidate.brand, category: candidate.category, canonicalModel: candidate.canonicalModel },
  )
  const catalogId = rows?.[0]?.id
  if (!catalogId) return null

  let aliasCount = 0
  for (const alias of aliasesForCandidate(candidate, observed.model)) {
    const normalizedAlias = normalizeAlias(alias)
    if (!normalizedAlias) continue
    const aliasInsert = await runQuery(
      `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
       VALUES (:catalogId, :normalizedAlias, 'approved-v1')`,
      { catalogId, normalizedAlias },
    )
    if (Number(aliasInsert?.affectedRows || 0) > 0) aliasCount += 1
  }
  return { catalogId, aliasCount }
}

// 返回 { added }：added=true 表示本次新入待审清单（已存在的只刷新次数与推断，status 不动，dismissed 不复活）
async function upsertPending(runQuery, observed, reason, parsed) {
  const model = observed.model.slice(0, 255)
  const fields = {
    model,
    occurrences: observed.occurrences,
    brand: parsed?.brand || null,
    category: parsed?.category || null,
    inferredModel: parsed?.canonicalModel || null,
    reason,
  }
  const existing = await runQuery(
    `SELECT id FROM device_model_catalog_pending WHERE observed_model = :model LIMIT 1`,
    { model },
  )
  if (Array.isArray(existing) && existing.length) {
    await runQuery(
      `UPDATE device_model_catalog_pending
       SET occurrences = :occurrences,
           inferred_brand = :brand,
           inferred_category = :category,
           inferred_model = :inferredModel,
           reason = :reason
       WHERE observed_model = :model`,
      fields,
    )
    return { added: false }
  }
  await runQuery(
    `INSERT INTO device_model_catalog_pending (
       observed_model, occurrences, inferred_brand, inferred_category, inferred_model, reason
     ) VALUES (
       :model, :occurrences, :brand, :category, :inferredModel, :reason
     )`,
    fields,
  )
  return { added: true }
}

async function countPending(runQuery) {
  const rows = await runQuery(
    `SELECT COUNT(*) AS n FROM device_model_catalog_pending WHERE status = 'pending'`,
  )
  return Number(rows?.[0]?.n || 0)
}

// deps 可注入（测试用）：query / matchModel / parseModel / ensureSchema / writeReport
async function harvestSync(options = {}) {
  const runQuery = options.query || defaultQuery
  const matchModel = options.matchModel || findCatalogMatch
  const parseModel = options.parseModel || ((model) => extractKnownModel(model, ''))
  const ensureSchema = options.ensureSchema || (async () => {
    await ensureDeviceModelCatalogTable()
    await ensureDeviceModelAliasesTable()
    await ensureDeviceModelCatalogPendingTable()
  })
  const writeReport = options.writeReport || writeSyncReport

  await ensureSchema()

  const observed = await collectObservedModels(runQuery)
  const report = {
    scope: options.scope || 'approved-v1',
    observedCount: observed.length,
    matchedCount: 0,
    ambiguous: [],
    insertedCount: 0,
    inserted: [],
    pendingAddedCount: 0,
    pendingAdded: [],
    pendingTotal: 0,
    errors: [],
  }

  for (const entry of observed) {
    let matched = null
    try {
      matched = await matchModel(entry.model)
    } catch (error) {
      // 匹配到多个标准型号：不是候选，列入周报供人工梳理别名
      report.ambiguous.push({ model: entry.model, occurrences: entry.occurrences, message: error.message })
      continue
    }
    if (matched) {
      report.matchedCount += 1
      continue
    }

    const parsed = parseModel(entry.model)
    const verdict = classifyCandidate(parsed)

    if (entry.occurrences >= MIN_AUTO_OCCURRENCES && verdict.confident) {
      try {
        const inserted = await insertHarvestEntry(runQuery, verdict.parsed, entry)
        if (inserted) {
          report.insertedCount += 1
          report.inserted.push({
            model: verdict.parsed.canonicalModel,
            brand: verdict.parsed.brand,
            category: verdict.parsed.category,
            partNumber: verdict.parsed.partNumber || '',
            observedModel: entry.model,
            occurrences: entry.occurrences,
            aliasesAdded: inserted.aliasCount,
          })
          continue
        }
        // 唯一键已存在（例如历史人工录入同型号）：不算新增，也不进待审
        report.matchedCount += 1
        continue
      } catch (error) {
        report.errors.push({ model: entry.model, message: error.message })
        continue
      }
    }

    const reason = entry.occurrences < MIN_AUTO_OCCURRENCES ? 'single_occurrence' : verdict.reason
    const { added } = await upsertPending(runQuery, entry, reason, verdict.parsed || parsed)
    if (added) {
      report.pendingAddedCount += 1
      report.pendingAdded.push({
        model: entry.model,
        occurrences: entry.occurrences,
        reason,
        inferred: verdict.parsed
          ? { brand: verdict.parsed.brand, category: verdict.parsed.category, canonicalModel: verdict.parsed.canonicalModel }
          : null,
      })
    }
  }

  report.pendingTotal = await countPending(runQuery)

  const paths = writeReport('harvest', { status: report.errors.length ? 'partial' : 'ok', summary: report })
  report.reportPath = paths.latestPath
  console.log(`[device-model-catalog] harvest 完成：观察 ${report.observedCount}，已匹配 ${report.matchedCount}，新增 ${report.insertedCount}，待审新增 ${report.pendingAddedCount}（累计 ${report.pendingTotal}），歧义 ${report.ambiguous.length}，错误 ${report.errors.length}`)
  return report
}

module.exports = {
  harvestSync,
  collectObservedModels,
  classifyCandidate,
  MIN_AUTO_OCCURRENCES,
  HARVEST_CONFIDENCE,
}
