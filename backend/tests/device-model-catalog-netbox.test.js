// NetBox 同步源测试：过滤分类、近似检测、精确改名/近似待审/纯料号跳过/摄像头过滤、dry-run 不落库
process.env.NODE_ENV = process.env.NODE_ENV || 'test'
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-ci'
process.env.DEVICE_MODEL_SYNC_REPORT_DIR = '/tmp/netbox-test-reports'

const assert = require('assert')
const {
  netboxSync,
  classifyEntry,
  findNearCandidate,
  levenshteinWithin,
  slugModelWriting,
} = require('../src/modules/device-model-catalog/netbox')

// ---------- 过滤层单测 ----------
const scopeBrands = new Set(['Fortinet', 'Huawei', 'Cisco', 'IBM'])
{
  // 范围内正常条目
  const ok = classifyEntry({ manufacturer: 'Fortinet', model: 'FortiAP 231K', part_number: 'FAP-231K', slug: 'fortinet-fap-231k' }, 'Fortinet', scopeBrands)
  assert.equal(ok.action, 'process')
  assert.equal(ok.brand, 'Fortinet')
  assert.equal(ok.category, 'network')

  // 范围外厂商
  const out = classifyEntry({ manufacturer: 'Arista', model: 'DCS-7050SX3-48YC8' }, 'Arista', scopeBrands)
  assert.equal(out.action, 'skip')
  assert.equal(out.reason, 'vendor_out_of_scope')

  // 纯料号形态（IBM 00P3663）
  const pn = classifyEntry({ manufacturer: 'IBM', model: '00P3663' }, 'IBM', scopeBrands)
  assert.equal(pn.action, 'skip')
  assert.equal(pn.reason, 'no_model_field')

  // 摄像头过滤
  const cam = classifyEntry({ manufacturer: 'Cisco', model: 'Video Surveillance 8020 IP Camera' }, 'Cisco', scopeBrands)
  assert.equal(cam.action, 'skip')
  assert.equal(cam.reason, 'non_it_gear')

  // 无 model 字段
  const noModel = classifyEntry({ manufacturer: 'Cisco', part_number: 'C9200L-24P-4G' }, 'Cisco', scopeBrands)
  assert.equal(noModel.action, 'skip')
  assert.equal(noModel.reason, 'no_model_field')

  // slug 还原写法
  assert.equal(slugModelWriting('fortinet-fap-231k', 'Fortinet'), 'fap 231k')
  assert.equal(slugModelWriting('huawei-s5735-l24p4s-a', 'Huawei'), 's5735 l24p4s a')
}

// ---------- 近似检测单测 ----------
{
  const entries = [
    { id: 1, canonical_model: 'Huawei S6720-16X-LI-16S-AC' },
    { id: 2, canonical_model: 'Huawei S5735-L24P4S-A-V2' },
    { id: 3, canonical_model: 'Cisco ASA 5506-X' },
  ]
  // 差一个 S（OMS 写 S6720S-16X-LI-16S-AC，NetBox S6720-16X-LI-16S-AC）：字母差异，近似
  assert.equal(findNearCandidate(entries, 'S6720S-16X-LI-16S-AC').id, 1)
  // 差 -V2 变体（OMS 写 S5735-L24P4S-A-V2，NetBox 只有 -A / -A1）：变体核一致，近似
  assert.equal(findNearCandidate(entries, 'S5735-L24P4S-A').id, 2)
  assert.equal(findNearCandidate(entries, 'S5735-L24P4S-A1').id, 2)
  // 差数字（ASA5505 对 ASA 5506-X）：不同型号，不近似
  assert.equal(findNearCandidate(entries, 'ASA5505'), null)
  assert.equal(findNearCandidate(entries, 'ASA5508-X'), null)
  // 不近似的不应命中
  assert.equal(findNearCandidate(entries, 'S5735-S48P4XE-V2'), null)
  assert.ok(levenshteinWithin('s6720s16xli16sac', 's672016xli16sac', 2) <= 2)
}

// ---------- 品牌前缀剥除单测 ----------
{
  const { stripBrandPrefix } = require('../src/modules/device-model-catalog/netbox')
  assert.equal(stripBrandPrefix('Huawei S6730-S24X6Q', 'Huawei'), 'S6730-S24X6Q')
  assert.equal(stripBrandPrefix('S5735-L24P4S-A', 'Huawei'), 'S5735-L24P4S-A')
  assert.equal(stripBrandPrefix('Dell PowerVault MD1220', 'Dell'), 'PowerVault MD1220')
}

// ---------- 全流程测试：内存假库 + mock fetch ----------

// 内存假库：catalog 行 + aliases 行 + pending 行
function makeFakeDb() {
  const catalog = [
    // 精确匹配但写法不一致（连字符 vs 空格）→ 应改名为 NetBox 写法，旧名加 netbox 别名
    { id: 1, brand: 'Fortinet', category: 'network', canonical_model: 'Fortinet FortiGate-100E', part_number: 'FG-100E', is_active: 1, source_provider: 'harvest' },
    // 近似：NetBox S5735-L24P4S-A 与现库 -V2 差变体 → 待审带候选 id
    { id: 2, brand: 'Huawei', category: 'network', canonical_model: 'Huawei S5735-L24P4S-A-V2', part_number: null, is_active: 1, source_provider: 'harvest' },
    // 已按 NetBox 改过名（带 netbox 别名）→ 上游又改写法时不跟随
    { id: 3, brand: 'Cisco', category: 'network', canonical_model: 'Cisco Catalyst 9300', part_number: null, is_active: 1, source_provider: 'netbox' },
    // IBM 进范围基准：纯料号样本需要 IBM 在 scope 里才会走到 no_model_field
    { id: 4, brand: 'IBM', category: 'storage', canonical_model: 'IBM FlashSystem 5300', part_number: null, is_active: 1, source_provider: 'manufacturer' },
    // 同族品牌冲突样本：NetBox Dell PowerVault 对现库 Dell EMC 挂法 → 待审不改名
    { id: 5, brand: 'Dell EMC', category: 'storage', canonical_model: 'Dell EMC PowerVault MD1220', part_number: 'MD1220', is_active: 1, source_provider: 'harvest' },
    // 跨品牌 PN 陷阱样本：part_number 300 是 Dell EMC Unity 的，绝不能被 Brocade 300 错改名
    { id: 6, brand: 'Dell EMC', category: 'storage', canonical_model: 'Dell EMC Unity 300', part_number: '300', is_active: 1, source_provider: 'harvest' },
    // 数字差异样本：ASA5505 不得近似到 ASA 5506-X
    { id: 7, brand: 'Cisco', category: 'network', canonical_model: 'Cisco ASA 5506-X', part_number: null, is_active: 1, source_provider: 'harvest' },
  ]
  const aliases = [
    { catalog_id: 3, normalized_alias: 'cisco catalyst 9300x', provider_scope: 'netbox' },
    { catalog_id: 1, normalized_alias: 'fortigate 100e', provider_scope: 'approved-v1' },
    { catalog_id: 1, normalized_alias: 'fg 100e', provider_scope: 'approved-v1' },
  ]
  const pending = []
  let aliasInsertCount = 0
  let updateCount = 0
  let catalogInsertCount = 0

  const query = async (sql, params = {}) => {
    const s = sql.replace(/\s+/g, ' ').trim()
    if (/^SELECT DISTINCT brand FROM device_model_catalog/.test(s)) return [...new Set(catalog.map((c) => c.brand))].map((brand) => ({ brand }))
    if (/^SELECT DISTINCT model FROM devices/.test(s)) return [{ model: 'Fortinet FortiAP-231K' }, { model: 'Huawei S5735-L24P4S-A-V2' }, { model: 'Dell PowerEdge R770' }, { model: 'Brocade G630' }]
    if (/^SELECT id, canonical_model FROM device_model_catalog WHERE is_active = 1 AND brand/.test(s)) {
      return catalog.filter((c) => c.is_active && c.brand === params.brand).map((c) => ({ id: c.id, canonical_model: c.canonical_model }))
    }
    if (/^SELECT provider_scope FROM device_model_aliases WHERE catalog_id/.test(s)) {
      return aliases.filter((a) => a.catalog_id === params.catalogId).map((a) => ({ provider_scope: a.provider_scope }))
    }
    if (/^SELECT id FROM device_model_catalog WHERE brand/.test(s)) {
      const row = catalog.find((c) => c.brand === params.brand && c.category === params.category && c.canonical_model === params.canonicalModel)
      return row ? [{ id: row.id }] : []
    }
    if (/^UPDATE device_model_catalog SET canonical_model/.test(s)) {
      updateCount += 1
      const row = catalog.find((c) => c.id === params.catalogId)
      row.canonical_model = params.canonicalModel
      return { affectedRows: 1 }
    }
    if (/^INSERT IGNORE INTO device_model_aliases/.test(s)) {
      aliasInsertCount += 1
      aliases.push({ catalog_id: params.catalogId, normalized_alias: params.normalized, provider_scope: s.includes("'netbox'") ? 'netbox' : 'approved-v1' })
      return { affectedRows: 1 }
    }
    if (/^INSERT IGNORE INTO device_model_catalog /.test(s)) {
      catalogInsertCount += 1
      const row = { id: catalog.length + 1, brand: params.brand, category: params.category, canonical_model: params.canonicalModel, part_number: params.partNumber, is_active: 1, source_provider: 'netbox' }
      catalog.push(row)
      return { affectedRows: 1 }
    }
    if (/^SELECT id, status FROM device_model_catalog_pending WHERE observed_model/.test(s)) {
      const row = pending.find((p) => p.observed_model === params.model)
      return row ? [{ id: row.id, status: 'pending' }] : []
    }
    if (/^UPDATE device_model_catalog_pending/.test(s)) return { affectedRows: 1 }
    if (/^INSERT INTO device_model_catalog_pending/.test(s)) {
      pending.push({ id: pending.length + 1, observed_model: params.model, reason: params.reason, candidate_catalog_id: params.candidateId || null })
      return { affectedRows: 1 }
    }
    throw new Error(`unexpected SQL: ${s}`)
  }

  return { catalog, aliases, pending, query, counters: () => ({ aliasInsertCount, updateCount, catalogInsertCount }) }
}

// findCatalogMatch 假实现：按 normalizeAlias 语义在假库上匹配（canonical 精确 → PN → 别名）
function makeFakeMatch(catalog, aliases) {
  const normalize = (input) => String(input || '').toLowerCase().trim().replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ')
  return async (rawModel) => {
    const model = normalize(rawModel)
    if (!model) return null
    for (const c of catalog.filter((row) => row.is_active)) {
      // canonical 按 normalizeAlias 语义比较（连字符→空格），与真实 findCatalogMatch 一致
      if (normalize(c.canonical_model) === model) return { id: c.id, canonical_model: c.canonical_model, brand: c.brand }
    }
    const aliasRow = aliases.find((a) => a.normalized_alias === model && catalog.find((c) => c.id === a.catalog_id && c.is_active))
    if (aliasRow) {
      const c = catalog.find((row) => row.id === aliasRow.catalog_id)
      return { id: c.id, canonical_model: c.canonical_model, brand: c.brand }
    }
    return null
  }
}

function makeFakeFetch(yamls) {
  const sha = 'abcdef1234567890abcdef1234567890abcdef12'
  return async (url) => {
    if (url.includes('api.github.com') && url.includes('/commits/')) {
      return { ok: true, json: async () => ({ sha }) }
    }
    if (url.includes('data.jsdelivr.com')) {
      return { ok: true, json: async () => ({ files: Object.keys(yamls).map((name) => ({ name: `/${name}` })) }) }
    }
    if (url.includes('cdn.jsdelivr.net')) {
      const path = url.split('/device-types/')[1]
      const full = `device-types/${path}`
      if (yamls[full] !== undefined) return { ok: true, text: async () => yamls[full] }
      return { ok: false, status: 404, text: async () => '' }
    }
    throw new Error(`unexpected url: ${url}`)
  }
}

const reports = []
const writeReport = (provider, payload) => {
  reports.push({ provider, payload })
  return { latestPath: '/tmp/x', archivePath: '/tmp/y' }
}

async function runSync(db, yamls, dryRun = false) {
  return netboxSync({
    query: db.query,
    matchModel: makeFakeMatch(db.catalog, db.aliases),
    fetch: makeFakeFetch(yamls),
    ensureSchema: async () => {},
    writeReport,
    dryRun,
  })
}

;(async () => {
  const yamls = {
    // 精确改名样本：现库 FortiGate-100E（连字符）对 NetBox model「FortiGate 100E」（空格）→ 归一化一致但原文不同
    'device-types/Fortinet/FG-100E.yaml': 'manufacturer: Fortinet\nmodel: FortiGate 100E\nslug: fortinet-fg-100e\npart_number: FG-100E\n',
    // 新建样本：OMS 写 Fortinet FortiAP-231K（设备档案），现库无条目 → 新建，slug/part_number 写法登记为别名
    'device-types/Fortinet/FAP-231K.yaml': 'manufacturer: Fortinet\nmodel: FortiAP 231K\nslug: fortinet-fap-231k\npart_number: FAP-231K\n',
    // 近似样本：现库只有 -V2，NetBox 有 -A → 待审带候选 id
    'device-types/Huawei/S5735-L24P4S-A.yaml': 'manufacturer: Huawei\nmodel: S5735-L24P4S-A\nslug: huawei-s5735-l24p4s-a\npart_number: S5735-L24P4S-A\n',
    // 上游再次改写法样本：Catalyst 9300 → 9300X（现库 id=3 已按 NetBox 改过一次名，带 netbox 别名 cisco catalyst 9300x）→ 不跟随，只加别名
    'device-types/Cisco/C9300X.yaml': 'manufacturer: Cisco\nmodel: Catalyst 9300X\nslug: cisco-catalyst-9300x\npart_number: C9300X\n',
    // 纯料号跳过样本
    'device-types/IBM/00P3663.yaml': 'manufacturer: IBM\nmodel: 00P3663\n',
    // 摄像头过滤样本
    'device-types/Cisco/Camera8020.yaml': 'manufacturer: Cisco\nmodel: Video Surveillance 8020 IP Camera\n',
    // 范围外厂商样本
    'device-types/Arista/DCS-7050SX3-48YC8.yaml': 'manufacturer: Arista\nmodel: DCS-7050SX3-48YC8\n',
    // 同族品牌冲突样本：NetBox Dell PowerVault → 现库 Dell EMC 挂法，待审不改名不改品牌
    'device-types/Dell/PowerVault-MD1220.yaml': 'manufacturer: Dell\nmodel: PowerVault MD1220\nslug: dell-powervault-md1220\npart_number: MD1220\n',
    // 跨品牌 PN 陷阱样本：Brocade 300 不得命中 Dell EMC Unity 300 的 part_number 300 → 新建
    'device-types/Brocade/300.yaml': 'manufacturer: Brocade\nmodel: 300\nslug: brocade-300\npart_number: 300\n',
    // model 自带品牌前缀样本：不得生成「Huawei Huawei…」→ 剥前缀后新建
    'device-types/Huawei/S6730-S24X6Q.yaml': 'manufacturer: Huawei\nmodel: Huawei S6730-S24X6Q\nslug: huawei-s6730-s24x6q\n',
    // 数字差异样本：ASA5505 与现库 ASA 5506-X 是不同型号，不近似 → 新建
    'device-types/Cisco/ASA5505.yaml': 'manufacturer: Cisco\nmodel: ASA5505\nslug: cisco-asa5505\n',
  }

  // ===== dry-run：一切写入不发生 =====
  {
    const db = makeFakeDb()
    reports.length = 0
    const report = await runSync(db, yamls, true)
    assert.equal(report.dryRun, true)
    assert.equal(report.status, 'ok')
    assert.equal(report.summary.renameSkippedUpstreamChanged, 1)
    assert.equal(report.summary.filtered.no_model_field, 1, 'IBM 00P3663 纯料号跳过')
    assert.equal(report.summary.filtered.non_it_gear, 1, '摄像头过滤')
    assert.equal(report.summary.filtered.vendor_out_of_scope, 1, 'Arista 范围外')
    const counters = db.counters()
    assert.equal(counters.updateCount, 0, 'dry-run 不应改名落库')
    assert.equal(counters.catalogInsertCount, 0, 'dry-run 不应新建落库')
    assert.equal(db.pending.length, 0, 'dry-run 不应写待审')
    assert.equal(db.catalog.find((c) => c.id === 1).canonical_model, 'Fortinet FortiGate-100E', 'dry-run 不应改 canonical')
    assert.equal(report.summary.renamed, 1)
    assert.equal(report.summary.created, 4)
    assert.equal(report.summary.pendingAdded, 1)
  }

  // ===== 正式跑：改名 / 新建 / 待审 / 跳过分类 =====
  {
    const db = makeFakeDb()
    reports.length = 0
    const report = await runSync(db, yamls, false)
    assert.equal(report.status, 'ok')
    assert.equal(report.summary.filtered.no_model_field, 1, 'IBM 00P3663 纯料号跳过')
    assert.equal(report.summary.filtered.non_it_gear, 1, '摄像头过滤')
    assert.equal(report.summary.filtered.vendor_out_of_scope, 1, 'Arista 范围外')
    assert.equal(report.summary.renamed, 1)
    assert.equal(report.summary.created, 4)
    assert.equal(report.summary.pendingAdded, 1)
    assert.equal(report.summary.renameSkippedUpstreamChanged, 1)
    assert.equal(report.sha, 'abcdef1234567890abcdef1234567890abcdef12')
    assert.match(report.channel, /jsDelivr tree/)

    // 改名：canonical 更新为 NetBox 写法，旧写法登记为 netbox 别名
    const renamed = db.catalog.find((c) => c.id === 1)
    assert.equal(renamed.canonical_model, 'Fortinet FortiGate 100E')
    assert.ok(db.aliases.some((a) => a.catalog_id === 1 && a.normalized_alias === 'fortinet fortigate 100e' && a.provider_scope === 'netbox'), '旧 canonical 应登记为 netbox 别名')

    // 新建：Fortinet FortiAP 231K，fap 231k（slug 还原）登记为别名
    const created = db.catalog.find((c) => c.canonical_model === 'Fortinet FortiAP 231K')
    assert.ok(created)
    assert.equal(created.source_provider, 'netbox')
    assert.ok(db.aliases.some((a) => a.catalog_id === created.id && a.normalized_alias === 'fap 231k'), 'slug 还原写法应登记为别名')

    // 跨品牌 PN 陷阱：Brocade 300 新建，Dell EMC Unity 300 未被改名
    assert.ok(db.catalog.find((c) => c.canonical_model === 'Brocade 300'))
    assert.equal(db.catalog.find((c) => c.id === 6).canonical_model, 'Dell EMC Unity 300')

    // 品牌前缀剥除：新建为单品牌前缀
    assert.ok(db.catalog.find((c) => c.canonical_model === 'Huawei S6730-S24X6Q'))
    assert.ok(!db.catalog.find((c) => c.canonical_model === 'Huawei Huawei S6730-S24X6Q'))

    // 数字差异：ASA5505 新建而非近似待审
    assert.ok(db.catalog.find((c) => c.canonical_model === 'Cisco ASA5505'))
    assert.ok(!db.pending.find((p) => p.observed_model === 'Cisco ASA5505'))

    // 待审：近似带候选条目 id
    const pending = db.pending.find((p) => p.observed_model === 'Huawei S5735-L24P4S-A')
    assert.ok(pending)
    assert.equal(pending.reason, 'netbox_near_match')
    assert.equal(pending.candidate_catalog_id, 2)
    // Dell PowerVault：现库推断规则直接解析为 Dell EMC 挂法 → 对齐既有条目，不改名不进待审
    assert.equal(db.catalog.find((c) => c.id === 5).canonical_model, 'Dell EMC PowerVault MD1220', 'PowerVault 对齐既有条目不改名')
    assert.ok(!db.pending.find((p) => p.observed_model === 'Dell PowerVault MD1220' || p.observed_model === 'Dell EMC PowerVault MD1220'))

    // 上游再次改写法：不改名，只加别名
    assert.equal(db.catalog.find((c) => c.id === 3).canonical_model, 'Cisco Catalyst 9300')

    // 对账报告结构
    assert.equal(report.renames.length, 2) // 1 改名 + 1 skipped
    assert.equal(report.renames[0].old, 'Fortinet FortiGate-100E')
    assert.equal(report.renames[0].new, 'Fortinet FortiGate 100E')
    assert.equal(report.renames[1].skipped, 'upstream_changed_again')
    assert.equal(report.newEntries.length, 4)
    assert.equal(report.pendingItems.length, 1)
  }

  console.log('device-model-catalog-netbox.test.js: all assertions passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
