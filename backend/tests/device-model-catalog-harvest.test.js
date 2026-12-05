// 一期 A 内部收割（harvest）测试：观察型号 → 匹配 → 新增/待审/歧义分类全链路（mock db）
const assert = require('node:assert/strict')

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret'

const { harvestSync, classifyCandidate } = require('../src/modules/device-model-catalog/harvest')
const { extractKnownModel } = require('../src/modules/device-model-catalog/asset-normalization')

// ===== 假数据 =====
// - HPE ProLiant DL380 Gen10：已在库（matched）
// - Dell PowerEdge R740：出现 3 次、推断有把握 → 新增
// - H3C S5560X-30C-EI：出现 2 次（1 设备 + 1 工单）、推断有把握 → 新增
// - Cisco Catalyst C9300-24T：只出现 1 次 → 待审 single_occurrence
// - XYZ MysteryBox：出现 5 次但推断不出品牌 → 待审 no_inference
// - Huawei ABC123：出现 3 次但只命中品牌词（通用兜底）→ 待审 low_confidence
// - Lenovo ThinkSystem SR650：出现 4 次、推断有把握，但唯一键已存在（历史人工录入）→ 不新增不进待审
// - Ambiguous Model：匹配到多个标准型号 → 歧义清单
const OBSERVED = [
  { model: 'HPE ProLiant DL380 Gen10', deviceCount: 2, orderCount: 1, occurrences: 3 },
  { model: 'Dell PowerEdge R740', deviceCount: 2, orderCount: 1, occurrences: 3 },
  { model: 'H3C S5560X-30C-EI', deviceCount: 1, orderCount: 1, occurrences: 2 },
  { model: 'Cisco Catalyst C9300-24T', deviceCount: 1, orderCount: 0, occurrences: 1 },
  { model: 'XYZ MysteryBox', deviceCount: 3, orderCount: 2, occurrences: 5 },
  { model: 'Huawei ABC123', deviceCount: 2, orderCount: 1, occurrences: 3 },
  { model: 'Lenovo ThinkSystem SR650', deviceCount: 3, orderCount: 1, occurrences: 4 },
  { model: 'Ambiguous Model', deviceCount: 2, orderCount: 0, occurrences: 2 },
]

function createFakeDb() {
  const catalog = [
    { id: 1, brand: 'HPE', category: 'server', canonical_model: 'HPE ProLiant DL380 Gen10', part_number: 'DL380 Gen10' },
    // 历史人工录入：harvest 只新增不动它
    { id: 2, brand: 'Lenovo', category: 'server', canonical_model: 'Lenovo ThinkSystem SR650', part_number: 'SR650' },
  ]
  const aliases = []
  const pending = []
  let nextId = 3

  async function query(sql, params = {}) {
    const s = sql.replace(/\s+/g, ' ').trim()
    if (/^SELECT d\.model AS model/.test(s)) {
      return OBSERVED.map((row) => ({ model: row.model, device_count: row.deviceCount, order_count: row.orderCount }))
    }
    if (/^INSERT IGNORE INTO device_model_catalog /.test(s)) {
      const exists = catalog.some((row) => row.brand === params.brand
        && row.category === params.category
        && row.canonical_model === params.canonicalModel)
      if (exists) return { affectedRows: 0 }
      catalog.push({
        id: nextId,
        brand: params.brand,
        category: params.category,
        canonical_model: params.canonicalModel,
        part_number: params.partNumber,
        source_provider: 'harvest',
        confidence: params.confidence,
      })
      nextId += 1
      return { affectedRows: 1 }
    }
    if (/^SELECT id FROM device_model_catalog_pending/.test(s)) {
      return pending.filter((row) => row.observed_model === params.model).map((row) => ({ id: row.id }))
    }
    if (/^SELECT id FROM device_model_catalog /.test(s)) {
      return catalog.filter((row) => row.brand === params.brand
        && row.category === params.category
        && row.canonical_model === params.canonicalModel).map((row) => ({ id: row.id }))
    }
    if (/^INSERT IGNORE INTO device_model_aliases/.test(s)) {
      aliases.push({ catalogId: params.catalogId, normalizedAlias: params.normalizedAlias })
      return { affectedRows: 1 }
    }
    if (/^UPDATE device_model_catalog_pending/.test(s)) {
      const row = pending.find((item) => item.observed_model === params.model)
      if (row) Object.assign(row, { occurrences: params.occurrences, reason: params.reason })
      return { affectedRows: row ? 1 : 0 }
    }
    if (/^INSERT INTO device_model_catalog_pending/.test(s)) {
      pending.push({
        id: pending.length + 1,
        observed_model: params.model,
        occurrences: params.occurrences,
        inferred_brand: params.brand,
        inferred_category: params.category,
        inferred_model: params.inferredModel,
        reason: params.reason,
        status: 'pending',
      })
      return { affectedRows: 1 }
    }
    if (/^SELECT COUNT\(\*\) AS n FROM device_model_catalog_pending/.test(s)) {
      return [{ n: pending.filter((row) => row.status === 'pending').length }]
    }
    throw new Error(`unexpected SQL: ${s}`)
  }

  return { query, catalog, aliases, pending }
}

async function fakeMatchModel(model) {
  if (model === 'HPE ProLiant DL380 Gen10') {
    return { id: 1, canonical_model: model, brand: 'HPE', category: 'server' }
  }
  if (model === 'Ambiguous Model') {
    const error = new Error('设备型号匹配到多个标准型号，请使用更准确的型号')
    error.status = 400
    throw error
  }
  return null
}

;(async () => {
  // ===== 1. 纯函数：classifyCandidate 把握判定 =====
  {
    const strong = extractKnownModel('Dell PowerEdge R740', '')
    assert.ok(strong)
    assert.equal(strong.genericFallback, undefined)
    assert.equal(classifyCandidate(strong).confident, true)

    const generic = extractKnownModel('Huawei ABC123', '')
    assert.ok(generic)
    assert.equal(generic.genericFallback, true)
    const weakVerdict = classifyCandidate(generic)
    assert.equal(weakVerdict.confident, false)
    assert.equal(weakVerdict.reason, 'low_confidence')

    assert.equal(classifyCandidate(null).reason, 'no_inference')

    // UCS 是思科服务器线：不得被 Catalyst 正则收成网络设备（2026-12-05 rn 实测踩坑：Cisco UCS 5108 → Catalyst 5108）
    const ucs = extractKnownModel('Cisco UCS 5108', '')
    if (ucs) {
      assert.notEqual(ucs.canonicalModel, 'Cisco Catalyst 5108')
      assert.equal(ucs.genericFallback, true)
      assert.equal(classifyCandidate(ucs).confident, false)
    }

    // 5508 Wireless Controller 是无线控制器，不是 Catalyst 交换机（2026-12-05 正式服首跑实测踩坑）
    const wlc = extractKnownModel('Cisco 5508 Wireless Controller', '')
    if (wlc) {
      assert.notEqual(wlc.canonicalModel, 'Cisco Catalyst 5508')
      assert.equal(wlc.genericFallback, true)
      assert.equal(classifyCandidate(wlc).confident, false)
    }
  }

  // ===== 2. harvestSync 全链路 =====
  {
    const db = createFakeDb()
    const reports = []
    const report = await harvestSync({
      query: db.query,
      matchModel: fakeMatchModel,
      parseModel: (model) => extractKnownModel(model, ''),
      ensureSchema: async () => {},
      writeReport: (provider, payload) => {
        reports.push({ provider, payload })
        return { latestPath: '/tmp/harvest-latest.json', archivePath: '/tmp/harvest-archive.json' }
      },
    })

    assert.equal(report.observedCount, 8)
    // HPE 已匹配 + Lenovo 唯一键已存在按已匹配计
    assert.equal(report.matchedCount, 2)
    assert.equal(report.insertedCount, 2)
    assert.equal(report.pendingAddedCount, 3)
    assert.equal(report.pendingTotal, 3)
    assert.equal(report.ambiguous.length, 1)
    assert.equal(report.ambiguous[0].model, 'Ambiguous Model')
    assert.equal(report.errors.length, 0)

    // 新增行：source_provider=harvest、只增不改
    const dell = db.catalog.find((row) => row.canonical_model === 'Dell PowerEdge R740')
    assert.ok(dell)
    assert.equal(dell.source_provider, 'harvest')
    assert.equal(dell.brand, 'Dell')
    assert.equal(dell.category, 'server')
    const h3c = db.catalog.find((row) => row.canonical_model === 'H3C S5560X-30C-EI')
    assert.ok(h3c)
    assert.equal(h3c.category, 'network')
    // Lenovo 人工录入行不被改动
    const lenovo = db.catalog.find((row) => row.canonical_model === 'Lenovo ThinkSystem SR650')
    assert.equal(lenovo.id, 2)
    assert.equal(lenovo.source_provider, undefined)

    // 新增行补了别名（含原始观察字符串）
    const dellAliases = db.aliases.filter((row) => row.catalogId === dell.id).map((row) => row.normalizedAlias)
    assert.ok(dellAliases.includes('dell poweredge r740'))

    // 待审：单次出现 / 无推断 / 低置信，全部落表不丢弃
    const byModel = new Map(db.pending.map((row) => [row.observed_model, row]))
    assert.equal(byModel.get('Cisco Catalyst C9300-24T').reason, 'single_occurrence')
    assert.equal(byModel.get('XYZ MysteryBox').reason, 'no_inference')
    assert.equal(byModel.get('Huawei ABC123').reason, 'low_confidence')
    assert.equal(byModel.get('Huawei ABC123').inferred_brand, 'Huawei')

    // 周报快照：结构化、含新增与待审清单
    assert.equal(reports.length, 1)
    assert.equal(reports[0].provider, 'harvest')
    assert.equal(reports[0].payload.status, 'ok')
    assert.equal(reports[0].payload.summary.insertedCount, 2)
    assert.ok(Array.isArray(reports[0].payload.summary.inserted))
    assert.ok(Array.isArray(reports[0].payload.summary.pendingAdded))
  }

  // ===== 3. 幂等重跑：第二次全部已匹配/已待审，无新增 =====
  {
    const db = createFakeDb()
    const deps = {
      query: db.query,
      matchModel: fakeMatchModel,
      parseModel: (model) => extractKnownModel(model, ''),
      ensureSchema: async () => {},
      writeReport: () => ({ latestPath: '/tmp/x', archivePath: '/tmp/y' }),
    }
    await harvestSync(deps)
    // 第二跑：匹配函数仍只认 HPE；Dell/H3C 已在 catalog 但 fakeMatchModel 返回 null，
    // 此时 INSERT IGNORE 撞唯一键（affectedRows=0）→ 按已匹配计，不重复新增、不重复入待审
    const second = await harvestSync(deps)
    assert.equal(second.insertedCount, 0)
    assert.equal(second.pendingAddedCount, 0)
    assert.equal(db.catalog.length, 4)
    assert.equal(db.pending.length, 3)
  }

  // ===== 4. 周报邮件接线：默认收件人 oms@starkgrp.com；发送失败不影响同步结果 =====
  {
    const { runWeeklyCatalogSync } = require('../src/modules/device-model-catalog/scheduler')
    const emptyHarvestDeps = {
      query: async (sql) => {
        const s = sql.replace(/\s+/g, ' ').trim()
        if (/^SELECT d\.model AS model/.test(s)) return []
        if (/^SELECT COUNT\(\*\) AS n FROM device_model_catalog_pending/.test(s)) return [{ n: 0 }]
        throw new Error(`unexpected SQL: ${s}`)
      },
      matchModel: async () => null,
      parseModel: () => null,
      ensureSchema: async () => {},
      writeReport: () => ({ latestPath: '/tmp/x', archivePath: '/tmp/y' }),
    }
    const emptyManufacturerDeps = {
      query: async () => { throw new Error('should not query') },
      matchModel: async () => null,
      fetchHtml: async () => '<html><body>DS923+</body></html>',
      ensureSchema: async () => {},
      writeReport: () => ({ latestPath: '/tmp/x', archivePath: '/tmp/y' }),
      vendors: [],
    }
    // netbox 注入失败 deps：验证失败隔离接线，绝不允许用真实 DB / 真实网络跑（防测试污染数据库）
    const failingNetboxDeps = {
      query: async () => { throw new Error('should not query') },
      matchModel: async () => null,
      fetch: async () => { throw new Error('no network in test') },
      ensureSchema: async () => {},
      writeReport: () => ({ latestPath: '/tmp/x', archivePath: '/tmp/y' }),
    }
    const baseOptions = {
      harvest: emptyHarvestDeps,
      manufacturer: emptyManufacturerDeps,
      netbox: failingNetboxDeps,
    }

    delete process.env.DEVICE_MODEL_SYNC_REPORT_EMAIL
    const sent = []
    const ok = await runWeeklyCatalogSync({
      ...baseOptions,
      sendMail: async (payload) => { sent.push(payload); return { sent: true, to: payload.recipients } },
    })
    assert.equal(sent.length, 1)
    assert.deepEqual(sent[0].recipients, ['oms@starkgrp.com'])
    assert.ok(sent[0].harvest)
    assert.ok(sent[0].manufacturer)
    assert.ok(sent[0].netbox, '周报邮件 payload 应含 netbox 段落')
    assert.equal(ok.mail.sent, true)

    process.env.DEVICE_MODEL_SYNC_REPORT_EMAIL = 'a@x.com, b@x.com'
    sent.length = 0
    await runWeeklyCatalogSync({
      ...baseOptions,
      sendMail: async (payload) => { sent.push(payload); return { sent: true, to: payload.recipients } },
    })
    assert.deepEqual(sent[0].recipients, ['a@x.com', 'b@x.com'])
    delete process.env.DEVICE_MODEL_SYNC_REPORT_EMAIL

    // 发送失败：只记日志，harvest / manufacturer / netbox 结果照常返回
    const failed = await runWeeklyCatalogSync({
      ...baseOptions,
      sendMail: async () => { throw new Error('SMTP down') },
    })
    assert.equal(failed.mail.sent, false)
    assert.match(failed.mail.error, /SMTP down/)
    assert.equal(failed.harvest.observedCount, 0)
    assert.ok(failed.manufacturer)
  }

  console.log('device-model-catalog-harvest.test.js: all assertions passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
