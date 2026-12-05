// 二期 B 厂商同步（manufacturer）：按 provider-registry 的 approved-v1 范围与 allowlist 域名，
// 抓各厂商公开产品列表页，正则解析型号，走与 suggest 同口径的 findCatalogMatch 匹配去重后入库
// （source_provider='manufacturer'，INSERT IGNORE 只增不改不删，可按 source_provider 一键下架）。
// 单厂商失败不阻塞其他厂商；页面结构不可行的厂商在周报 uncovered 里明说原因。
const { query: defaultQuery } = require('../../config/db')
const { ensureDeviceModelCatalogTable, ensureDeviceModelAliasesTable } = require('./schema')
const { normalizeAlias, deduplicateAliases } = require('./normalize')
const { findCatalogMatch } = require('./asset-normalization')
const { getProvider, getNetworkGuardrail } = require('./provider-registry')
const { writeSyncReport } = require('./report')

const MANUFACTURER_CONFIDENCE = 0.8
const MAX_MODELS_PER_VENDOR = 500
const FETCH_TIMEOUT_MS = 15000

// 交换机 S 系列（H3C / 华为 CloudEngine）：S + 4-5 位数字 + 可选字母后缀 + 可选 -扩展段
const SWITCH_S_PATTERN = /\bS\d{4,5}[A-Z]{0,3}(?:-[A-Z0-9]{1,10}){0,3}\b/g

// 页面结构可行的厂商（2026-12-05 实测服务端渲染可直接解析）
const VENDORS = [
  {
    key: 'synology',
    brand: 'Synology',
    category: 'storage',
    urls: ['https://www.synology.com/en-us/products'],
    // 尾部不能用 \b（型号以 + 结尾时 + 与后续符号之间没有词边界），用负向前瞻
    pattern: /\b(?:DS|RS|FS|SA)\d{3,4}(?:xs\+?|j|se|play|slim|\+)?(?![\w+])/gi,
  },
  {
    key: 'qnap',
    brand: 'QNAP',
    category: 'storage',
    urls: ['https://www.qnap.com/en/product'],
    pattern: /\b(?:TS|TVS|TDS|TL|TR)-\d{2,5}[A-Za-z]{0,5}\b/g,
  },
  {
    key: 'h3c',
    brand: 'H3C',
    category: 'network',
    urls: ['https://www.h3c.com/cn/Products_and_Solution/'],
    pattern: SWITCH_S_PATTERN,
  },
  {
    key: 'huawei-network',
    brand: 'Huawei',
    category: 'network',
    urls: ['https://e.huawei.com/cn/products/switches'],
    pattern: SWITCH_S_PATTERN,
  },
  {
    key: 'huawei-storage',
    brand: 'Huawei',
    category: 'storage',
    urls: ['https://e.huawei.com/cn/products/storage'],
    pattern: /\bOceanStor\s+(?:Dorado\s+)?\d{4,5}(?:\s+V\d+)?\b/gi,
  },
]

// approved-v1 范围内但页面结构暂不可行的厂商：JS 动态渲染 / 反爬拦截，周报明说
const UNCOVERED = [
  { brand: 'HPE', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
  { brand: 'Dell', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
  { brand: 'Dell EMC', reason: '同 Dell（JS 动态渲染）' },
  { brand: 'Lenovo', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
  { brand: 'IBM', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
  { brand: 'Cisco', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
  { brand: 'NetApp', reason: '官网返回 403（反爬拦截）' },
  { brand: 'HDS', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
  { brand: 'Brocade', reason: '官网（broadcom.com）页面结构不开放静态抓取' },
  { brand: 'F5', reason: '产品列表页 JS 动态渲染，静态抓取取不到型号' },
]

function isAllowlisted(url, allowlistDomains) {
  let hostname
  try {
    hostname = new URL(url).hostname.toLowerCase()
  } catch {
    return false
  }
  return (allowlistDomains || []).some((domain) => {
    const d = String(domain || '').toLowerCase()
    return d && (hostname === d || hostname.endsWith(`.${d}`))
  })
}

function extractModels(html, pattern) {
  const source = String(html || '')
  const found = new Map()
  const regex = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`)
  let match
  while ((match = regex.exec(source)) && found.size < MAX_MODELS_PER_VENDOR) {
    const token = match[0].replace(/\s+/g, ' ').trim()
    if (token.length < 4 || token.length > 40) continue
    found.set(token.toLowerCase(), token)
  }
  return [...found.values()]
}

async function defaultFetchHtml(url) {
  const controller = new AbortController()
  const timeout = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(url, {
      signal: controller.signal,
      headers: {
        accept: 'text/html,application/xhtml+xml',
        'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
        'user-agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
      },
    })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return await response.text()
  } finally {
    clearTimeout(timeout)
  }
}

// 单厂商同步：抓页面 → 解析 → 匹配去重 → 只增不入库已有
async function syncVendor(runQuery, matchModel, fetchHtml, vendor) {
  const result = {
    key: vendor.key,
    brand: vendor.brand,
    category: vendor.category,
    status: 'ok',
    fetchedPages: 0,
    extractedCount: 0,
    insertedCount: 0,
    inserted: [],
    skippedExisting: 0,
    ambiguous: 0,
    errors: [],
  }

  const htmlParts = []
  for (const url of vendor.urls) {
    if (!isAllowlisted(url, vendor.allowlistDomains)) {
      result.status = 'failed'
      result.errors.push(`域名不在 allowlist：${url}`)
      return result
    }
    try {
      htmlParts.push(await fetchHtml(url))
      result.fetchedPages += 1
    } catch (error) {
      result.errors.push(`${url}：${error?.name === 'AbortError' ? 'fetch timeout' : error?.message}`)
    }
  }
  if (!htmlParts.length) {
    result.status = 'failed'
    return result
  }

  const models = deduplicateAliases(htmlParts.flatMap((html) => extractModels(html, vendor.pattern)))
  result.extractedCount = models.length

  for (const token of models) {
    const canonicalModel = `${vendor.brand} ${token}`.replace(/\s+/g, ' ').trim()
    let matched = null
    try {
      matched = (await matchModel(token)) || (await matchModel(canonicalModel))
    } catch {
      result.ambiguous += 1
      continue
    }
    if (matched) {
      result.skippedExisting += 1
      continue
    }

    try {
      const inserted = await runQuery(
        `INSERT IGNORE INTO device_model_catalog (
           brand, category, canonical_model, part_number, source_provider, source_reference,
           confidence, is_active, synced_at
         ) VALUES (
           :brand, :category, :canonicalModel, :partNumber, 'manufacturer', :sourceReference,
           :confidence, 1, CURRENT_TIMESTAMP
         )`,
        {
          brand: vendor.brand,
          category: vendor.category,
          canonicalModel,
          partNumber: token,
          sourceReference: vendor.urls[0],
          confidence: MANUFACTURER_CONFIDENCE,
        },
      )
      if (Number(inserted?.affectedRows || 0) === 0) {
        result.skippedExisting += 1
        continue
      }
      const rows = await runQuery(
        `SELECT id FROM device_model_catalog
         WHERE brand = :brand AND category = :category AND canonical_model = :canonicalModel
         LIMIT 1`,
        { brand: vendor.brand, category: vendor.category, canonicalModel },
      )
      const catalogId = rows?.[0]?.id
      if (catalogId) {
        for (const alias of deduplicateAliases([canonicalModel, token])) {
          const normalizedAlias = normalizeAlias(alias)
          if (!normalizedAlias) continue
          await runQuery(
            `INSERT IGNORE INTO device_model_aliases (catalog_id, normalized_alias, provider_scope)
             VALUES (:catalogId, :normalizedAlias, 'approved-v1')`,
            { catalogId, normalizedAlias },
          )
        }
      }
      result.insertedCount += 1
      if (result.inserted.length < 200) result.inserted.push(canonicalModel)
    } catch (error) {
      result.errors.push(`${canonicalModel}：${error?.message}`)
    }
  }

  if (result.errors.length) result.status = result.insertedCount || result.skippedExisting ? 'partial' : 'failed'
  return result
}

// deps 可注入（测试用）：query / matchModel / fetchHtml / ensureSchema / writeReport / vendors
async function manufacturerSync(options = {}) {
  const provider = getProvider('manufacturer')
  const runQuery = options.query || defaultQuery
  const matchModel = options.matchModel || findCatalogMatch
  const fetchHtml = options.fetchHtml || defaultFetchHtml
  const ensureSchema = options.ensureSchema || (async () => {
    await ensureDeviceModelCatalogTable()
    await ensureDeviceModelAliasesTable()
  })
  const writeReport = options.writeReport || writeSyncReport

  if (getNetworkGuardrail()) {
    const report = { status: 'network_disabled', message: 'DEVICE_MODEL_SYNC_DISABLE_NETWORK=1', vendors: [], uncovered: UNCOVERED }
    writeReport('manufacturer', report)
    return report
  }

  await ensureSchema()

  const vendors = (options.vendors || VENDORS).map((vendor) => ({ ...vendor, allowlistDomains: provider?.allowlistDomains || [] }))
  const vendorResults = []
  for (const vendor of vendors) {
    try {
      vendorResults.push(await syncVendor(runQuery, matchModel, fetchHtml, vendor))
    } catch (error) {
      // 单厂商失败不阻塞其他厂商
      vendorResults.push({
        key: vendor.key,
        brand: vendor.brand,
        category: vendor.category,
        status: 'failed',
        errors: [error?.message || 'unknown error'],
        insertedCount: 0,
        inserted: [],
      })
    }
  }

  const report = {
    status: vendorResults.every((r) => r.status === 'failed') ? 'failed' : (vendorResults.some((r) => r.status !== 'ok') ? 'partial' : 'ok'),
    insertedCount: vendorResults.reduce((sum, r) => sum + Number(r.insertedCount || 0), 0),
    vendors: vendorResults,
    uncovered: UNCOVERED,
  }
  const paths = writeReport('manufacturer', report)
  report.reportPath = paths.latestPath
  console.log(`[device-model-catalog] manufacturer 完成：${vendorResults.map((r) => `${r.brand} +${r.insertedCount || 0}${r.status !== 'ok' ? `(${r.status})` : ''}`).join('，')}`)
  return report
}

module.exports = {
  manufacturerSync,
  extractModels,
  isAllowlisted,
  VENDORS,
  UNCOVERED,
  MANUFACTURER_CONFIDENCE,
}
