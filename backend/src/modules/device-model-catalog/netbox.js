// NetBox 社区设备型号库同步源（三期，source_provider='netbox'）
// 上游：netbox-community/devicetype-library（CC0），device-types/<厂商>/<型号>.yaml，
// 字段 manufacturer / model / part_number / slug。
// 拉取通道：api.github.com 取 commit sha（版本标记）→ jsDelivr data API 取文件树 →
// cdn.jsdelivr.net 逐文件抓取（正式服腾讯云实测 codeload tarball 为 1GB+ 含 elevation-images 不可行）。
// 过滤宁缺毋滥：现库品牌集合 ∪ 设备档案品牌为范围基准；排除摄像头/配线架/PDU 等非 IT 设备；
// 无 model 字段或纯料号形态跳过；category 推断不出跳过（不硬塞待审）。
// 命名统一（唯一授权的铁律例外）：精确匹配且 canonical 型号部分与 NetBox model 原文不一致 →
// 改名 canonical（品牌 + NetBox model 原文）+ 旧 canonical 登记为别名（provider_scope='netbox'）+
// 记入对账清单；近似匹配（差字母/差变体/缩写差异）→ 不改名不新建，进待审表（netbox_near_match +
// 候选条目 id）；完全匹配不上 → 新建 confidence 0.85。
// 上游改写法不自动跟随：已有 netbox 改名别名的条目不再改名，只加新写法别名并在周报列出。
const { parse: parseYaml } = require('yaml')
const { query: defaultQuery } = require('../../config/db')
const {
  ensureDeviceModelCatalogTable,
  ensureDeviceModelAliasesTable,
  ensureDeviceModelCatalogPendingTable,
  ensurePendingCandidateColumn,
} = require('./schema')
const { normalizeAlias, deduplicateAliases } = require('./normalize')
const { findCatalogMatch, inferBrandCategory } = require('./asset-normalization')
const { getProvider, getNetworkGuardrail } = require('./provider-registry')
const { writeSyncReport, reportDir } = require('./report')

const NETBOX_CONFIDENCE = 0.85
const REPO = 'netbox-community/devicetype-library'
const CONCURRENCY = 12
const FETCH_TIMEOUT_MS = 60000
const MAX_LIST_ITEMS = 500

// 非 IT 设备关键词（摄像头/配线架/机柜/PDU/线缆等），命中排除
const NON_IT_PATTERN = /\b(camera|bullet|dome|ptz|nvr|patch\s*panel|pdu|cable|cabinet|rack\s*mount|bracket|kvm)\b/i
// 纯料号形态（如 IBM 00P3663：数字+字母+数字），或无 model 字段 → 跳过
const PART_NUMBER_ONLY_PATTERN = /^[0-9]+[A-Z]+[0-9]+[A-Z0-9]*$|^\d{5,}$/

// ---------- 拉取层 ----------

async function fetchJson(fetchImpl, url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'OMS-Platform/1.0 device-model-catalog-sync', accept: 'application/json' },
    })
    if (!response.ok) throw new Error(`${url}：HTTP ${response.status}`)
    return await response.json()
  } finally {
    clearTimeout(timer)
  }
}

async function fetchText(fetchImpl, url) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetchImpl(url, {
      signal: controller.signal,
      headers: { 'user-agent': 'OMS-Platform/1.0 device-model-catalog-sync' },
    })
    if (!response.ok) throw new Error(`${url}：HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timer)
  }
}

// commit sha：api.github.com（正式服实测可直连）
async function fetchCommitSha(fetchImpl) {
  const data = await fetchJson(fetchImpl, `https://api.github.com/repos/${REPO}/commits/master?per_page=1`)
  const sha = String(data?.sha || '').trim()
  if (!sha) throw new Error('api.github.com 未返回 commit sha')
  return sha
}

// 文件树：jsDelivr data API（structure=flat），失败回退 GitHub git trees API
async function fetchDeviceTypePaths(fetchImpl, sha) {
  try {
    const data = await fetchJson(fetchImpl, `https://data.jsdelivr.com/v1/packages/gh/${REPO}@${sha}?structure=flat`)
    const files = (data?.files || []).map((f) => String(f?.name || ''))
    const paths = files
      .map((name) => name.replace(/^\//, ''))
      .filter((name) => /^device-types\/[^/]+\/[^/]+\.(ya?ml)$/i.test(name))
    if (!paths.length) throw new Error('jsDelivr 文件树为空')
    return { paths, channel: `jsDelivr tree @${sha.slice(0, 12)}` }
  } catch (error) {
    const data = await fetchJson(fetchImpl, `https://api.github.com/repos/${REPO}/git/trees/${sha}?recursive=1`)
    const paths = (data?.tree || [])
      .map((node) => String(node?.path || ''))
      .filter((name) => /^device-types\/[^/]+\/[^/]+\.(ya?ml)$/i.test(name))
    if (!paths.length) throw new Error(`jsDelivr 失败（${error.message}）且 GitHub trees 为空`)
    return { paths, channel: `GitHub trees API @${sha.slice(0, 12)}` }
  }
}

// 并发抓取 YAML 正文（cdn.jsdelivr.net），单文件失败跳过并计数
async function fetchYamlBatch(fetchImpl, sha, paths) {
  const contents = new Map()
  const failed = []
  let cursor = 0
  async function worker() {
    while (cursor < paths.length) {
      const path = paths[cursor]
      cursor += 1
      let content = null
      for (let attempt = 0; attempt < 2 && content === null; attempt += 1) {
        try {
          content = await fetchText(fetchImpl, `https://cdn.jsdelivr.net/gh/${REPO}@${sha}/${path}`)
        } catch { /* 重试一次后放弃 */ }
      }
      if (content === null) failed.push(path)
      else contents.set(path, content)
    }
  }
  await Promise.all(Array.from({ length: CONCURRENCY }, () => worker()))
  return { contents, failed }
}

// ---------- 过滤层 ----------

// 范围基准：现库品牌集合 ∪ 正式服设备档案中出现过的品牌（devices 只读）
async function resolveScopeBrands(runQuery) {
  const brands = new Set()
  const catalogRows = await runQuery(`SELECT DISTINCT brand FROM device_model_catalog WHERE is_active = 1`)
  for (const row of catalogRows || []) {
    if (row?.brand) brands.add(String(row.brand))
  }
  const deviceRows = await runQuery(`SELECT DISTINCT model FROM devices WHERE model IS NOT NULL AND model <> ''`)
  for (const row of deviceRows || []) {
    const inferred = inferBrandCategory(String(row?.model || ''))
    if (inferred?.brand) brands.add(inferred.brand)
  }
  return brands
}

// NetBox 目录名 → 现库品牌（目录名通常是 manufacturer 原文，如 HPE/Dell/Fortinet/HITACHI）
function resolveDirBrand(dirName, scopeBrands) {
  const lower = String(dirName || '').toLowerCase()
  for (const brand of scopeBrands) {
    if (brand.toLowerCase() === lower) return brand
  }
  // 常见别名：HITACHI→HDS（Hitachi Vantara 存储）、HP→HPE
  const aliases = { hitachi: 'HDS', hp: 'HPE' }
  const mapped = aliases[lower]
  if (mapped && scopeBrands.has(mapped)) return mapped
  return null
}

// 单个 YAML 的分类判定：返回 process（含 brand/category/model）或 skip（含 reason）
function classifyEntry(doc, dirBrand, scopeBrands) {
  const manufacturer = String(doc?.manufacturer || dirBrand || '').trim()
  const model = String(doc?.model || '').trim()
  const partNumber = String(doc?.part_number || '').trim()
  const slug = String(doc?.slug || '').trim()

  // 品牌解析：以 YAML manufacturer 为准，用现库推断规则归一
  const inferred = inferBrandCategory(`${manufacturer} ${model || partNumber}`)
  const brand = inferred?.brand || (scopeBrands.has(manufacturer) ? manufacturer : null)
  if (!brand || !scopeBrands.has(brand)) {
    return { action: 'skip', reason: 'vendor_out_of_scope', manufacturer }
  }
  if (!model) {
    return { action: 'skip', reason: 'no_model_field', manufacturer, brand }
  }
  if (PART_NUMBER_ONLY_PATTERN.test(model)) {
    return { action: 'skip', reason: 'no_model_field', manufacturer, brand, model }
  }
  if (NON_IT_PATTERN.test(model) || NON_IT_PATTERN.test(partNumber)) {
    return { action: 'skip', reason: 'non_it_gear', manufacturer, brand, model }
  }
  const category = inferred?.brand === brand ? inferred.category : inferBrandCategory(`${brand} ${model}`)?.category
  if (!category) {
    return { action: 'skip', reason: 'category_unknown', manufacturer, brand, model }
  }
  return { action: 'process', brand, category, model, partNumber, slug }
}

// ---------- 匹配层 ----------

// 紧凑形态（忽略空格/连字符/大小写差异）用于近似检测
function compactForm(text) {
  return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '')
}

// 编辑距离（上限剪枝）：≤max 视为近似
function levenshteinWithin(a, b, max = 2) {
  if (a === b) return 0
  const la = a.length
  const lb = b.length
  if (Math.abs(la - lb) > max) return max + 1
  let prev = Array.from({ length: lb + 1 }, (_, j) => j)
  for (let i = 1; i <= la; i += 1) {
    const curr = [i]
    let rowMin = i
    for (let j = 1; j <= lb; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      curr[j] = Math.min(prev[j - 1] + cost, prev[j] + 1, curr[j - 1] + 1)
      if (curr[j] < rowMin) rowMin = curr[j]
    }
    if (rowMin > max) return max + 1
    prev = curr
  }
  return prev[lb]
}

// 变体核：在原始字符串上递归剥尾部变体标记（-V2/-A1/裸 -A/-EI/-X 等），再紧凑比较。
// 必须先剥再紧凑：紧凑形态下「asa5506」会被误识别为 a\d+ 变体尾（实测踩坑），分隔符才是变体边界的可靠依据
function variantCore(text) {
  let core = String(text || '')
  const re = /[-\s]?(v\d+|a\d+|a|ei|x)$/i
  let next = core.replace(re, '')
  while (next !== core) {
    core = next
    next = core.replace(re, '')
  }
  return compactForm(core)
}

// 数字序列：近似必须数字一致——ASA5505 对 ASA5506-X 差的是数字，属不同型号而非写法差异
function digitsOf(text) {
  return String(text || '').replace(/\D/g, '')
}

// 近似候选：同品牌现库条目中，紧凑相等 / 变体核相等（-V2、-A1 等变体有无）/
// 编辑距离 ≤2 且数字序列一致（S6720S 对 S6720、FG-100E 对 FG-100F 这类字母写法差异）
function findNearCandidate(entries, model) {
  const target = compactForm(model)
  if (target.length < 5) return null
  const targetCore = variantCore(model)
  const targetDigits = digitsOf(target)
  for (const entry of entries) {
    const partOriginal = String(entry.canonical_model || '').replace(/^[^ ]+\s/, '')
    const part = compactForm(partOriginal)
    if (!part || part.length < 5) continue
    if (part === target) return entry
    if (variantCore(partOriginal) === targetCore) return entry
    if (digitsOf(part) === targetDigits && levenshteinWithin(target, part, 2) <= 2) return entry
  }
  return null
}

// slug 还原写法（fortinet-fap-231k → fap 231k），与 model 不同时登记为别名
function slugModelWriting(slug, brand) {
  const s = String(slug || '').toLowerCase()
  const brandSlug = brand.toLowerCase().replace(/[^a-z0-9]+/g, '')
  const stripped = s.startsWith(brandSlug) ? s.slice(brandSlug.length).replace(/^-/, '') : s
  return stripped.replace(/[-_]+/g, ' ').trim()
}

// 同族品牌别名：NetBox manufacturer 与现库品牌分家（Dell PowerVault 在现库挂在 Dell EMC）
// 匹配时按同族候选再试一次，但命中不同品牌只进待审不改名（rn dry-run 实测：否则 Dell PowerVault 会被错改品牌）
const BRAND_FAMILY_ALIASES = {
  Dell: ['Dell EMC'],
  'Dell EMC': ['Dell'],
  HPE: ['HP'],
  HP: ['HPE'],
}

// 部分 NetBox YAML 的 model 自带品牌前缀（如 Huawei S6730-S24X6Q），剥掉避免「Huawei Huawei …」双重前缀
function stripBrandPrefix(model, brand) {
  const m = String(model || '').trim()
  const prefix = new RegExp(`^${brand.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b[\\s-]+`, 'i')
  return prefix.test(m) ? m.replace(prefix, '').trim() : m
}

// ---------- 主流程 ----------

async function netboxSync(options = {}) {
  const provider = getProvider('netbox')
  const runQuery = options.query || defaultQuery
  const matchModel = options.matchModel || findCatalogMatch
  const fetchImpl = options.fetch || globalThis.fetch
  const ensureSchema = options.ensureSchema || (async () => {
    await ensureDeviceModelCatalogTable()
    await ensureDeviceModelAliasesTable()
    await ensureDeviceModelCatalogPendingTable()
    await ensurePendingCandidateColumn()
  })
  const writeReport = options.writeReport || writeSyncReport
  const dryRun = Boolean(options.dryRun)
  const startedAt = new Date()

  if (getNetworkGuardrail()) {
    const report = { status: 'network_disabled', message: 'DEVICE_MODEL_SYNC_DISABLE_NETWORK=1' }
    writeReport('netbox', report)
    return report
  }

  await ensureSchema()

  const summary = {
    dryRun,
    channel: null,
    sha: null,
    fetchedFiles: 0,
    fetchFailedFiles: 0,
    scopeBrands: [],
    filtered: { vendor_out_of_scope: 0, non_it_gear: 0, no_model_field: 0, category_unknown: 0 },
    processed: 0,
    aligned: 0,
    renamed: 0,
    created: 0,
    pendingAdded: 0,
    ambiguous: 0,
    renameSkippedUpstreamChanged: 0,
    errors: [],
  }
  // 三份对账清单（dry-run 与正式跑都产出）
  const renames = []
  const newEntries = []
  const pendingItems = []

  try {
    // 1. 拉取
    summary.sha = await fetchCommitSha(fetchImpl)
    const { paths, channel } = await fetchDeviceTypePaths(fetchImpl, summary.sha)
    summary.channel = channel
    summary.fetchedFiles = paths.length

    // 2. 范围基准与目录过滤
    const scopeBrands = await resolveScopeBrands(runQuery)
    summary.scopeBrands = [...scopeBrands].sort()
    const inScopePaths = []
    for (const path of paths) {
      const dir = path.split('/')[1] || ''
      const dirBrand = resolveDirBrand(dir, scopeBrands)
      if (dirBrand) inScopePaths.push({ path, dirBrand })
    }
    summary.filtered.vendor_out_of_scope += paths.length - inScopePaths.length

    // 3. 抓取正文
    const { contents, failed } = await fetchYamlBatch(fetchImpl, summary.sha, inScopePaths.map((item) => item.path))
    summary.fetchFailedFiles = failed.length

    // 4. 逐型号处理
    const brandEntriesCache = new Map()
    async function entriesOfBrand(brand) {
      if (!brandEntriesCache.has(brand)) {
        const rows = await runQuery(
          `SELECT id, canonical_model FROM device_model_catalog WHERE is_active = 1 AND brand = :brand`,
          { brand },
        )
        brandEntriesCache.set(brand, rows || [])
      }
      return brandEntriesCache.get(brand)
    }

    for (const { path, dirBrand } of inScopePaths) {
      const content = contents.get(path)
      if (content === undefined) continue
      let doc
      try {
        doc = parseYaml(content)
      } catch (error) {
        summary.errors.push(`${path}：YAML 解析失败 ${error?.message?.slice(0, 80)}`)
        continue
      }
      const verdict = classifyEntry(doc, dirBrand, scopeBrands)
      if (verdict.action === 'skip') {
        summary.filtered[verdict.reason] = (summary.filtered[verdict.reason] || 0) + 1
        continue
      }
      summary.processed += 1
      const { brand, category, partNumber, slug } = verdict
      // model 自带品牌前缀时剥掉（rn dry-run 实测 Huawei S6730-S24X6Q 会出「Huawei Huawei…」）
      const model = stripBrandPrefix(verdict.model, brand)
      const candidate = `${brand} ${model}`.replace(/\s+/g, ' ').trim()
      const slugWriting = slugModelWriting(slug, brand)
      const aliasCandidates = deduplicateAliases([candidate, model, partNumber, slugWriting !== model.toLowerCase() ? slugWriting : ''])

      let matched = null
      let matchedViaFamilyBrand = false
      try {
        // 只用完整「品牌+型号」候选匹配；裸型号 fallback 会跨品牌误命中 PN/别名
        // （rn dry-run 实测：Brocade 300 裸型号命中 Dell EMC Unity 300 的 part_number 300）
        matched = await matchModel(candidate)
        if (!matched) {
          for (const familyBrand of BRAND_FAMILY_ALIASES[brand] || []) {
            matched = await matchModel(`${familyBrand} ${model}`.replace(/\s+/g, ' ').trim())
            if (matched) { matchedViaFamilyBrand = true; break }
          }
        }
      } catch {
        // 歧义：不改名不新建，进待审
        summary.ambiguous += 1
        if (!dryRun) await upsertNetboxPending(runQuery, candidate, 'netbox_ambiguous', { brand, category, model }, null)
        pendingItems.push({ candidate, reason: 'netbox_ambiguous', candidateId: null })
        continue
      }

      if (matched) {
        const currentCanonical = String(matched.canonical_model || matched.canonicalModel || '')
        const matchedBrand = String(matched.brand || currentCanonical.split(' ')[0] || '')
        // 跨品牌命中（同族品牌或异常别名）：不改名不新建，进待审
        if (matchedViaFamilyBrand || matchedBrand !== brand) {
          summary.pendingAdded += 1
          if (!dryRun) await upsertNetboxPending(runQuery, candidate, 'netbox_near_match', { brand, category, model }, matched.id)
          pendingItems.push({ candidate, reason: 'netbox_near_match', candidateId: matched.id, candidateCanonical: currentCanonical })
          continue
        }
        const currentPart = currentCanonical.replace(new RegExp(`^${brand}\\s+`, 'i'), '').trim()
        if (currentPart === model) {
          // 已按 NetBox 写法对齐：只补别名（part_number / slug 还原写法）
          summary.aligned += 1
          if (!dryRun) {
            for (const alias of aliasCandidates) {
              const normalized = normalizeAlias(alias)
              if (!normalized) continue
              await runQuery(
                `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
                 VALUES (:catalogId, :normalized, 'approved-v1')`,
                { catalogId: matched.id, normalized },
              )
            }
          }
          continue
        }
        // 精确匹配但写法不一致 → 改名（唯一授权例外），旧 canonical 登记为 netbox 别名
        const aliasRows = await runQuery(
          `SELECT provider_scope FROM device_model_aliases WHERE catalog_id = :catalogId`,
          { catalogId: matched.id },
        )
        const renamedBefore = (aliasRows || []).some((row) => row.provider_scope === 'netbox')
        if (renamedBefore) {
          // 上游又改了写法：不自动跟随，只登记新写法为别名并在周报列出
          summary.renameSkippedUpstreamChanged += 1
          if (!dryRun) {
            const normalized = normalizeAlias(candidate)
            if (normalized) {
              await runQuery(
                `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
                 VALUES (:catalogId, :normalized, 'approved-v1')`,
                { catalogId: matched.id, normalized },
              )
            }
          }
          renames.push({ id: matched.id, old: currentCanonical, new: candidate, skipped: 'upstream_changed_again' })
          continue
        }
        summary.renamed += 1
        if (!dryRun) {
          await runQuery(
            `UPDATE device_model_catalog SET canonical_model = :canonicalModel, synced_at = CURRENT_TIMESTAMP
             WHERE id = :catalogId`,
            { canonicalModel: candidate, catalogId: matched.id },
          )
          const oldNormalized = normalizeAlias(currentCanonical)
          if (oldNormalized) {
            // 旧 canonical 原样登记为别名（provider_scope='netbox' 标记：本条目已按 NetBox 改过名）
            await runQuery(
              `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
               VALUES (:catalogId, :normalized, 'netbox')`,
              { catalogId: matched.id, normalized: oldNormalized },
            )
          }
          for (const alias of aliasCandidates) {
            const normalized = normalizeAlias(alias)
            if (!normalized) continue
            await runQuery(
              `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
               VALUES (:catalogId, :normalized, 'approved-v1')`,
              { catalogId: matched.id, normalized },
            )
          }
        }
        renames.push({ id: matched.id, old: currentCanonical, new: candidate })
        continue
      }

      // 近似匹配 → 待审（不改名不新建）
      const near = findNearCandidate(await entriesOfBrand(brand), model)
      if (near) {
        summary.pendingAdded += 1
        if (!dryRun) {
          await upsertNetboxPending(runQuery, candidate, 'netbox_near_match', { brand, category, model }, near.id)
        }
        pendingItems.push({ candidate, reason: 'netbox_near_match', candidateId: near.id, candidateCanonical: near.canonical_model })
        continue
      }

      // 完全匹配不上 → 新建
      summary.created += 1
      if (!dryRun) {
        const inserted = await runQuery(
          `INSERT IGNORE INTO device_model_catalog (
             brand, category, canonical_model, part_number, source_provider, source_reference,
             confidence, is_active, synced_at
           ) VALUES (
             :brand, :category, :canonicalModel, :partNumber, 'netbox', :sourceReference,
             :confidence, 1, CURRENT_TIMESTAMP
           )`,
          {
            brand,
            category,
            canonicalModel: candidate,
            partNumber: partNumber || null,
            sourceReference: `${REPO}@${summary.sha.slice(0, 12)}`,
            confidence: NETBOX_CONFIDENCE,
          },
        )
        if (Number(inserted?.affectedRows || 0) === 0) {
          summary.created -= 1
          summary.aligned += 1
          continue
        }
        const rows = await runQuery(
          `SELECT id FROM device_model_catalog
           WHERE brand = :brand AND category = :category AND canonical_model = :canonicalModel LIMIT 1`,
          { brand, category, canonicalModel: candidate },
        )
        const catalogId = rows?.[0]?.id
        if (catalogId) {
          for (const alias of aliasCandidates) {
            const normalized = normalizeAlias(alias)
            if (!normalized) continue
            await runQuery(
              `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
               VALUES (:catalogId, :normalized, 'approved-v1')`,
              { catalogId, normalized },
            )
          }
        }
      }
      newEntries.push({ brand, category, canonicalModel: candidate, partNumber: partNumber || null })
    }
  } catch (error) {
    summary.errors.push(`拉取/处理失败：${error?.message}`)
    const report = buildReport(summary, renames, newEntries, pendingItems, startedAt, 'failed')
    writeReport('netbox', report)
    return report
  }

  const status = summary.errors.length ? 'partial' : 'ok'
  const report = buildReport(summary, renames, newEntries, pendingItems, startedAt, status)
  writeReport('netbox', report)
  // 对账清单（三份列表完整版）：dry-run 与正式跑都落文件
  writeReconcileFile(summary, renames, newEntries, pendingItems, startedAt)
  console.log(
    `[device-model-catalog] netbox ${dryRun ? 'dry-run ' : ''}完成：处理 ${summary.processed}，对齐 ${summary.aligned}，改名 ${summary.renamed}，新建 ${summary.created}，待审 ${summary.pendingAdded}，歧义 ${summary.ambiguous}（通道 ${summary.channel}）`,
  )
  return report
}

// netbox 待审落表（不复活已驳回条目；候选条目 id 存入 candidate_catalog_id）
async function upsertNetboxPending(runQuery, candidate, reason, inferred, candidateId) {
  const existing = await runQuery(
    `SELECT id, status FROM device_model_catalog_pending WHERE observed_model = :model LIMIT 1`,
    { model: candidate },
  )
  if (existing?.[0]?.status === 'dismissed') return { added: false }
  if (existing?.length) {
    await runQuery(
      `UPDATE device_model_catalog_pending
       SET occurrences = occurrences + 1, reason = :reason, candidate_catalog_id = :candidateId,
           inferred_brand = :brand, inferred_category = :category, inferred_model = :model
       WHERE id = :id`,
      {
        id: existing[0].id,
        reason,
        candidateId: candidateId || null,
        brand: inferred.brand || null,
        category: inferred.category || null,
        model: inferred.model || null,
      },
    )
    return { added: false }
  }
  await runQuery(
    `INSERT INTO device_model_catalog_pending (
       observed_model, occurrences, inferred_brand, inferred_category, inferred_model,
       reason, candidate_catalog_id
     ) VALUES (
       :model, 1, :brand, :category, :inferredModel, :reason, :candidateId
     )`,
    {
      model: candidate,
      brand: inferred.brand || null,
      category: inferred.category || null,
      inferredModel: inferred.model || null,
      reason,
      candidateId: candidateId || null,
    },
  )
  return { added: true }
}

function buildReport(summary, renames, newEntries, pendingItems, startedAt, status) {
  return {
    provider: 'netbox',
    scope: 'approved-v1',
    status,
    dryRun: summary.dryRun,
    startedAt: startedAt.toISOString(),
    finishedAt: new Date().toISOString(),
    channel: summary.channel,
    sha: summary.sha,
    summary: {
      fetchedFiles: summary.fetchedFiles,
      fetchFailedFiles: summary.fetchFailedFiles,
      scopeBrands: summary.scopeBrands,
      filtered: summary.filtered,
      processed: summary.processed,
      aligned: summary.aligned,
      renamed: summary.renamed,
      created: summary.created,
      pendingAdded: summary.pendingAdded,
      ambiguous: summary.ambiguous,
      renameSkippedUpstreamChanged: summary.renameSkippedUpstreamChanged,
      errors: summary.errors.slice(0, 20),
    },
    renames: renames.slice(0, MAX_LIST_ITEMS),
    newEntries: newEntries.slice(0, MAX_LIST_ITEMS),
    pendingItems: pendingItems.slice(0, MAX_LIST_ITEMS),
  }
}

function writeReconcileFile(summary, renames, newEntries, pendingItems, startedAt) {
  const fs = require('fs')
  const path = require('path')
  const dir = reportDir()
  fs.mkdirSync(dir, { recursive: true })
  const stamp = startedAt.toISOString().slice(0, 10).replace(/-/g, '')
  const filePath = path.join(dir, `netbox-reconcile-${stamp}.json`)
  fs.writeFileSync(filePath, JSON.stringify({
    mode: summary.dryRun ? 'dry-run' : 'apply',
    channel: summary.channel,
    sha: summary.sha,
    generatedAt: new Date().toISOString(),
    summary: {
      renamed: summary.renamed,
      created: summary.created,
      pendingAdded: summary.pendingAdded,
      filtered: summary.filtered,
    },
    renames,
    newEntries,
    pendingItems,
  }, null, 1))
  return filePath
}

module.exports = {
  netboxSync,
  classifyEntry,
  findNearCandidate,
  levenshteinWithin,
  compactForm,
  slugModelWriting,
  stripBrandPrefix,
  variantCore,
  resolveDirBrand,
  NON_IT_PATTERN,
  PART_NUMBER_ONLY_PATTERN,
  NETBOX_CONFIDENCE,
}
