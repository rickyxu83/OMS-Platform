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
// lenovopress sitemap 约 500KB，腾讯云出口实测需 ~35s，15s 不够
const FETCH_TIMEOUT_MS = 45000

// 交换机 S 系列（H3C / 华为 CloudEngine）：S + 4-5 位数字 + 可选字母后缀 + 可选 -扩展段
const SWITCH_S_PATTERN = /\bS\d{4,5}[A-Z]{0,3}(?:-[A-Z0-9]{1,10}){0,3}\b/g

// NetApp：docs.netapp.com 的 ONTAP supported-platforms 页列出 AFF A/C、ASA A/C、AFX、FAS 全型号。
// 页面上同型号两种写法（链接里 FAS2750、正文里 FAS 2750），统一归一化成带空格形态
function extractNetAppModels(html) {
  const found = new Map()
  const regex = /\b(?:AFF|ASA)\s?[AC]\d{2,4}\b|\bAFX\s?\d{1,2}K\b|\bFAS\s?\d{2,4}\b/gi
  let match
  while ((match = regex.exec(String(html || ''))) && found.size < MAX_MODELS_PER_VENDOR) {
    const token = match[0].toUpperCase().replace(/^(AFF|ASA|AFX|FAS)\s?(.*)$/, '$1 $2').replace(/\s+/g, ' ').trim()
    if (token.length < 4 || token.length > 40) continue
    found.set(token.toLowerCase(), token)
  }
  return [...found.values()]
}

// Lenovo：lenovopress.lenovo.com 的 sitemap.xml 枚举全部产品指南文档，
// slug 形如 lp0582-lenovo-thinksystem-db610s-gen6-fc-san-switch / lp0644-thinksystem-sr650-server-xeon-sp-gen1，
// 从 slug 解析 ThinkSystem 型号（server / storage / network 靠型号前缀分类）
function extractLenovoSitemapModels(xml) {
  const found = new Map()
  const regex = /thinksystem-(?:v\d-)?([a-z]{2}\d{2,5}[a-z]{0,2})(?:-(v\d))?/gi
  let match
  while ((match = regex.exec(String(xml || ''))) && found.size < MAX_MODELS_PER_VENDOR) {
    const part = `ThinkSystem ${match[1].toUpperCase()}${match[2] ? ` ${match[2].toUpperCase()}` : ''}`
    if (part.length < 4 || part.length > 40) continue
    found.set(part.toLowerCase(), part)
  }
  return [...found.values()]
}

// Lenovo ThinkSystem 型号前缀 → 类目：SR/ST/SN/SD/SE/HX/MG/HS 服务器，DE/DM/DS/DG 存储，DB/NE 网络
function lenovoCategory(part) {
  const code = String(part).replace(/^ThinkSystem\s+/i, '')
  if (/^(DE|DM|DS|DG)/i.test(code)) return 'storage'
  if (/^(DB|NE)/i.test(code)) return 'network'
  return 'server'
}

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
  {
    key: 'netapp',
    brand: 'NetApp',
    category: 'storage',
    urls: ['https://docs.netapp.com/us-en/ontap-systems/supported-platforms.html'],
    extract: extractNetAppModels,
  },
  {
    key: 'lenovo',
    brand: 'Lenovo',
    // slug 枚举间接推导型号，可信度略低于正文解析
    confidence: 0.7,
    urls: ['https://lenovopress.lenovo.com/sitemap.xml'],
    extract: extractLenovoSitemapModels,
    categorize: lenovoCategory,
  },
]

// approved-v1 范围内但页面结构暂不可行的厂商：反爬 / SPA 动态渲染（不用无头浏览器），周报明说
const UNCOVERED = [
  { brand: 'HPE', reason: 'www.hpe.com 在正式服（腾讯云）与海外两网均超时不可达；QuickSpecs PDF 的 h20195/psnow 链接最终 302 到 www.hpe.com，psnow 门户为 JS 应用壳——需无头浏览器' },
  { brand: 'Dell', reason: 'learn/lp 内容页两网实测均返回反爬 shell（无型号表）；QRG PDF 托管的 1worldsync CDN 非 Dell 官方域名不合规，i.dell.com 镜像被反爬接管——需无头浏览器' },
  { brand: 'Dell EMC', reason: '同 Dell（反爬 shell）' },
  { brand: 'IBM', reason: 'ibm.com/docs 返回 403（反爬拦截）——需无头浏览器' },
  { brand: 'Cisco', reason: '官网与产品文档页两网均 403（反爬拦截），无开放静态产品清单——需无头浏览器' },
  { brand: 'HDS', reason: 'docs.hitachivantara.com 为 JS 应用壳（静态抓取无内容），knowledgecenter.hitachivantara.com 不可达——需无头浏览器' },
  { brand: 'Brocade', reason: 'docs.broadcom.com 为 SPA 应用壳（静态抓取无内容），文档 URL 需站内搜索——需无头浏览器' },
  { brand: 'F5', reason: 'clouddocs.f5.com 仅 API/软件文档（SPA 壳），无硬件型号清单页——需无头浏览器' },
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
    category: vendor.category || 'mixed',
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
      // 瞬时网络抖动重试一次（docs.netapp.com 在正式服实测偶发 fetch failed，宿主/容器复测均正常）
      try {
        htmlParts.push(await fetchHtml(url))
      } catch {
        htmlParts.push(await fetchHtml(url))
      }
      result.fetchedPages += 1
    } catch (error) {
      result.errors.push(`${url}：${error?.name === 'AbortError' ? 'fetch timeout' : error?.message}`)
    }
  }
  if (!htmlParts.length) {
    result.status = 'failed'
    return result
  }

  const models = deduplicateAliases(htmlParts.flatMap((html) => (vendor.extract ? vendor.extract(html) : extractModels(html, vendor.pattern))))
  result.extractedCount = models.length

  for (const token of models) {
    const category = vendor.categorize ? vendor.categorize(token) : vendor.category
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
          category,
          canonicalModel,
          partNumber: token,
          sourceReference: vendor.urls[0],
          confidence: vendor.confidence || MANUFACTURER_CONFIDENCE,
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
        { brand: vendor.brand, category, canonicalModel },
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
        category: vendor.category || 'mixed',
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
  extractNetAppModels,
  extractLenovoSitemapModels,
  lenovoCategory,
  isAllowlisted,
  VENDORS,
  UNCOVERED,
  MANUFACTURER_CONFIDENCE,
}
