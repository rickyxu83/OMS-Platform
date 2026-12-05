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

  // ===== 5. NetApp supported-platforms 页解析：AFF/ASA/AFX/FAS 全族，链接形态 FAS2750 归一化为 FAS 2750 =====
  {
    const { extractNetAppModels } = require('../src/modules/device-model-catalog/manufacturer')
    const sample = `
      <h2>AFF systems</h2><table><tr><td>AFF A150</td><td>AFF A250</td><td>AFF A1K</td></tr>
      <tr><td>AFF C250</td><td>AFF C800</td></tr></table>
      <h2>ASA systems</h2><table><tr><td>ASA A150</td><td>ASA C800</td></tr></table>
      <h2>AFX systems</h2><table><tr><td>AFX 1K</td><td>AFX 2K</td></tr></table>
      <h2>FAS systems</h2><table><tr><td><a href="/fas2750/x.html">FAS2750</a></td><td>FAS 8300</td><td>FAS50</td></tr></table>`
    const tokens = extractNetAppModels(sample)
    assert.ok(tokens.includes('AFF A150'))
    assert.ok(tokens.includes('ASA C800'))
    assert.ok(tokens.includes('AFX 1K'))
    assert.ok(tokens.includes('FAS 2750'), `FAS2750 应归一化为 FAS 2750，实际：${tokens.join(',')}`)
    assert.ok(tokens.includes('FAS 8300'))
    assert.ok(tokens.includes('FAS 50'))
    assert.ok(!tokens.includes('FAS2750'))
  }

  // ===== 6. Lenovo lenovopress sitemap slug 枚举解析 + 前缀分类 =====
  {
    const { extractLenovoSitemapModels, lenovoCategory } = require('../src/modules/device-model-catalog/manufacturer')
    const sitemap = `<?xml version="1.0"?><urlset>
      <url><loc>https://lenovopress.lenovo.com/lp0582-lenovo-thinksystem-db610s-gen6-fc-san-switch</loc></url>
      <url><loc>https://lenovopress.lenovo.com/lp0644-thinksystem-sr650-server-xeon-sp-gen1</loc></url>
      <url><loc>https://lenovopress.lenovo.com/lp1614-lenovo-thinksystem-sr650-v3-server</loc></url>
      <url><loc>https://lenovopress.lenovo.com/lp0883-lenovo-thinksystem-de6000h-hybrid-storage-array</loc></url>
      <url><loc>https://lenovopress.lenovo.com/lp0940-lenovo-thinksystem-de-series-storage-arrays</loc></url>
      <url><loc>https://lenovopress.lenovo.com/lp0607-lenovo-thinksystem-ne1072t-rackswitch</loc></url>
      <url><loc>https://lenovopress.lenovo.com/lp0509-lenovo-thinksystem-ds2200-storage-array</loc></url>
      <url><loc>https://lenovopress.lenovo.com/redp3581</loc></url>
    </urlset>`
    const tokens = extractLenovoSitemapModels(sitemap)
    assert.ok(tokens.includes('ThinkSystem DB610S'), tokens.join('|'))
    assert.ok(tokens.includes('ThinkSystem SR650'))
    assert.ok(tokens.includes('ThinkSystem SR650 V3'))
    assert.ok(tokens.includes('ThinkSystem DE6000H'))
    assert.ok(tokens.includes('ThinkSystem NE1072T'))
    assert.ok(tokens.includes('ThinkSystem DS2200'))
    assert.ok(!tokens.some((t) => /series/i.test(t)), '系列汇总页不应产生型号')
    assert.equal(lenovoCategory('ThinkSystem SR650 V3'), 'server')
    assert.equal(lenovoCategory('ThinkSystem DE6000H'), 'storage')
    assert.equal(lenovoCategory('ThinkSystem DM7000H'), 'storage')
    assert.equal(lenovoCategory('ThinkSystem DB610S'), 'network')
    assert.equal(lenovoCategory('ThinkSystem NE1072T'), 'network')
  }

  console.log('device-model-catalog-manufacturer.test.js: all assertions passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
