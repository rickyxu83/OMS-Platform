// 二期 B 厂商同步（manufacturer）测试：解析、allowlist 守卫、单厂商失败隔离、只增不改
const assert = require('node:assert/strict')

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret'

const { manufacturerSync, extractModels, isAllowlisted, VENDORS } = require('../src/modules/device-model-catalog/manufacturer')

const SYNOLOGY_HTML = '<html><body><a>DS923+</a><a>DS224+</a><span>RS1221+</span><p>DS1525neoplus</p></body></html>'
const H3C_HTML = '<html><body><li>S5560X-30C-EI</li><li>S5130S-28P-EI</li><li>S10500X-G</li></body></html>'

function createFakeDb(existing = []) {
  const catalog = [...existing]
  const aliases = []
  let nextId = catalog.length + 1
  async function query(sql, params = {}) {
    const s = sql.replace(/\s+/g, ' ').trim()
    if (/^INSERT IGNORE INTO device_model_catalog /.test(s)) {
      const dup = catalog.some((row) => row.brand === params.brand
        && row.category === params.category
        && row.canonical_model === params.canonicalModel)
      if (dup) return { affectedRows: 0 }
      catalog.push({
        id: nextId,
        brand: params.brand,
        category: params.category,
        canonical_model: params.canonicalModel,
        part_number: params.partNumber,
        source_provider: 'manufacturer',
        confidence: params.confidence,
      })
      nextId += 1
      return { affectedRows: 1 }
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
    throw new Error(`unexpected SQL: ${s}`)
  }
  return { query, catalog, aliases }
}

;(async () => {
  // ===== 1. 纯函数：型号解析 =====
  {
    const syno = extractModels(SYNOLOGY_HTML, VENDORS[0].pattern)
    assert.ok(syno.includes('DS923+'))
    assert.ok(syno.includes('DS224+'))
    assert.ok(syno.includes('RS1221+'))
    // JS 拼接噪声（DS1525neoplus）不得进入
    assert.ok(!syno.some((m) => /neo/i.test(m)))

    const h3c = extractModels(H3C_HTML, VENDORS[2].pattern)
    assert.ok(h3c.includes('S5560X-30C-EI'))
    assert.ok(h3c.includes('S10500X-G'))
  }

  // ===== 2. allowlist 守卫 =====
  {
    assert.equal(isAllowlisted('https://www.synology.com/en-us/products', ['synology.com']), true)
    assert.equal(isAllowlisted('https://e.huawei.com/cn/products/switches', ['huawei.com']), true)
    assert.equal(isAllowlisted('https://www.qnap.com.cn/zh-cn/product', ['qnap.com']), false)
    assert.equal(isAllowlisted('https://evil-synology.com/x', ['synology.com']), false)
    assert.equal(isAllowlisted('not-a-url', ['synology.com']), false)
  }

  // ===== 3. 全流程：正常入库 + 单厂商失败隔离 + 已存在跳过 =====
  {
    const db = createFakeDb([
      { id: 1, brand: 'Synology', category: 'storage', canonical_model: 'Synology DS923+', part_number: 'DS923+' },
    ])
    const failingVendor = {
      key: 'bad-vendor', brand: 'BadCo', category: 'network',
      urls: ['https://www.h3c.com/unreachable'], pattern: /X\d{4}/g,
    }
    const vendors = [
      { ...VENDORS[0] }, // Synology
      { ...VENDORS[2] }, // H3C
      failingVendor,
    ]
    const reports = []
    const report = await manufacturerSync({
      query: db.query,
      matchModel: async () => null,
      fetchHtml: async (url) => {
        if (url.includes('unreachable')) throw new Error('HTTP 503')
        if (url.includes('synology')) return SYNOLOGY_HTML
        if (url.includes('h3c')) return H3C_HTML
        throw new Error(`unexpected url ${url}`)
      },
      ensureSchema: async () => {},
      writeReport: (provider, payload) => {
        reports.push({ provider, payload })
        return { latestPath: '/tmp/m-latest.json', archivePath: '/tmp/m-archive.json' }
      },
      vendors,
    })

    assert.equal(report.status, 'partial') // bad-vendor 失败但不阻塞
    const byKey = new Map(report.vendors.map((v) => [v.key, v]))
    assert.equal(byKey.get('bad-vendor').status, 'failed')
    assert.match(byKey.get('bad-vendor').errors[0], /503/)
    assert.equal(byKey.get('synology').status, 'ok')
    assert.equal(byKey.get('synology').insertedCount, 2) // DS923+ 已存在唯一键 → 跳过
    assert.equal(byKey.get('synology').skippedExisting, 1)
    assert.equal(byKey.get('h3c').insertedCount, 3)

    // 入库行：source_provider=manufacturer、confidence 0.8、品牌/类别正确
    const ds224 = db.catalog.find((row) => row.canonical_model === 'Synology DS224+')
    assert.ok(ds224)
    assert.equal(ds224.source_provider, 'manufacturer')
    assert.equal(ds224.category, 'storage')
    const s10500 = db.catalog.find((row) => row.canonical_model === 'H3C S10500X-G')
    assert.ok(s10500)
    assert.equal(s10500.category, 'network')
    // 别名入库（normalizeAlias 口径：小写、-转空格）
    assert.ok(db.aliases.some((row) => row.normalizedAlias === 's10500x g'))

    // 周报：含各厂商结果与未覆盖厂商说明
    assert.equal(reports.length, 1)
    assert.ok(reports[0].payload.uncovered.some((u) => u.brand === 'HPE'))
    assert.ok(reports[0].payload.vendors.length === 3)
  }

  // ===== 4. allowlist 拒绝：厂商 URL 不在白名单 → failed 且不抓取 =====
  {
    const db = createFakeDb()
    let fetchCount = 0
    const evilVendor = {
      key: 'evil', brand: 'Evil', category: 'server',
      urls: ['https://evil.example.com/products'], pattern: /X\d{4}/g,
    }
    const report = await manufacturerSync({
      query: db.query,
      matchModel: async () => null,
      fetchHtml: async () => { fetchCount += 1; return '<html/>' },
      ensureSchema: async () => {},
      writeReport: () => ({ latestPath: '/tmp/x', archivePath: '/tmp/y' }),
      vendors: [evilVendor],
    })
    assert.equal(report.vendors[0].status, 'failed')
    assert.match(report.vendors[0].errors[0], /allowlist/)
    assert.equal(fetchCount, 0)
    assert.equal(db.catalog.length, 0)
  }

  console.log('device-model-catalog-manufacturer.test.js: all assertions passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
