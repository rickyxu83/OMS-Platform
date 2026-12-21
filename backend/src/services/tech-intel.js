// 工程师产品与漏洞情报抓取、库存匹配与动态订阅扩充服务
// 数据源：CISA KEV 在野利用库 + NIST NVD CVE 2.0 API（含产品线定向查询） + Broadcom VMware 官方安全通告 API + Cisco PSIRT RSS + Red Hat Security API + Ubuntu USN RSS + Debian DSA RSS + Dell DSA 安全通告（PSIRT 索引中继）

const crypto = require('crypto')
const { query } = require('../config/db')
const {
  BUILTIN_SUBSCRIPTIONS,
  SEVERITY_LABELS,
  CATEGORY_LABELS,
  normalizeVendorKey,
  cvssToSeverity,
  inferVendorsFromModelText,
  extractDeviceFamilyTokens,
  extractOrderKeywords,
  parseRssXml,
  parseNvdCve,
  parsePsirtIndexHtml,
  parseDellDsaIndexHtml,
  extractDellDsaProduct,
  isDellDsaNoise,
  matchIntelAgainstInventory,
  buildDynamicNvdQueries,
} = require('./tech-intel-catalog')

let tablesReady = false
let refreshInFlight = null

// ========== 基础设施 ==========

async function ensureTables() {
  if (tablesReady) return
  await query(
    `CREATE TABLE IF NOT EXISTS tech_intel_subscriptions (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      keyword VARCHAR(128) NOT NULL,
      display_name VARCHAR(128) NOT NULL,
      category ENUM('hardware', 'virtualization', 'os', 'backup', 'software') NOT NULL DEFAULT 'hardware',
      source ENUM('builtin', 'catalog', 'device', 'order', 'manual') NOT NULL DEFAULT 'builtin',
      review_status ENUM('confirmed', 'pending', 'blocked') NOT NULL DEFAULT 'confirmed',
      nvd_query VARCHAR(160) DEFAULT NULL,
      aliases_json TEXT DEFAULT NULL,
      match_count INT NOT NULL DEFAULT 0,
      sample_context VARCHAR(255) DEFAULT NULL,
      enabled TINYINT(1) NOT NULL DEFAULT 1,
      last_seen_at DATETIME DEFAULT CURRENT_TIMESTAMP,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_intel_sub_keyword (keyword),
      KEY idx_intel_sub_cat_enabled (category, enabled)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  // 存量表惰性补列（支持人工确认/屏蔽治理与手动新增）
  const reviewCols = await query(
    `SELECT column_name AS col
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'tech_intel_subscriptions'
       AND column_name = 'review_status'`,
  )
  if (!reviewCols.length) {
    await query("ALTER TABLE tech_intel_subscriptions ADD COLUMN review_status ENUM('confirmed', 'pending', 'blocked') NOT NULL DEFAULT 'confirmed' AFTER source")
  }
  await query("ALTER TABLE tech_intel_subscriptions MODIFY COLUMN source ENUM('builtin', 'catalog', 'device', 'order', 'manual') NOT NULL DEFAULT 'builtin'")

  await query(
    `CREATE TABLE IF NOT EXISTS tech_intel_items (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      dedup_key VARCHAR(191) NOT NULL,
      cve_id VARCHAR(64) DEFAULT NULL,
      intel_type ENUM('vulnerability', 'advisory', 'release') NOT NULL DEFAULT 'vulnerability',
      vendor VARCHAR(128) NOT NULL,
      vendor_key VARCHAR(128) NOT NULL,
      category ENUM('hardware', 'virtualization', 'os', 'backup', 'software') NOT NULL DEFAULT 'hardware',
      title VARCHAR(500) NOT NULL,
      summary TEXT DEFAULT NULL,
      cvss_score DECIMAL(3,1) DEFAULT NULL,
      severity ENUM('critical', 'high', 'medium', 'low', 'info') NOT NULL DEFAULT 'info',
      is_kev TINYINT(1) NOT NULL DEFAULT 0,
      affected_models_json TEXT DEFAULT NULL,
      fixed_versions VARCHAR(500) DEFAULT NULL,
      vendor_url VARCHAR(1000) DEFAULT NULL,
      source VARCHAR(64) NOT NULL,
      source_name VARCHAR(128) DEFAULT NULL,
      matched_catalog_models_json TEXT DEFAULT NULL,
      affected_customers_json TEXT DEFAULT NULL,
      related_vendor_customers_json TEXT DEFAULT NULL,
      affected_customer_count INT NOT NULL DEFAULT 0,
      match_scope ENUM('customer_model', 'customer_vendor', 'catalog', 'order_software') NOT NULL DEFAULT 'catalog',
      matched_keywords_json TEXT DEFAULT NULL,
      published_at DATETIME DEFAULT NULL,
      fetched_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      UNIQUE KEY uk_intel_dedup_key (dedup_key),
      KEY idx_intel_severity_pub (severity, is_kev, cvss_score, published_at),
      KEY idx_intel_published (published_at),
      KEY idx_intel_vendor (vendor_key)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  const relatedCols = await query(
    `SELECT column_name AS col
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'tech_intel_items'
       AND column_name = 'related_vendor_customers_json'`,
  )
  if (!relatedCols.length) {
    await query('ALTER TABLE tech_intel_items ADD COLUMN related_vendor_customers_json TEXT DEFAULT NULL AFTER affected_customers_json')
  }
  await query(
    "ALTER TABLE tech_intel_items MODIFY COLUMN match_scope ENUM('customer_model', 'customer_vendor', 'catalog', 'order_software', 'software_product') NOT NULL DEFAULT 'catalog'",
  )
  // 源健康监控（2026-12-17 佬拍板）：每源记录最近成功抓取与条数，连续失败或长期零新增显式告警
  await query(
    `CREATE TABLE IF NOT EXISTS tech_intel_source_runs (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      source_key VARCHAR(64) NOT NULL,
      source_name VARCHAR(128) NOT NULL,
      run_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      fetched_count INT NOT NULL DEFAULT 0,
      error_message VARCHAR(500) DEFAULT NULL,
      KEY idx_intel_source_runs_source (source_key, run_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  // 单条误报反馈（2026-12-17 佬拍板）：工程师在情报详情页点「误报/不适用」，沉淀排除词表
  await query(
    `CREATE TABLE IF NOT EXISTS tech_intel_feedback (
      id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
      item_id BIGINT UNSIGNED NOT NULL,
      user_id BIGINT UNSIGNED NOT NULL,
      action ENUM('false_positive', 'not_applicable') NOT NULL,
      note VARCHAR(500) DEFAULT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE KEY uk_intel_feedback_item_user (item_id, user_id),
      KEY idx_intel_feedback_item (item_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  tablesReady = true
}

function parseJsonSafe(value, fallback) {
  if (value == null || value === '') return fallback
  if (typeof value === 'object') return value
  try {
    return JSON.parse(value)
  } catch {
    return fallback
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fetchText(url, { headers = {}, timeoutMs = 10000 } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), timeoutMs)
  try {
    const res = await fetch(url, {
      signal: controller.signal,
      headers: {
        'User-Agent': 'OMS-Platform/1.0 (+https://oms.starkgrp.com)',
        Accept: 'application/json, application/xml, text/xml, */*',
        ...headers,
      },
    })
    const text = await res.text()
    return { status: res.status, text }
  } finally {
    clearTimeout(timer)
  }
}

function formatIsoNvd(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, '.000')
}

function toMysqlDatetime(value) {
  if (!value) return null
  const d = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(d.getTime())) return null
  const pad = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`
}

async function getIntelSettings() {
  try {
    const rows = await query(
      "SELECT setting_key, setting_value FROM system_settings WHERE setting_key IN ('intel.enabled', 'intel.nvdApiKey', 'intel.dellDsaIndexUrl')",
    )
    const map = {}
    for (const r of rows) map[r.setting_key] = r.setting_value
    return map
  } catch {
    return {}
  }
}

// ========== 1. 动态扩充订阅池 & 加载在用库存 ==========

async function loadInventoryAndSyncSubscriptions() {
  await ensureTables()

  // 1) 读型号库
  let catalogRows = []
  try {
    catalogRows = await query(
      'SELECT brand, category, canonical_model AS model FROM device_model_catalog WHERE is_active = 1',
    )
  } catch {
    catalogRows = []
  }

  // 2) 读客户在用设备
  let deviceRows = []
  try {
    deviceRows = await query(
      `SELECT d.id, d.customer_id AS customerId, c.name AS customerName, d.name AS deviceName, d.model
       FROM devices d
       JOIN customers c ON c.id = d.customer_id
       WHERE d.model IS NOT NULL AND LENGTH(TRIM(d.model)) > 0`,
    )
  } catch {
    deviceRows = []
  }

  // 3) 读工程师历史工单（近 1200 条，覆盖标题/描述、处理记录、结果说明、多工程师明细及关联设备型号/名称）
  let orderRows = []
  try {
    orderRows = await query(
      `SELECT so.customer_id AS customerId,
              c.name AS customerName,
              so.issue_description AS issueDescription,
              d.name AS deviceName,
              d.model AS deviceModel,
              sr.work_content AS workContent,
              sr.result_description AS resultDescription,
              (SELECT GROUP_CONCAT(we.work_content SEPARATOR ' ')
               FROM service_report_work_entries we
               WHERE we.service_order_id = so.id) AS workEntriesText
       FROM service_orders so
       LEFT JOIN customers c ON c.id = so.customer_id
       LEFT JOIN devices d ON d.id = so.device_id
       LEFT JOIN service_reports sr ON sr.service_order_id = so.id
       WHERE so.status != 'cancelled'
       ORDER BY so.id DESC
       LIMIT 1200`,
    )
  } catch (err) {
    console.error('[tech-intel] 读取历史工单失败:', err.message)
    orderRows = []
  }

  // 构造型号库结构 & 品牌计数
  const catalogBrandCounts = new Map()
  const catalogModels = []
  for (const row of catalogRows) {
    const brandKey = normalizeVendorKey(row.brand)
    if (!brandKey) continue
    catalogModels.push({
      brand: row.brand,
      brandKey,
      category: row.category,
      model: row.model,
    })
    const prev = catalogBrandCounts.get(brandKey) || { brand: row.brand, count: 0 }
    prev.count += 1
    catalogBrandCounts.set(brandKey, prev)
  }

  // 构造客户在用设备结构 & 厂商计数
  const deviceVendorCounts = new Map()
  const customerDevices = []
  for (const dev of deviceRows) {
    const modelText = [dev.model, dev.deviceName].filter(Boolean).join(' ')
    const vendorKeys = inferVendorsFromModelText(modelText)
    const familyTokens = extractDeviceFamilyTokens(dev.model || dev.deviceName)
    customerDevices.push({
      customerId: Number(dev.customerId),
      customerName: String(dev.customerName || ''),
      model: String(dev.model || dev.deviceName || '').trim(),
      vendorKeys,
      familyTokens,
    })
    for (const vk of vendorKeys) {
      deviceVendorCounts.set(vk, (deviceVendorCounts.get(vk) || 0) + 1)
    }
  }

  // 从历史工单提取产品/软件关键词
  const orderDiscoveries = extractOrderKeywords(orderRows)
  const orderKeywordCustomers = new Map()
  const orderDiscoveryByKey = new Map()
  for (const item of orderDiscoveries) {
    orderKeywordCustomers.set(item.keyword, item.customers)
    orderDiscoveryByKey.set(item.keyword, item)
  }

  // 汇总写入 tech_intel_subscriptions
  const builtinByKey = new Map(BUILTIN_SUBSCRIPTIONS.map((s) => [s.keyword, s]))
  const upsertEntries = new Map()

  // A. 内置主力厂商与软件（硬件厂商仅在型号库/在用设备/工单有出现时提高 match_count，但主力软件始终开启）
  for (const sub of BUILTIN_SUBSCRIPTIONS) {
    const catCnt = catalogBrandCounts.get(sub.keyword)?.count || 0
    const devCnt = deviceVendorCounts.get(sub.keyword) || 0
    const ord = orderDiscoveryByKey.get(sub.keyword)
    const ordCnt = ord?.count || 0
    let source = 'builtin'
    const hints = []
    if (devCnt > 0) {
      source = 'device'
      hints.push(`客户在用 ${devCnt} 台`)
    }
    if (catCnt > 0) {
      if (source === 'builtin') source = 'catalog'
      hints.push(`型号库 ${catCnt} 款`)
    }
    if (ordCnt > 0) {
      hints.push(`历史工单提及 ${ordCnt} 次`)
    }
    upsertEntries.set(sub.keyword, {
      keyword: sub.keyword,
      displayName: sub.displayName,
      category: sub.category,
      source,
      nvdQuery: sub.nvdQuery || sub.displayName,
      aliases: sub.aliases,
      matchCount: devCnt * 10 + catCnt + ordCnt * 2,
      sampleContext: hints.join(' · ') || (sub.category === 'hardware' ? '主力硬件厂商基线' : '基础软件基线'),
    })
  }

  // B. 型号库中新增的未知品牌自动加入
  for (const [brandKey, info] of catalogBrandCounts.entries()) {
    if (upsertEntries.has(brandKey)) continue
    const devCnt = deviceVendorCounts.get(brandKey) || 0
    upsertEntries.set(brandKey, {
      keyword: brandKey,
      displayName: info.brand,
      category: 'hardware',
      source: devCnt > 0 ? 'device' : 'catalog',
      nvdQuery: info.brand,
      aliases: [brandKey, String(info.brand).toLowerCase()],
      matchCount: devCnt * 10 + info.count,
      sampleContext: devCnt > 0 ? `客户在用 ${devCnt} 台 · 型号库 ${info.count} 款` : `来自型号库 ${info.count} 款`,
    })
  }

  // C. 工程师历史工单动态发现的新产品/软件关键词自动增补
  // - 扩展词典命中的明确企业产品（如深信服/Zabbix/Docker/爱数等）：自动启用并标 pending 便于人工复核或屏蔽
  // - 正则猜测的未知「产品+版本」词：先入 pending 且默认不启用（enabled=0），经人工点「确认启用」才纳入抓取，防止误提取噪音
  for (const item of orderDiscoveries) {
    if (upsertEntries.has(item.keyword)) continue
    upsertEntries.set(item.keyword, {
      keyword: item.keyword,
      displayName: item.displayName,
      category: item.category,
      source: 'order',
      reviewStatus: 'pending',
      enabled: item.isPatternCandidate ? 0 : 1,
      nvdQuery: item.nvdQuery || item.displayName,
      aliases: item.aliases,
      matchCount: item.count * 3,
      sampleContext: item.isPatternCandidate
        ? `工单模式候选 ${item.count} 次（待人工确认，如：${item.sampleContext.slice(0, 34)}）`
        : `工单自动发现 ${item.count} 次（如：${item.sampleContext.slice(0, 38)}）`,
    })
  }

  for (const entry of upsertEntries.values()) {
    await query(
      `INSERT INTO tech_intel_subscriptions
         (keyword, display_name, category, source, review_status, nvd_query, aliases_json, match_count, sample_context, enabled, last_seen_at)
       VALUES
         (:keyword, :displayName, :category, :source, :reviewStatus, :nvdQuery, :aliasesJson, :matchCount, :sampleContext, :enabled, NOW())
       ON DUPLICATE KEY UPDATE
         display_name = CASE WHEN source = 'manual' THEN display_name ELSE VALUES(display_name) END,
         category = CASE WHEN source = 'manual' THEN category ELSE VALUES(category) END,
         source = CASE
           WHEN source = 'manual' THEN 'manual'
           WHEN source = 'order' AND VALUES(source) = 'builtin' THEN 'order'
           ELSE VALUES(source) END,
         nvd_query = COALESCE(VALUES(nvd_query), nvd_query),
         aliases_json = CASE WHEN source = 'manual' THEN aliases_json ELSE VALUES(aliases_json) END,
         match_count = VALUES(match_count),
         sample_context = CASE WHEN source = 'manual' THEN sample_context ELSE VALUES(sample_context) END,
         -- 人工已屏蔽（blocked）或已确认（confirmed）的状态永久保留，定时扫描不得覆盖
         review_status = review_status,
         enabled = enabled,
         last_seen_at = NOW()`,
      {
        keyword: entry.keyword.slice(0, 128),
        displayName: entry.displayName.slice(0, 128),
        category: entry.category,
        source: entry.source,
        reviewStatus: entry.reviewStatus || 'confirmed',
        nvdQuery: entry.nvdQuery ? entry.nvdQuery.slice(0, 160) : null,
        aliasesJson: JSON.stringify(entry.aliases || [entry.keyword]),
        matchCount: entry.matchCount || 0,
        sampleContext: entry.sampleContext ? entry.sampleContext.slice(0, 255) : null,
        enabled: entry.enabled === 0 ? 0 : 1,
      },
    )
  }

  const subRows = await query(
    `SELECT id, keyword, display_name AS displayName, category, source, review_status AS reviewStatus,
            nvd_query AS nvdQuery, aliases_json AS aliasesJson, match_count AS matchCount,
            sample_context AS sampleContext, enabled, last_seen_at AS lastSeenAt
     FROM tech_intel_subscriptions
     WHERE enabled = 1 AND review_status != 'blocked'
     ORDER BY match_count DESC, id ASC`,
  )

  const subscriptions = subRows.map((row) => ({
    ...row,
    aliases: parseJsonSafe(row.aliasesJson, builtinByKey.get(row.keyword)?.aliases || [row.keyword]),
  }))

  // 订阅治理（2026-12-17 佬拍板）：pending 状态 30 天未确认自动删除，防噪音堆积
  await query(
    `DELETE FROM tech_intel_subscriptions
     WHERE review_status = 'pending' AND created_at < DATE_SUB(NOW(), INTERVAL 30 DAY)`,
  )

  return {
    subscriptions,
    catalogModels,
    customerDevices,
    orderKeywordCustomers,
    autoDiscoveredCount: subscriptions.filter((s) => s.source === 'order').length,
  }
}

// ========== 2. 多源抓取器 ==========

// Source 1: CISA KEV 在野利用漏洞库（单次 JSON 请求，覆盖全部主力硬件/软件厂商）
async function fetchCisaKevItems() {
  const results = []
  try {
    const { status, text } = await fetchText(
      'https://www.cisa.gov/sites/default/files/feeds/known_exploited_vulnerabilities.json',
      { timeoutMs: 12000 },
    )
    if (status !== 200) return results
    const json = JSON.parse(text)
    const vulns = Array.isArray(json?.vulnerabilities) ? json.vulnerabilities : []
    // 按 dateAdded 倒序取近 400 条（覆盖近 2 年高危在野利用漏洞，避免一次扫描过多陈年数据）
    const sorted = [...vulns].sort((a, b) => String(b.dateAdded || '').localeCompare(String(a.dateAdded || '')))
    for (const v of sorted.slice(0, 350)) {
      if (!v.cveID) continue
      const urlMatch = String(v.notes || '').match(/https?:\/\/[^\s;)]+/)
      const vendorUrl = urlMatch ? urlMatch[0] : `https://nvd.nist.gov/vuln/detail/${v.cveID}`
      const isRansomware = String(v.knownRansomwareCampaignUse || '').toLowerCase() === 'known'
      const productLabel = [v.vendorProject, v.product].filter(Boolean).join(' ')
      results.push({
        dedupKey: v.cveID,
        cveId: v.cveID,
        intelType: 'vulnerability',
        vendorHint: v.vendorProject || '',
        productHint: v.product || '',
        title: `${v.cveID} · ${v.vulnerabilityName || productLabel}`,
        summary: [v.shortDescription, v.requiredAction ? `修复建议：${v.requiredAction}` : ''].filter(Boolean).join(' '),
        cvssScore: null,
        severity: isRansomware ? 'critical' : 'high',
        isKev: true,
        affectedModels: productLabel ? [productLabel] : [],
        fixedVersions: v.requiredAction ? String(v.requiredAction).slice(0, 480) : null,
        vendorUrl,
        source: 'cisa_kev',
        sourceName: 'CISA KEV 在野利用库',
        publishedAt: v.dateAdded ? new Date(`${v.dateAdded}T00:00:00Z`) : null,
      })
    }
  } catch (err) {
    console.warn('[tech-intel] CISA KEV fetch failed:', err.message)
  }
  return results
}

// Source 2: NIST NVD CVE 2.0 API（按产品线/厂商/软件关键词抓近期 CVE，自动遵守 120 天窗口、支持 429 退避重试与尾页抓最新）
async function fetchNvdKeywordItems(
  keywordQuery,
  { apiKey = '', days = 115, resultsPerPage = 15, preferLatest = true, delayMs = 6200 } = {},
) {
  const results = []
  const safeDays = Math.min(115, Math.max(7, Number(days) || 115))
  const headers = apiKey ? { apiKey } : {}
  const end = new Date()
  const start = new Date(end.getTime() - safeDays * 24 * 3600 * 1000)

  const requestPage = async (startIndex = 0) => {
    const params = new URLSearchParams({
      keywordSearch: keywordQuery,
      pubStartDate: formatIsoNvd(start),
      pubEndDate: formatIsoNvd(end),
      resultsPerPage: String(resultsPerPage),
    })
    if (startIndex > 0) params.set('startIndex', String(startIndex))
    const url = `https://services.nvd.nist.gov/rest/json/cves/2.0?${params.toString()}`
    let resp = await fetchText(url, { headers, timeoutMs: 14000 })
    if (resp.status === 429) {
      console.warn(`[tech-intel] NVD query "${keywordQuery}" hit HTTP 429, backing off ${Math.max(delayMs, 6500)}ms...`)
      await sleep(Math.max(delayMs, 6500))
      resp = await fetchText(url, { headers, timeoutMs: 14000 })
    }
    if (resp.status !== 200) {
      console.warn(`[tech-intel] NVD query "${keywordQuery}" HTTP ${resp.status}`)
      return null
    }
    return JSON.parse(resp.text)
  }

  try {
    const firstJson = await requestPage(0)
    if (!firstJson) return results
    let list = Array.isArray(firstJson?.vulnerabilities) ? firstJson.vulnerabilities : []
    const totalResults = Number(firstJson?.totalResults || list.length)
    // NVD 默认按发布时间正序返回；总量超过单页时补拉尾页，确保始终拿到最新漏洞（如 PowerStore 47 条 / VMware 38 条 / Veeam 42 条）
    if (preferLatest && totalResults > resultsPerPage) {
      await sleep(apiKey ? 300 : Math.max(delayMs, 6200))
      const tailJson = await requestPage(Math.max(0, totalResults - resultsPerPage))
      if (tailJson && Array.isArray(tailJson.vulnerabilities)) {
        list = [...tailJson.vulnerabilities.reverse(), ...list]
      }
    }
    for (const wrapper of list) {
      const parsed = parseNvdCve(wrapper)
      if (!parsed) continue
      // 保留中危及以上（或有明确 CVSS >= 4.0）避免噪音
      if (parsed.cvssScore != null && parsed.cvssScore < 4.0) continue
      results.push({ ...parsed, vendorHint: keywordQuery })
    }
  } catch (err) {
    console.warn(`[tech-intel] NVD query "${keywordQuery}" failed:`, err.message)
  }
  return results
}

// 用 NVD 单 CVE 查询给 KEV 补齐精确 CVSS 分数与修复版本
async function enrichCveFromNvd(cveId, apiKey = '') {
  try {
    const headers = apiKey ? { apiKey } : {}
    const { status, text } = await fetchText(
      `https://services.nvd.nist.gov/rest/json/cves/2.0?cveId=${encodeURIComponent(cveId)}`,
      { headers, timeoutMs: 8000 },
    )
    if (status !== 200) return null
    const json = JSON.parse(text)
    const wrapper = json?.vulnerabilities?.[0]
    return wrapper ? parseNvdCve(wrapper) : null
  } catch {
    return null
  }
}

// Source 3: Cisco PSIRT 官方 RSS
async function fetchCiscoRssItems() {
  const results = []
  try {
    const { status, text } = await fetchText(
      'https://sec.cloudapps.cisco.com/security/center/psirtrss20/CiscoSecurityAdvisory.xml',
      { timeoutMs: 10000 },
    )
    if (status !== 200) return results
    const items = parseRssXml(text).slice(0, 20)
    for (const item of items) {
      const cveId = item.cves[0] || null
      const sevMatch = item.summary.match(/\b(Critical|High|Medium|Low)\b/i)
      const cvssMatch = item.summary.match(/CVSS[^0-9]{0,12}(\d{1,2}\.\d)/i)
      const cvssScore = cvssMatch ? Number(cvssMatch[1]) : null
      const hash = crypto.createHash('sha1').update(item.url || item.guid).digest('hex').slice(0, 16)
      results.push({
        dedupKey: cveId || `cisco:${hash}`,
        cveId,
        intelType: 'advisory',
        vendorHint: 'Cisco',
        productHint: item.title,
        title: item.title,
        summary: item.summary,
        cvssScore,
        severity: cvssToSeverity(cvssScore, sevMatch?.[1] || 'high'),
        isKev: false,
        affectedModels: ['Cisco Security Advisory'],
        fixedVersions: '请参见 Cisco 官方安全通告中的 Fixed Releases',
        vendorUrl: item.url,
        source: 'cisco_rss',
        sourceName: 'Cisco PSIRT 官方通告',
        publishedAt: item.publishedAt,
      })
    }
  } catch (err) {
    console.warn('[tech-intel] Cisco RSS fetch failed:', err.message)
  }
  return results
}

// Source 4: Broadcom / VMware 官方安全通告 JSON API（原 blogs.vmware.com/security/feed 已停发正式 VMSA，改为直连 Broadcom 官方接口）
async function fetchBroadcomVmwareAdvisories() {
  const results = []
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 12000)
    let text = ''
    let status = 0
    try {
      const res = await fetch(
        'https://support.broadcom.com/web/ecx/security-advisory/-/securityadvisory/getSecurityAdvisoryList',
        {
          method: 'POST',
          signal: controller.signal,
          headers: {
            'Content-Type': 'application/json',
            'User-Agent': 'Mozilla/5.0 (compatible; OMS-Platform/1.0)',
            Accept: 'application/json',
          },
          body: JSON.stringify({
            pageNumber: 0,
            pageSize: 15,
            searchVal: '',
            segment: 'VC',
            sortInfo: { column: 'updated', order: 'DESC' },
          }),
        },
      )
      status = res.status
      text = await res.text()
    } finally {
      clearTimeout(timer)
    }
    if (status !== 200) return results
    const json = JSON.parse(text)
    const list = Array.isArray(json?.data?.list) ? json.data.list : []
    for (const item of list) {
      const title = String(item.title || '').trim()
      if (!title || !/\bVMSA-\d{4}-\d+/i.test(title)) continue
      // 过滤与 VMware 虚拟化栈无关的纯第三方组件通告（如未提及 VMware/ESX/vCenter/VCF 的独立开源通报）
      if (!/\b(?:vmware|esxi?|vcenter|vsphere|vsan|nsx|sddc|cloud\s+foundation|aria|workstation|fusion|tools)\b/i.test(title)) {
        continue
      }
      const cves = String(item.affectedCve || '')
        .match(/CVE-\d{4}-\d{4,7}/gi) || []
      const uniqueCves = [...new Set(cves.map((c) => c.toUpperCase()))]
      const primaryCve = uniqueCves[0] || null
      const vmsaMatch = title.match(/\bVMSA-\d{4}-\d+(?:\.\d+)?\b/i)
      const dedupKey = vmsaMatch ? vmsaMatch[0].toUpperCase() : `broadcom:${item.documentId || item.notificationId}`

      const models = []
      if (/\besxi?\b/i.test(title)) models.push('VMware ESXi / ESX')
      if (/\bvcenter\b/i.test(title)) models.push('VMware vCenter Server')
      if (/\bvsphere\b/i.test(title)) models.push('VMware vSphere')
      if (/\bcloud\s+foundation\b|\bsddc\s+manager\b/i.test(title)) models.push('VMware Cloud Foundation / SDDC Manager')
      if (/\btools\b/i.test(title)) models.push('VMware Tools')
      if (/\bnsx\b/i.test(title)) models.push('VMware NSX')
      if (/\bvsan\b/i.test(title)) models.push('VMware vSAN')
      if (/\bworkstation\b|\bfusion\b/i.test(title)) models.push('VMware Workstation / Fusion')
      if (!models.length) models.push('VMware vSphere / ESXi / vCenter')

      const pubDate = item.published ? new Date(item.published) : (item.updated ? new Date(item.updated) : null)
      results.push({
        dedupKey,
        cveId: primaryCve,
        intelType: 'advisory',
        vendorHint: 'VMware',
        productHint: models.join(' / '),
        title,
        summary: uniqueCves.length
          ? `Broadcom 官方安全通告（${item.documentId || dedupKey}），涉及 ${uniqueCves.length} 个 CVE：${uniqueCves.slice(0, 10).join('、')}${uniqueCves.length > 10 ? ' 等' : ''}。请按通告核对客户现场 ESXi / vCenter / VCF 版本并安排升级。`
          : `Broadcom 官方安全通告（${item.documentId || dedupKey}），请核对客户现场 VMware 产品运行版本。`,
        cvssScore: null,
        severity: cvssToSeverity(null, item.severity || 'high'),
        isKev: false,
        affectedModels: models,
        fixedVersions: '请参见 Broadcom 官方 VMSA 安全通告中的 Response Matrix 补丁版本',
        vendorUrl: item.notificationUrl || 'https://support.broadcom.com/web/ecx/security-advisory',
        source: 'broadcom_vmware',
        sourceName: 'VMware / Broadcom 官方安全通告',
        publishedAt: pubDate && !Number.isNaN(pubDate.getTime()) ? pubDate : null,
      })
    }
  } catch (err) {
    console.warn('[tech-intel] Broadcom VMware API fetch failed:', err.message)
  }
  return results
}

// Source 5: Red Hat Security Data CVE JSON API
async function fetchRedhatApiItems() {
  const results = []
  const { status, text } = await fetchText(
    'https://access.redhat.com/hydra/rest/securitydata/cve.json?per_page=25',
    { timeoutMs: 15000 },
  )
  if (status !== 200) throw new Error(`Red Hat API HTTP ${status}`)
  const list = JSON.parse(text)
  if (!Array.isArray(list)) throw new Error('Red Hat API 返回格式异常')
  for (const item of list) {
    if (!item.CVE) continue
    const score = item.cvss3_score != null ? Number(item.cvss3_score) : null
    const sev = cvssToSeverity(score, item.severity)
    // Red Hat 流较密，只保留高危/严重条目避免刷屏
    if (sev !== 'critical' && sev !== 'high') continue
    const pkgs = Array.isArray(item.affected_packages) ? item.affected_packages.slice(0, 6) : []
    results.push({
      dedupKey: item.CVE,
      cveId: item.CVE,
      intelType: 'vulnerability',
      vendorHint: 'Red Hat',
      productHint: 'Red Hat Enterprise Linux',
      title: `${item.CVE} · ${item.bugzilla_description || 'Red Hat Enterprise Linux 安全漏洞'}`,
      summary: item.bugzilla_description || '',
      cvssScore: score,
      severity: sev,
      isKev: false,
      affectedModels: pkgs.length ? pkgs : ['Red Hat Enterprise Linux'],
      fixedVersions: Array.isArray(item.advisories) && item.advisories.length ? `参见 RHSA 通告：${item.advisories.slice(0, 4).join('、')}` : '请通过 yum/dnf 升级至官方修复包',
      vendorUrl: `https://access.redhat.com/security/cve/${item.CVE}`,
      source: 'redhat_api',
      sourceName: 'Red Hat 安全通告',
      publishedAt: item.public_date ? new Date(item.public_date) : null,
    })
  }
  return results
}

// Source 6: Ubuntu Security Notices (USN) RSS
async function fetchUbuntuRssItems() {
  const results = []
  try {
    const { status, text } = await fetchText('https://ubuntu.com/security/notices/rss.xml', { timeoutMs: 10000 })
    if (status !== 200) return results
    const items = parseRssXml(text).slice(0, 10)
    for (const item of items) {
      const cveId = item.cves[0] || null
      // 仅关注服务器/内核/核心基础组件相关通告
      if (!/linux|kernel|openssl|openssh|systemd|sudo|glibc|nginx|apache|postgresql|mysql|docker|qemu|kvm|samba|bind/i.test(`${item.title} ${item.summary}`)) {
        continue
      }
      const hash = crypto.createHash('sha1').update(item.url || item.guid).digest('hex').slice(0, 16)
      results.push({
        dedupKey: cveId || `ubuntu:${hash}`,
        cveId,
        intelType: 'advisory',
        vendorHint: 'Ubuntu',
        productHint: 'Ubuntu Linux',
        title: item.title,
        summary: item.summary,
        cvssScore: null,
        severity: /kernel|linux|openssh|openssl|sudo/i.test(item.title) ? 'high' : 'medium',
        isKev: false,
        affectedModels: ['Ubuntu Server / LTS'],
        fixedVersions: '请执行 apt update && apt upgrade 更新至 USN 指定版本',
        vendorUrl: item.url,
        source: 'ubuntu_rss',
        sourceName: 'Ubuntu USN 安全通告',
        publishedAt: item.publishedAt,
      })
    }
  } catch (err) {
    console.warn('[tech-intel] Ubuntu RSS fetch failed:', err.message)
  }
  return results
}

// Source 7: Debian Security Advisories (DSA) RSS
async function fetchDebianRssItems() {
  const results = []
  try {
    const { status, text } = await fetchText('https://www.debian.org/security/dsa-long', { timeoutMs: 10000 })
    if (status !== 200) return results
    const items = parseRssXml(text).slice(0, 8)
    for (const item of items) {
      if (!/linux|kernel|openssl|openssh|postgresql|mysql|mariadb|nginx|apache|qemu|samba|bind|sudo/i.test(`${item.title} ${item.summary}`)) {
        continue
      }
      const cveId = item.cves[0] || null
      const hash = crypto.createHash('sha1').update(item.url || item.guid).digest('hex').slice(0, 16)
      results.push({
        dedupKey: cveId || `debian:${hash}`,
        cveId,
        intelType: 'advisory',
        vendorHint: 'Debian',
        productHint: 'Debian Linux',
        title: item.title,
        summary: item.summary,
        cvssScore: null,
        severity: /linux|kernel|openssh|openssl/i.test(item.title) ? 'high' : 'medium',
        isKev: false,
        affectedModels: ['Debian Linux'],
        fixedVersions: '请参见 Debian DSA 升级至对应安全版本',
        vendorUrl: item.url,
        source: 'debian_rss',
        sourceName: 'Debian DSA 安全通告',
        publishedAt: item.publishedAt,
      })
    }
  } catch (err) {
    console.warn('[tech-intel] Debian RSS fetch failed:', err.message)
  }
  return results
}

// Source 8+: 厂商 PSIRT 官方通告索引中继（notcve.org）
// 为什么不直连各官网：2026-12-19/21 实测 Dell/NetApp/HPE/Huawei/IBM 官网普遍存在 Akamai 403、SPA 壳或停更 RSS；
// 经统一表格结构的 PSIRT 索引页中继解析通告编号/标题/发布日期/CVE，上游按串行节流避免触发并发限流。
// 失效不静默：HTTP 非 200、超时或页面结构变更解析为 0 条时抛错，由 fetchWithHealth 记入源健康监控（连续 3 次红灯）。
const DELL_DSA_INDEX_URL = 'https://notcve.org/advisories/dell_psirt/'
const DELL_ADVISORY_LIST_URL = 'https://www.dell.com/support/security/en-us/security-advisories'

function buildAdvisoryRelayUrl(indexUrl, advisoryId) {
  const base = String(indexUrl || DELL_DSA_INDEX_URL).replace(/\/?$/, '/').replace(/advisories\/[^/]*\/?$/, '')
  return `${base}advisory/${encodeURIComponent(advisoryId)}/`
}

async function fetchDellDsaItems(indexUrl = DELL_DSA_INDEX_URL) {
  const { status, text } = await fetchText(indexUrl, {
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
    timeoutMs: 18000,
  })
  if (status !== 200) throw new Error(`Dell DSA 索引 HTTP ${status}`)
  const rows = parseDellDsaIndexHtml(text, { limit: 60 })
  if (!rows.length) throw new Error('Dell DSA 索引页结构变更，解析到 0 条通告')
  const results = []
  for (const row of rows) {
    if (isDellDsaNoise(row.title)) continue
    const product = extractDellDsaProduct(row.title)
    results.push({
      dedupKey: row.dsaId,
      cveId: row.cves[0] || null,
      intelType: 'advisory',
      vendorHint: 'Dell',
      productHint: product,
      title: `${row.dsaId}: ${row.title}`,
      summary: `Dell 官方安全通告 ${row.dsaId}（${row.publishedDate || '发布日期未知'} 发布）${row.cves.length ? `，涉及 CVE：${row.cves.slice(0, 3).join('、')}${row.cves.length > 3 ? ` 等 ${row.cves.length} 个` : ''}` : ''}。严重度与修复版本以 Dell 官方通告为准。`,
      cvssScore: null,
      // Dell DSA 绝大多数为 High/Critical；CVE 未进 NVD 前无精确分数，先按高危展示，NVD 收录后由定向查询条目补齐 CVSS
      severity: 'high',
      isKev: false,
      affectedModels: [product, 'Dell Security Advisory'].filter(Boolean),
      fixedVersions: '请参见 Dell 官方安全通告中的 Remediation / Fix 版本',
      vendorUrl: buildAdvisoryRelayUrl(indexUrl, row.dsaId) || DELL_ADVISORY_LIST_URL,
      source: 'dell_dsa',
      sourceName: 'Dell DSA 安全通告',
      publishedAt: row.publishedDate ? new Date(`${row.publishedDate}T00:00:00Z`) : null,
    })
  }
  return results
}

const PSIRT_RELAY_SOURCES = [
  {
    sourceKey: 'netapp_psirt',
    sourceName: 'NetApp 官方安全通告（PSIRT 索引）',
    label: 'NetApp 安全通告',
    vendorHint: 'NetApp',
    indexUrl: 'https://notcve.org/advisories/netapp_psirt/',
    limit: 25,
    fixHint: '请参见 NetApp Security Advisory 中的修复版本与缓解措施',
  },
  {
    sourceKey: 'hpe_psirt',
    sourceName: 'HPE 官方安全通告（PSIRT 索引）',
    label: 'HPE 安全通告',
    vendorHint: 'HPE',
    indexUrl: 'https://notcve.org/advisories/hpe_psirt/',
    limit: 25,
    noiseRe: /\b(?:printer|laserjet|officejet|deskjet|laptop|elitebook|probook|icewall|chromebook)\b/i,
    fixHint: '请参见 HPE Security Bulletin 中的 Affected Products 与修复固件/软件版本',
  },
  {
    sourceKey: 'huawei_vdms',
    sourceName: '华为官方安全通告（PSIRT 索引）',
    label: '华为安全通告',
    vendorHint: 'Huawei',
    indexUrl: 'https://notcve.org/advisories/huawei_vdms/',
    limit: 25,
    noiseRe: /\b(?:harmonyos|emui|magicui|smartphone|phone|matepad|watch|earbuds|honor)\b/i,
    fixHint: '请参见华为 PSIRT 安全通告中的受影响版本与补丁包',
  },
  {
    sourceKey: 'ibm_psirt',
    sourceName: 'IBM 官方安全通告（PSIRT 索引）',
    label: 'IBM 安全通告',
    vendorHint: 'IBM',
    indexUrl: 'https://notcve.org/advisories/ibm_psirt/',
    limit: 25,
    fixHint: '请参见 IBM Security Bulletin 中的 Remediation / Fixes',
  },
  {
    sourceKey: 'f5_psirt',
    sourceName: 'F5 官方安全通告（PSIRT 索引）',
    label: 'F5 安全通告',
    vendorHint: 'F5',
    indexUrl: 'https://notcve.org/advisories/f5_psirt/',
    limit: 20,
    fixHint: '请参见 MyF5 安全通告中的 Fixes Introduced In 版本',
  },
  {
    sourceKey: 'checkpoint_sk',
    sourceName: 'Check Point 官方安全通告（SK 索引）',
    label: 'Check Point 安全通告',
    vendorHint: 'Check Point',
    indexUrl: 'https://notcve.org/advisories/checkpoint_sk/',
    limit: 20,
    fixHint: '请参见 Check Point SK 通告中的 Solution / Hotfix',
  },
  {
    sourceKey: 'palo_alto_psirt',
    sourceName: 'Palo Alto 官方安全通告（PAN-SA 索引）',
    label: 'Palo Alto 安全通告',
    vendorHint: 'Palo Alto',
    indexUrl: 'https://notcve.org/advisories/palo_alto_psirt_pan_sa/',
    limit: 15,
    fixHint: '请参见 Palo Alto Security Advisory 中的 Fixed Versions',
  },
]

async function fetchPsirtRelayItems(cfg) {
  const { status, text } = await fetchText(cfg.indexUrl, {
    headers: { Accept: 'text/html,application/xhtml+xml,*/*;q=0.8', 'Accept-Language': 'en-US,en;q=0.9' },
    timeoutMs: 18000,
  })
  if (status !== 200) throw new Error(`${cfg.vendorHint} PSIRT 索引 HTTP ${status}`)
  const rows = parsePsirtIndexHtml(text, { limit: cfg.limit || 25 })
  if (!rows.length) throw new Error(`${cfg.vendorHint} PSIRT 索引页结构变更，解析到 0 条通告`)
  const results = []
  for (const row of rows) {
    if (cfg.noiseRe && cfg.noiseRe.test(row.title)) continue
    results.push({
      dedupKey: `${cfg.sourceKey}:${row.advisoryId}`,
      cveId: row.cves[0] || null,
      intelType: 'advisory',
      vendorHint: cfg.vendorHint,
      productHint: row.title,
      title: `${row.advisoryId}: ${row.title}`,
      summary: `${cfg.label} ${row.advisoryId}（${row.publishedDate || '发布日期未知'} 发布）${row.cves.length ? `，涉及 CVE：${row.cves.slice(0, 3).join('、')}${row.cves.length > 3 ? ` 等 ${row.cves.length} 个` : ''}` : ''}。`,
      cvssScore: null,
      severity: /critical|rce|remote\s+code\s+execution|authentication\s+bypass|command\s+injection/i.test(row.title) ? 'high' : 'medium',
      isKev: false,
      affectedModels: [row.title.slice(0, 120)],
      fixedVersions: cfg.fixHint,
      vendorUrl: buildAdvisoryRelayUrl(cfg.indexUrl, row.advisoryId),
      source: cfg.sourceKey,
      sourceName: cfg.label,
      publishedAt: row.publishedDate ? new Date(`${row.publishedDate}T00:00:00Z`) : null,
    })
  }
  return results
}

// ========== 3. 主刷新流程（去重合并 + 库存匹配 + 严格命中才推） ==========

function mergeCandidateItems(items) {
  const byKey = new Map()
  for (const item of items) {
    if (!item?.dedupKey) continue
    const prev = byKey.get(item.dedupKey)
    if (!prev) {
      byKey.set(item.dedupKey, { ...item })
      continue
    }
    // 合并同 CVE 的多源数据：保留 KEV 标、更高 CVSS、更详尽的受影响型号/修复版本、官方厂商链接
    const prevScore = prev.cvssScore != null ? Number(prev.cvssScore) : -1
    const nextScore = item.cvssScore != null ? Number(item.cvssScore) : -1
    const bestScore = nextScore > prevScore ? item.cvssScore : prev.cvssScore
    const mergedModels = [...new Set([...(prev.affectedModels || []), ...(item.affectedModels || [])])].slice(0, 12)
    const preferNextUrl = item.vendorUrl && (!prev.vendorUrl || prev.vendorUrl.includes('nvd.nist.gov'))
    const mergedKev = Boolean(prev.isKev || item.isKev)
    const mergedSeverity = bestScore != null
      ? cvssToSeverity(bestScore, prev.severity)
      : (cvssToSeverity(null, item.severity) === 'critical' || prev.severity === 'critical' ? 'critical' : prev.severity)

    byKey.set(item.dedupKey, {
      ...prev,
      title: prev.source === 'cisa_kev' ? prev.title : (item.title || prev.title),
      summary: (item.summary && item.summary.length > (prev.summary || '').length) ? item.summary : prev.summary,
      cvssScore: bestScore,
      severity: mergedSeverity,
      isKev: mergedKev,
      affectedModels: mergedModels,
      fixedVersions: item.fixedVersions && item.source === 'nvd'
        ? item.fixedVersions
        : (prev.fixedVersions || item.fixedVersions),
      vendorUrl: preferNextUrl ? item.vendorUrl : prev.vendorUrl,
      sourceName: mergedKev && prev.source !== item.source
        ? `${prev.sourceName || prev.source} + ${item.sourceName || item.source}`.slice(0, 128)
        : prev.sourceName,
      publishedAt: item.publishedAt && (!prev.publishedAt || item.publishedAt > prev.publishedAt) ? item.publishedAt : prev.publishedAt,
    })
  }
  return [...byKey.values()]
}

async function refreshTechIntel() {
  if (refreshInFlight) return refreshInFlight
  refreshInFlight = (async () => {
    const startedAt = Date.now()
    await ensureTables()
    const settings = await getIntelSettings()
    if (settings['intel.enabled'] === 'false') {
      return { skipped: true, reason: 'intel_disabled' }
    }
    const nvdApiKey = String(settings['intel.nvdApiKey'] || '').trim()

    // 1) 同步订阅范围（型号库 + 在用设备 + 历史工单动态扩充）
    const inventory = await loadInventoryAndSyncSubscriptions()

    // 2) 并行抓取 CISA KEV + 厂商官方直连源（含 Broadcom VMware 官方安全通告 API）+ 源健康监控
    const sourceRuns = []
    const recordRun = (sourceKey, sourceName, fetchedCount, errorMessage = null) => {
      sourceRuns.push({ sourceKey, sourceName, fetchedCount, errorMessage })
    }
    const fetchWithHealth = async (sourceKey, sourceName, fetcher) => {
      try {
        const items = await fetcher()
        recordRun(sourceKey, sourceName, items.length)
        return items
      } catch (error) {
        recordRun(sourceKey, sourceName, 0, error.message || 'fetch failed')
        return []
      }
    }
    const [kevItems, ciscoItems, vmwareItems, redhatItems, ubuntuItems, debianItems] = await Promise.all([
      fetchWithHealth('cisa_kev', 'CISA KEV 在野利用库', fetchCisaKevItems),
      fetchWithHealth('cisco_rss', 'Cisco PSIRT RSS', fetchCiscoRssItems),
      fetchWithHealth('broadcom_vmware', 'Broadcom / VMware 官方安全通告 API', fetchBroadcomVmwareAdvisories),
      fetchWithHealth('redhat_api', 'Red Hat Security Data CVE API', fetchRedhatApiItems),
      fetchWithHealth('ubuntu_rss', 'Ubuntu Security Notices RSS', fetchUbuntuRssItems),
      fetchWithHealth('debian_rss', 'Debian Security Advisories RSS', fetchDebianRssItems),
    ])
    // 2b) 各厂商 PSIRT 索引中继串行轻节流抓取（避免并发打满上游触发连接中断），每源独立记入源健康灯
    const dellItems = await fetchWithHealth(
      'dell_dsa',
      'Dell DSA 安全通告（Dell PSIRT 索引）',
      () => fetchDellDsaItems(String(settings['intel.dellDsaIndexUrl'] || '').trim() || DELL_DSA_INDEX_URL),
    )
    const psirtRelayItems = []
    for (const cfg of PSIRT_RELAY_SOURCES) {
      await sleep(450)
      const batch = await fetchWithHealth(cfg.sourceKey, cfg.sourceName, () => fetchPsirtRelayItems(cfg))
      psirtRelayItems.push(...batch)
    }
    // 落库源健康记录（连续失败或长期零新增在情报区显式告警，绝不静默失效）
    for (const run of sourceRuns) {
      await query(
        `INSERT INTO tech_intel_source_runs (source_key, source_name, fetched_count, error_message)
         VALUES (:sourceKey, :sourceName, :fetchedCount, :errorMessage)`,
        run,
      )
    }

    // 3) 均衡分层 NVD 定向查询：客户在用存储产品线（PowerStore/Unity/ONTAP/OceanStor/HPE）+ 核心软件基线（VMware/Veeam/Windows Server/Veritas）+ 工单自动发现词 + 主力硬件厂商
    // NVD 源健康监控：按查询词聚合条数与失败原因
    const nvdTargets = buildDynamicNvdQueries(inventory, { maxQueries: 16 })
    const nvdItems = []
    const nvdRuns = new Map()
    // 无 API Key 时 NVD 限制 5 req / 30s：前 4 个快速突发，之后按 6.2s 节流避免 HTTP 429 静默丢数据
    const nvdDelayMs = nvdApiKey ? 250 : 6200
    for (let i = 0; i < nvdTargets.length; i++) {
      if (i > 0) {
        const waitMs = nvdApiKey ? 250 : (i < 4 ? 1200 : nvdDelayMs)
        await sleep(waitMs)
      }
      const target = nvdTargets[i]
      try {
        const batch = await fetchNvdKeywordItems(target.query, {
          apiKey: nvdApiKey,
          days: 115,
          resultsPerPage: target.resultsPerPage || 15,
          preferLatest: target.preferLatest !== false,
          delayMs: nvdDelayMs,
        })
        nvdItems.push(...batch)
        const prev = nvdRuns.get(target.keyword) || { fetchedCount: 0, errorMessage: null }
        nvdRuns.set(target.keyword, { fetchedCount: prev.fetchedCount + batch.length, errorMessage: prev.errorMessage })
      } catch (error) {
        const prev = nvdRuns.get(target.keyword) || { fetchedCount: 0, errorMessage: null }
        nvdRuns.set(target.keyword, { fetchedCount: prev.fetchedCount, errorMessage: error.message || 'fetch failed' })
      }
    }
    for (const [keyword, run] of nvdRuns) {
      await query(
        `INSERT INTO tech_intel_source_runs (source_key, source_name, fetched_count, error_message)
         VALUES (:sourceKey, :sourceName, :fetchedCount, :errorMessage)`,
        { sourceKey: `nvd_${keyword}`, sourceName: `NVD 定向查询（${keyword}）`, fetchedCount: run.fetchedCount, errorMessage: run.errorMessage },
      )
    }

    const allRaw = [
      ...kevItems,
      ...nvdItems,
      ...ciscoItems,
      ...vmwareItems,
      ...redhatItems,
      ...ubuntuItems,
      ...debianItems,
      ...dellItems,
      ...psirtRelayItems,
    ]
    const merged = mergeCandidateItems(allRaw)

    // 4) 严格「命中才推」匹配库存 + 给前 6 条缺 CVSS 的已命中 KEV 漏洞补拉 NVD 精确分数
    const matchedEntries = []
    let kevEnriched = 0
    for (const item of merged) {
      const match = matchIntelAgainstInventory(item, inventory)
      if (!match.matched) continue

      let enrichedItem = item
      if (item.isKev && item.cveId && item.cvssScore == null && kevEnriched < 6) {
        kevEnriched += 1
        await sleep(nvdDelayMs)
        const nvdDetail = await enrichCveFromNvd(item.cveId, nvdApiKey)
        if (nvdDetail) {
          enrichedItem = mergeCandidateItems([item, nvdDetail])[0]
        }
      }

      matchedEntries.push({ item: enrichedItem, match })
    }

    // 5) 入库 upsert
    let inserted = 0
    let updated = 0
    for (const { item, match } of matchedEntries) {
      const res = await query(
        `INSERT INTO tech_intel_items
           (dedup_key, cve_id, intel_type, vendor, vendor_key, category, title, summary,
            cvss_score, severity, is_kev, affected_models_json, fixed_versions, vendor_url,
            source, source_name, matched_catalog_models_json, affected_customers_json,
            related_vendor_customers_json, affected_customer_count, match_scope, matched_keywords_json, published_at, fetched_at)
         VALUES
           (:dedupKey, :cveId, :intelType, :vendor, :vendorKey, :category, :title, :summary,
            :cvssScore, :severity, :isKev, :affectedModelsJson, :fixedVersions, :vendorUrl,
            :source, :sourceName, :matchedCatalogModelsJson, :affectedCustomersJson,
            :relatedVendorCustomersJson, :affectedCustomerCount, :matchScope, :matchedKeywordsJson, :publishedAt, NOW())
         ON DUPLICATE KEY UPDATE
           cve_id = COALESCE(VALUES(cve_id), cve_id),
           vendor = VALUES(vendor),
           vendor_key = VALUES(vendor_key),
           category = VALUES(category),
           title = VALUES(title),
           summary = CASE WHEN LENGTH(COALESCE(VALUES(summary), '')) >= LENGTH(COALESCE(summary, '')) THEN VALUES(summary) ELSE summary END,
           cvss_score = COALESCE(GREATEST(COALESCE(cvss_score, 0), COALESCE(VALUES(cvss_score), 0)), VALUES(cvss_score), cvss_score),
           severity = CASE
             WHEN FIELD(VALUES(severity), 'info', 'low', 'medium', 'high', 'critical') >= FIELD(severity, 'info', 'low', 'medium', 'high', 'critical')
             THEN VALUES(severity) ELSE severity END,
           is_kev = GREATEST(is_kev, VALUES(is_kev)),
           affected_models_json = VALUES(affected_models_json),
           fixed_versions = COALESCE(VALUES(fixed_versions), fixed_versions),
           vendor_url = CASE
             WHEN VALUES(vendor_url) IS NOT NULL AND (vendor_url IS NULL OR vendor_url LIKE '%nvd.nist.gov%')
             THEN VALUES(vendor_url) ELSE vendor_url END,
           matched_catalog_models_json = VALUES(matched_catalog_models_json),
           affected_customers_json = VALUES(affected_customers_json),
           related_vendor_customers_json = VALUES(related_vendor_customers_json),
           affected_customer_count = VALUES(affected_customer_count),
           match_scope = VALUES(match_scope),
           matched_keywords_json = VALUES(matched_keywords_json),
           published_at = COALESCE(VALUES(published_at), published_at),
           fetched_at = NOW()`,
        {
          dedupKey: String(item.dedupKey).slice(0, 191),
          cveId: item.cveId ? String(item.cveId).slice(0, 64) : null,
          intelType: item.intelType || 'vulnerability',
          vendor: String(match.vendor || '未知厂商').slice(0, 128),
          vendorKey: String(match.vendorKey || 'unknown').slice(0, 128),
          category: match.category || 'software',
          title: String(item.title || item.cveId || '').slice(0, 500),
          summary: item.summary ? String(item.summary).slice(0, 2000) : null,
          cvssScore: item.cvssScore != null && Number.isFinite(Number(item.cvssScore)) ? Number(item.cvssScore) : null,
          severity: item.severity || 'info',
          isKev: item.isKev ? 1 : 0,
          affectedModelsJson: JSON.stringify(item.affectedModels || []),
          fixedVersions: item.fixedVersions ? String(item.fixedVersions).slice(0, 500) : null,
          vendorUrl: item.vendorUrl ? String(item.vendorUrl).slice(0, 1000) : null,
          source: String(item.source || 'nvd').slice(0, 64),
          sourceName: item.sourceName ? String(item.sourceName).slice(0, 128) : null,
          matchedCatalogModelsJson: JSON.stringify(match.matchedCatalogModels || []),
          affectedCustomersJson: JSON.stringify(match.affectedCustomers || []),
          relatedVendorCustomersJson: JSON.stringify(match.relatedVendorCustomers || []),
          affectedCustomerCount: (match.affectedCustomers || []).length,
          matchScope: match.matchScope || 'catalog',
          matchedKeywordsJson: JSON.stringify(match.matchedKeywords || []),
          publishedAt: toMysqlDatetime(item.publishedAt),
        },
      )
      if (res.affectedRows === 1) inserted += 1
      else if (res.affectedRows >= 2) updated += 1
    }

    // 清理过旧的非高危历史情报（非严重/非 KEV 保留 180 天，严重/KEV 保留 365 天）
    await query(
      `DELETE FROM tech_intel_items
       WHERE (severity NOT IN ('critical') AND is_kev = 0 AND fetched_at < DATE_SUB(NOW(), INTERVAL 180 DAY))
          OR (fetched_at < DATE_SUB(NOW(), INTERVAL 365 DAY))`,
    )

    const elapsedMs = Date.now() - startedAt
    const result = {
      rawFetched: allRaw.length,
      matched: matchedEntries.length,
      inserted,
      updated,
      subscriptionCount: inventory.subscriptions.length,
      autoDiscoveredCount: inventory.autoDiscoveredCount,
      elapsedMs,
    }
    console.log('[tech-intel] 刷新完成:', JSON.stringify(result))
    return result
  })().finally(() => {
    refreshInFlight = null
  })
  return refreshInFlight
}

// ========== 4. 查询接口 ==========

function formatIntelRow(row) {
  const affectedModels = parseJsonSafe(row.affectedModelsJson, [])
  const matchedCatalogModels = parseJsonSafe(row.matchedCatalogModelsJson, [])
  const affectedCustomers = parseJsonSafe(row.affectedCustomersJson, [])
  const relatedVendorCustomers = parseJsonSafe(row.relatedVendorCustomersJson, [])
  const matchedKeywords = parseJsonSafe(row.matchedKeywordsJson, [])
  const matchScope = row.matchScope || 'catalog'
  const isSoftwareCategory = row.category && row.category !== 'hardware'
  const impactLevel = matchScope === 'customer_model'
    ? 'confirmed_hardware'
    : matchScope === 'order_software'
      ? 'possible_software'
      : (matchScope === 'software_product' || isSoftwareCategory)
        ? 'software_baseline'
        : 'catalog_watch'
  const versionUnverified = impactLevel === 'possible_software' || impactLevel === 'software_baseline'
  return {
    id: Number(row.id),
    dedupKey: row.dedupKey,
    cveId: row.cveId || null,
    intelType: row.intelType,
    vendor: row.vendor,
    vendorKey: row.vendorKey,
    category: row.category,
    categoryLabel: CATEGORY_LABELS[row.category] || row.category,
    title: row.title,
    summary: row.summary || null,
    cvssScore: row.cvssScore != null ? Number(row.cvssScore) : null,
    severity: row.severity,
    severityLabel: SEVERITY_LABELS[row.severity] || row.severity,
    isKev: Boolean(row.isKev),
    affectedModels: Array.isArray(affectedModels) ? affectedModels : [],
    fixedVersions: row.fixedVersions || null,
    vendorUrl: row.vendorUrl || null,
    source: row.source,
    sourceName: row.sourceName || row.source,
    matchedCatalogModels: Array.isArray(matchedCatalogModels) ? matchedCatalogModels : [],
    affectedCustomers: Array.isArray(affectedCustomers) ? affectedCustomers : [],
    relatedVendorCustomers: Array.isArray(relatedVendorCustomers) ? relatedVendorCustomers : [],
    affectedCustomerCount: Number(row.affectedCustomerCount || affectedCustomers.length || 0),
    matchScope,
    impactLevel,
    versionUnverified,
    matchedKeywords: Array.isArray(matchedKeywords) ? matchedKeywords : [],
    publishedAt: row.publishedAt || null,
    fetchedAt: row.fetchedAt || null,
  }
}

const SEVERITY_ORDER_SQL = "CASE severity WHEN 'critical' THEN 4 WHEN 'high' THEN 3 WHEN 'medium' THEN 2 WHEN 'low' THEN 1 ELSE 0 END"

async function listTechIntel({
  limit,
  page = 1,
  pageSize,
  sortBy = '',
  sortDir = '',
  preset = '',
  severity = '',
  category = '',
  vendor = '',
  onlyAffected = false,
} = {}) {
  await ensureTables()
  const usePagination = pageSize != null && pageSize !== ''
  const safePageSize = usePagination
    ? Math.min(100, Math.max(1, Number(pageSize) || 30))
    : Math.min(120, Math.max(1, Number(limit) || 40))
  const safePage = Math.max(1, Math.floor(Number(page) || 1))
  const offset = usePagination ? (safePage - 1) * safePageSize : 0

  const normalizedPreset = ['latest', 'severity', 'mine'].includes(preset) ? preset : ''
  const clauses = []
  const params = {}

  if (severity && ['critical', 'high', 'medium', 'low', 'info'].includes(severity)) {
    clauses.push('severity = :severity')
    params.severity = severity
  } else if (severity === 'critical_high') {
    clauses.push("severity IN ('critical', 'high')")
  }
  if (category && ['hardware', 'virtualization', 'os', 'backup', 'software'].includes(category)) {
    clauses.push('category = :category')
    params.category = category
  } else if (category === 'software_all') {
    clauses.push("category IN ('virtualization', 'os', 'backup', 'software')")
  }
  if (vendor) {
    clauses.push('(vendor_key = :vendor OR vendor LIKE :vendorLike)')
    params.vendor = normalizeVendorKey(vendor)
    params.vendorLike = `%${vendor}%`
  }
  if (onlyAffected || normalizedPreset === 'mine') {
    clauses.push('affected_customer_count > 0')
  }

  // 安全排序白名单：默认按发布时间倒序（让新情报如 DSA-2026-553 首页直接可见）
  let safeSortBy = ['publishedAt', 'severity', 'cvss', 'affectedCustomers'].includes(sortBy) ? sortBy : ''
  let safeSortDir = String(sortDir || '').toLowerCase() === 'asc' ? 'ASC' : (String(sortDir || '').toLowerCase() === 'desc' ? 'DESC' : '')
  if (!safeSortBy) {
    if (normalizedPreset === 'severity') safeSortBy = 'severity'
    else if (normalizedPreset === 'mine') safeSortBy = 'affectedCustomers'
    else safeSortBy = 'publishedAt'
  }
  if (!safeSortDir) safeSortDir = 'DESC'

  let orderBySql = ''
  if (safeSortBy === 'severity') {
    orderBySql = `${SEVERITY_ORDER_SQL} ${safeSortDir}, is_kev ${safeSortDir}, COALESCE(cvss_score, 0) ${safeSortDir}, COALESCE(published_at, fetched_at) DESC, id DESC`
  } else if (safeSortBy === 'cvss') {
    orderBySql = `(cvss_score IS NOT NULL) DESC, COALESCE(cvss_score, 0) ${safeSortDir}, ${SEVERITY_ORDER_SQL} DESC, COALESCE(published_at, fetched_at) DESC, id DESC`
  } else if (safeSortBy === 'affectedCustomers') {
    orderBySql = `affected_customer_count ${safeSortDir}, ${SEVERITY_ORDER_SQL} DESC, COALESCE(published_at, fetched_at) DESC, id DESC`
  } else {
    orderBySql = `COALESCE(published_at, fetched_at) ${safeSortDir}, ${SEVERITY_ORDER_SQL} DESC, is_kev DESC, id DESC`
  }

  const whereSql = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
  const [countRow] = await query(
    `SELECT COUNT(*) AS filteredTotal FROM tech_intel_items ${whereSql}`,
    params,
  )
  const filteredTotal = Number(countRow?.filteredTotal || 0)

  const rows = await query(
    `SELECT id, dedup_key AS dedupKey, cve_id AS cveId, intel_type AS intelType,
            vendor, vendor_key AS vendorKey, category, title, summary,
            cvss_score AS cvssScore, severity, is_kev AS isKev,
            affected_models_json AS affectedModelsJson, fixed_versions AS fixedVersions,
            vendor_url AS vendorUrl, source, source_name AS sourceName,
            matched_catalog_models_json AS matchedCatalogModelsJson,
            affected_customers_json AS affectedCustomersJson,
            related_vendor_customers_json AS relatedVendorCustomersJson,
            affected_customer_count AS affectedCustomerCount,
            match_scope AS matchScope, matched_keywords_json AS matchedKeywordsJson,
            published_at AS publishedAt, fetched_at AS fetchedAt
     FROM tech_intel_items
     ${whereSql}
     ORDER BY ${orderBySql}
     LIMIT ${safePageSize} OFFSET ${offset}`,
    params,
  )

  const [statsRow] = await query(
    `SELECT COUNT(*) AS total,
            SUM(CASE WHEN severity = 'critical' THEN 1 ELSE 0 END) AS criticalCount,
            SUM(CASE WHEN severity = 'high' THEN 1 ELSE 0 END) AS highCount,
            SUM(CASE WHEN is_kev = 1 THEN 1 ELSE 0 END) AS kevCount,
            SUM(CASE WHEN match_scope = 'customer_model' AND affected_customer_count > 0 THEN 1 ELSE 0 END) AS affectedItemCount,
            SUM(CASE WHEN match_scope = 'order_software' AND affected_customer_count > 0 THEN 1 ELSE 0 END) AS possibleAffectedItemCount,
            SUM(CASE WHEN category IN ('virtualization', 'os', 'backup', 'software') THEN 1 ELSE 0 END) AS softwareProductItemCount,
            MAX(fetched_at) AS lastFetchedAt
     FROM tech_intel_items`,
  )
  const [subStats] = await query(
    `SELECT SUM(CASE WHEN enabled = 1 AND review_status != 'blocked' THEN 1 ELSE 0 END) AS total,
            SUM(CASE WHEN source = 'order' AND review_status != 'blocked' THEN 1 ELSE 0 END) AS autoDiscoveredCount,
            SUM(CASE WHEN review_status = 'pending' THEN 1 ELSE 0 END) AS pendingReviewCount
     FROM tech_intel_subscriptions`,
  )

  return {
    items: rows.map(formatIntelRow),
    total: filteredTotal,
    page: usePagination ? safePage : 1,
    pageSize: safePageSize,
    totalPages: Math.max(1, Math.ceil(filteredTotal / safePageSize)),
    sortBy: safeSortBy,
    sortDir: safeSortDir.toLowerCase(),
    summary: {
      total: Number(statsRow?.total || 0),
      criticalCount: Number(statsRow?.criticalCount || 0),
      highCount: Number(statsRow?.highCount || 0),
      kevCount: Number(statsRow?.kevCount || 0),
      affectedItemCount: Number(statsRow?.affectedItemCount || 0),
      possibleAffectedItemCount: Number(statsRow?.possibleAffectedItemCount || 0),
      softwareProductItemCount: Number(statsRow?.softwareProductItemCount || 0),
      subscriptionCount: Number(subStats?.total || 0),
      autoDiscoveredCount: Number(subStats?.autoDiscoveredCount || 0),
      pendingReviewCount: Number(subStats?.pendingReviewCount || 0),
      lastFetchedAt: statsRow?.lastFetchedAt || null,
    },
  }
}

async function getTechIntelDetail(id) {
  await ensureTables()
  const rows = await query(
    `SELECT id, dedup_key AS dedupKey, cve_id AS cveId, intel_type AS intelType,
            vendor, vendor_key AS vendorKey, category, title, summary,
            cvss_score AS cvssScore, severity, is_kev AS isKev,
            affected_models_json AS affectedModelsJson, fixed_versions AS fixedVersions,
            vendor_url AS vendorUrl, source, source_name AS sourceName,
            matched_catalog_models_json AS matchedCatalogModelsJson,
            affected_customers_json AS affectedCustomersJson,
            related_vendor_customers_json AS relatedVendorCustomersJson,
            affected_customer_count AS affectedCustomerCount,
            match_scope AS matchScope, matched_keywords_json AS matchedKeywordsJson,
            published_at AS publishedAt, fetched_at AS fetchedAt
     FROM tech_intel_items
     WHERE id = :id
     LIMIT 1`,
    { id: Number(id) },
  )
  return rows[0] ? formatIntelRow(rows[0]) : null
}

async function listSubscriptions() {
  await ensureTables()
  const rows = await query(
    `SELECT id, keyword, display_name AS displayName, category, source, review_status AS reviewStatus,
            aliases_json AS aliasesJson, match_count AS matchCount,
            sample_context AS sampleContext, enabled, last_seen_at AS lastSeenAt
     FROM tech_intel_subscriptions
     ORDER BY FIELD(review_status, 'pending', 'confirmed', 'blocked'),
              FIELD(source, 'manual', 'order', 'device', 'catalog', 'builtin'),
              match_count DESC, id ASC`,
  )
  return rows.map((row) => ({
    id: Number(row.id),
    keyword: row.keyword,
    displayName: row.displayName,
    category: row.category,
    categoryLabel: CATEGORY_LABELS[row.category] || row.category,
    source: row.source,
    reviewStatus: row.reviewStatus || 'confirmed',
    enabled: Boolean(row.enabled),
    aliases: parseJsonSafe(row.aliasesJson, []),
    matchCount: Number(row.matchCount || 0),
    sampleContext: row.sampleContext || '',
    lastSeenAt: row.lastSeenAt || null,
  }))
}

// 源健康监控（2026-12-17 佬拍板；2026-12-18 徐修订判红口径）：每源最近成功抓取与条数，连续失败显式告警；零条无报错不再告警（绿灯）
async function listSourceHealth() {
  await ensureTables()
  const rows = await query(
    `SELECT source_key, source_name, MAX(run_at) AS lastRunAt,
            SUM(CASE WHEN error_message IS NOT NULL THEN 1 ELSE 0 END) AS errorCount,
            SUM(fetched_count) AS totalFetched,
            COUNT(*) AS runCount
     FROM tech_intel_source_runs
     WHERE run_at >= DATE_SUB(NOW(), INTERVAL 7 DAY)
     GROUP BY source_key, source_name
     ORDER BY lastRunAt DESC`,
  )
  return rows.map((row) => ({
    sourceKey: row.source_key,
    sourceName: row.source_name,
    lastRunAt: row.lastRunAt,
    errorCount: Number(row.errorCount || 0),
    totalFetched: Number(row.totalFetched || 0),
    runCount: Number(row.runCount || 0),
    // 健康灯（2026-12-18 徐裁决：只有报错才红，零条无报错必须绿）：连续 3 次失败 → 红；有失败但有成功 → 黄；无失败 → 绿（含 7 天零条无报错）
    status: Number(row.errorCount || 0) >= 3 ? 'red'
      : Number(row.errorCount || 0) > 0 ? 'yellow'
      : 'green',
  }))
}

// 工单提交/修改后的轻量增量提取（只扫单张工单，异步不阻塞接口；新词入订阅表，待下次定时或手动同步即纳入抓取）
async function syncOrderKeywordsForOrder(orderId) {
  const id = Number(orderId)
  if (!id) return { discovered: 0 }
  await ensureTables()
  const rows = await query(
    `SELECT so.customer_id AS customerId,
            c.name AS customerName,
            so.issue_description AS issueDescription,
            d.name AS deviceName,
            d.model AS deviceModel,
            sr.work_content AS workContent,
            sr.result_description AS resultDescription,
            (SELECT GROUP_CONCAT(we.work_content SEPARATOR ' ')
             FROM service_report_work_entries we
             WHERE we.service_order_id = so.id) AS workEntriesText
     FROM service_orders so
     LEFT JOIN customers c ON c.id = so.customer_id
     LEFT JOIN devices d ON d.id = so.device_id
     LEFT JOIN service_reports sr ON sr.service_order_id = so.id
     WHERE so.id = :id AND so.status != 'cancelled'
     LIMIT 1`,
    { id },
  )
  if (!rows.length) return { discovered: 0 }
  const found = extractOrderKeywords(rows).filter((item) => !item.isBuiltin)
  let discovered = 0
  for (const item of found) {
    const res = await query(
      `INSERT INTO tech_intel_subscriptions
         (keyword, display_name, category, source, review_status, nvd_query, aliases_json, match_count, sample_context, enabled, last_seen_at)
       VALUES
         (:keyword, :displayName, :category, 'order', 'pending', :nvdQuery, :aliasesJson, 3, :sampleContext, :enabled, NOW())
       ON DUPLICATE KEY UPDATE
         match_count = match_count + 1,
         last_seen_at = NOW()`,
      {
        keyword: item.keyword.slice(0, 128),
        displayName: item.displayName.slice(0, 128),
        category: item.category,
        nvdQuery: (item.nvdQuery || item.displayName).slice(0, 160),
        aliasesJson: JSON.stringify(item.aliases || [item.keyword]),
        sampleContext: `工单实时发现（如：${item.sampleContext.slice(0, 38)}）`,
        enabled: item.isPatternCandidate ? 0 : 1,
      },
    )
    if (res.affectedRows === 1) discovered += 1
  }
  return { discovered }
}

// 人工治理订阅：确认启用 / 屏蔽误提取 / 恢复启用
async function updateSubscriptionReview(id, action) {
  await ensureTables()
  const subId = Number(id)
  const existing = await query(
    'SELECT id, keyword, display_name AS displayName, review_status AS reviewStatus, enabled FROM tech_intel_subscriptions WHERE id = :id LIMIT 1',
    { id: subId },
  )
  if (!existing.length) return null

  if (action === 'block') {
    await query(
      "UPDATE tech_intel_subscriptions SET review_status = 'blocked', enabled = 0, updated_at = NOW() WHERE id = :id",
      { id: subId },
    )
  } else if (action === 'confirm' || action === 'enable') {
    await query(
      "UPDATE tech_intel_subscriptions SET review_status = 'confirmed', enabled = 1, updated_at = NOW() WHERE id = :id",
      { id: subId },
    )
  } else {
    throw new Error('无效操作，仅支持 confirm / block / enable')
  }

  const all = await listSubscriptions()
  return all.find((s) => s.id === subId) || null
}

// 人工手动新增监控厂商/软件关键词
async function createManualSubscription({ displayName, category = 'software', aliases = [] }) {
  await ensureTables()
  const cleanName = String(displayName || '').trim()
  if (!cleanName || cleanName.length < 2) {
    throw new Error('请输入至少 2 个字符的厂商或软件名称')
  }
  const allowedCategories = new Set(['hardware', 'virtualization', 'os', 'backup', 'software'])
  const safeCat = allowedCategories.has(category) ? category : 'software'
  const keyword = normalizeVendorKey(cleanName).slice(0, 128)
  const aliasList = [...new Set([
    keyword,
    cleanName.toLowerCase(),
    ...(Array.isArray(aliases) ? aliases : String(aliases || '').split(/[,，、;；\s]+/))
      .map((s) => String(s || '').trim().toLowerCase())
      .filter((s) => s.length >= 2),
  ])].slice(0, 12)

  await query(
    `INSERT INTO tech_intel_subscriptions
       (keyword, display_name, category, source, review_status, nvd_query, aliases_json, match_count, sample_context, enabled, last_seen_at)
     VALUES
       (:keyword, :displayName, :category, 'manual', 'confirmed', :nvdQuery, :aliasesJson, 5, '管理员手动添加', 1, NOW())
     ON DUPLICATE KEY UPDATE
       display_name = VALUES(display_name),
       category = VALUES(category),
       source = 'manual',
       review_status = 'confirmed',
       nvd_query = VALUES(nvd_query),
       aliases_json = VALUES(aliases_json),
       sample_context = '管理员手动添加',
       enabled = 1,
       last_seen_at = NOW()`,
    {
      keyword,
      displayName: cleanName.slice(0, 128),
      category: safeCat,
      nvdQuery: cleanName.slice(0, 160),
      aliasesJson: JSON.stringify(aliasList),
    },
  )
  const all = await listSubscriptions()
  return all.find((s) => s.keyword === keyword) || null
}

module.exports = {
  ensureTables,
  loadInventoryAndSyncSubscriptions,
  syncOrderKeywordsForOrder,
  refreshTechIntel,
  listTechIntel,
  getTechIntelDetail,
  listSubscriptions,
  listSourceHealth,
  updateSubscriptionReview,
  createManualSubscription,
}
