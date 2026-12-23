// ERP 整合 M1：只读速查 + 按需绑定（spec v2，徐拍板 AGY 方案）
// 只读查询全部走 erp_raw_* 镜像层（零 Oracle 压力）；绑定不写回 ERP。
const { query, transaction } = require('../../config/db')
const { badRequest, notFound } = require('../../utils/http-error')
const { customerNameKey } = require('../../utils/chinese')
const { ensureErpIntegrationSchema } = require('./schema')
const { nextCustomerCode } = require('../customers/controller')
const { buildEmployeeMatch, autoBindUniqueEmployees, loadEmployeeMirror, EMPNO_PATTERN } = require('./employee-match')
const { deriveBaseName, suggestBuckets, deriveShortName, validateCustomerFields } = require('./lib/customer-create')
const outbox = require('./outbox')

const RAW_TABLES = new Set(['erp_raw_inventory', 'erp_raw_purchase', 'erp_raw_shipment'])

function syncEnabled() {
  return String(process.env.ERP_SYNC_ENABLED || 'false').toLowerCase() === 'true'
}

function intervalMinutes() {
  return Number(process.env.ERP_SYNC_INTERVAL_MINUTES || 15)
}

/** 健康灯：disabled / 最近运行报错 red / 超过 2 个周期未更新 yellow / 其余 green；显式数据截至时间 */
async function health(_req, res) {
  await ensureErpIntegrationSchema()
  const enabled = syncEnabled()
  const runs = await query(
    `SELECT r.table_name AS tableName, r.run_at AS lastRunAt, r.fetched, r.changed, r.errors,
            r.error_message AS errorMessage, r.duration_ms AS durationMs
     FROM erp_sync_runs r
     JOIN (SELECT table_name, MAX(run_at) AS maxRunAt FROM erp_sync_runs GROUP BY table_name) latest
       ON r.table_name = latest.table_name AND r.run_at = latest.maxRunAt`,
  )
  const tables = []
  for (const table of ['erp_raw_customers', 'erp_raw_inventory', 'erp_raw_purchase', 'erp_raw_shipment', 'erp_raw_employees']) {
    const run = runs.find((r) => r.tableName === table) || null
    const [{ rowCount }] = await query(`SELECT COUNT(*) AS rowCount FROM ${table}`)
    const [{ lastSyncedAt }] = await query(`SELECT MAX(last_synced_at) AS lastSyncedAt FROM ${table}`)
    let status = 'green'
    if (!enabled) status = 'disabled'
    else if (!run) status = 'yellow'
    else if (Number(run.errors) > 0) status = 'red'
    else if (Date.now() - new Date(run.lastRunAt).getTime() > intervalMinutes() * 2 * 60_000) status = 'yellow'
    tables.push({ table, status, rows: Number(rowCount), lastSyncedAt, lastRun: run })
  }
  res.json({ enabled, intervalMinutes: intervalMinutes(), tables })
}

/** 镜像客户检索（全量 ~876 家；只读；分页每页 50） */
async function searchCustomers(req, res) {
  await ensureErpIntegrationSchema()
  const keyword = String(req.query.keyword || '').trim()
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = 50
  const like = `%${keyword}%`
  const where = keyword ? 'WHERE cus_name LIKE :like OR cus_no LIKE :like' : ''
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM erp_raw_customers ${where}`, { like })
  const rows = await query(
    `SELECT cus_no AS cusNo, cus_name AS cusName, raw_json AS rawJson, last_synced_at AS lastSyncedAt
     FROM erp_raw_customers ${where} ORDER BY cus_no LIMIT :limit OFFSET :offset`,
    { like, limit: pageSize, offset: (page - 1) * pageSize },
  )
  res.json({
    items: rows.map((r) => ({ ...r, raw: safeParse(r.rawJson), rawJson: undefined })),
    dataAsOf: rows[0]?.lastSyncedAt || null,
    total: Number(total), page, pageSize,
  })
}

/** 库存/采购/出货通用只读检索（raw_json 模糊 + 分页每页 50）；库存支持 onlyInStock=1（有货优先） */
async function searchRaw(req, res, table) {
  await ensureErpIntegrationSchema()
  if (!RAW_TABLES.has(table)) throw badRequest('不支持的镜像表')
  const keyword = String(req.query.keyword || '').trim()
  const page = Math.max(1, Number(req.query.page) || 1)
  const pageSize = 50
  const like = `%${keyword}%`
  const conditions = []
  const params = { like }
  if (keyword) conditions.push('raw_json LIKE :like')
  // 库存：仅看有货（徐 2026-12-21 业务化：21k 行大多零库存，有货才有意义）
  const onlyInStock = table === 'erp_raw_inventory' && String(req.query.onlyInStock || '') === '1'
  if (onlyInStock) conditions.push("CAST(JSON_EXTRACT(raw_json,'$.INV_QTY') AS DECIMAL(18,2)) > 0")
  const where = conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''
  const order = onlyInStock
    ? "ORDER BY CAST(JSON_EXTRACT(raw_json,'$.INV_QTY') AS DECIMAL(18,2)) DESC"
    : 'ORDER BY id DESC'
  const [{ total }] = await query(`SELECT COUNT(*) AS total FROM ${table} ${where}`, params)
  const rows = await query(
    `SELECT id, business_key AS businessKey, raw_json AS rawJson, last_synced_at AS lastSyncedAt
     FROM ${table} ${where} ${order} LIMIT :limit OFFSET :offset`,
    { ...params, limit: pageSize, offset: (page - 1) * pageSize },
  )
  res.json({
    items: rows.map((r) => ({ ...r, raw: safeParse(r.rawJson), rawJson: undefined })),
    dataAsOf: rows[0]?.lastSyncedAt || null,
    total: Number(total), page, pageSize,
  })
}

/** 按需引入：镜像客户 → OMS customers（主列表只进真实业务客户；撞 name_key 返回 409 提示改绑定） */
async function importCustomer(req, res) {
  await ensureErpIntegrationSchema()
  const cusNo = String(req.body?.cusNo || '').trim()
  if (!cusNo) throw badRequest('cusNo 不能为空')
  const rows = await query('SELECT cus_name AS cusName, raw_json AS rawJson FROM erp_raw_customers WHERE cus_no = :cusNo LIMIT 1', { cusNo })
  if (!rows[0]) throw notFound('ERP 镜像中不存在该客户')
  const name = String(rows[0].cusName || '').trim()
  if (!name) throw badRequest('ERP 客户名为空，无法引入')
  const nameKey = customerNameKey(name)

  const result = await transaction(async (connection) => {
    const [dup] = await connection.execute('SELECT id FROM customers WHERE name_key = ? LIMIT 1', [nameKey])
    if (dup[0]) {
      return { conflict: true, existingId: dup[0].id }
    }
    const code = await nextCustomerCode(connection)
    const [insert] = await connection.execute(
      `INSERT INTO customers (name, name_key, code, erp_customer_no, erp_synced_at)
       VALUES (?, ?, ?, ?, NOW())`,
      [name, nameKey, code, cusNo],
    )
    return { conflict: false, id: insert.insertId, code }
  })
  if (result.conflict) {
    return res.status(409).json({ error: { message: 'OMS 已存在同名客户，请改用绑定而非引入', existingCustomerId: result.existingId } })
  }
  res.json({ ok: true, id: result.id, code: result.code })
}

/** 对齐清单 */
async function listAlign(req, res) {
  await ensureErpIntegrationSchema()
  const status = String(req.query.status || 'pending')
  const rows = await query(
    `SELECT a.id, a.erp_customer_no AS erpCustomerNo, a.erp_name AS erpName, a.oms_customer_id AS omsCustomerId,
            a.match_type AS matchType, a.score, a.status, a.created_at AS createdAt,
            c.name AS omsName, c.address AS omsAddress, c.contact_phone AS omsPhone,
            r.raw_json AS erpRawJson
     FROM erp_customer_align a LEFT JOIN customers c ON c.id = a.oms_customer_id
     LEFT JOIN erp_raw_customers r ON r.cus_no = a.erp_customer_no
     WHERE a.status = :status ORDER BY a.id LIMIT 200`,
    { status },
  )
  // ERP 侧补地址（徐 2026-12-21：没地址无法判断是否同一家）
  res.json({
    items: rows.map((r) => ({
      ...r,
      erpAddress: safeParse(r.erpRawJson)?.CUS_ADD1 || null,
      erpRaw: safeParse(r.erpRawJson),
      erpRawJson: undefined,
    })),
  })
}

/** 首次对齐分析：仅针对 OMS 现有未绑定客户；L1 精确自动绑定，L2 模糊进人工清单，重名挂起不中断 */
async function runAlign(_req, res) {
  await ensureErpIntegrationSchema()
  const omsCustomers = await query('SELECT id, name, name_key AS nameKey FROM customers WHERE erp_customer_no IS NULL')
  let autoBound = 0, fuzzy = 0, noMatch = 0, suspended = 0
  for (const customer of omsCustomers) {
    const exact = await query(
      'SELECT cus_no AS cusNo, cus_name AS cusName FROM erp_raw_customers WHERE cus_name = :name',
      { name: customer.name },
    )
    if (exact.length === 1) {
      await query('UPDATE customers SET erp_customer_no = :cusNo, erp_synced_at = NOW() WHERE id = :id AND erp_customer_no IS NULL',
        { cusNo: exact[0].cusNo, id: customer.id })
      autoBound++
      continue
    }
    if (exact.length > 1) {
      // 一对多：挂起人工（不写自动绑定）
      for (const candidate of exact) {
        await query(
          `INSERT IGNORE INTO erp_customer_align (erp_customer_no, erp_name, oms_customer_id, match_type, score)
           VALUES (:cusNo, :cusName, :id, 'exact', 100)`,
          { cusNo: candidate.cusNo, cusName: candidate.cusName, id: customer.id },
        )
      }
      suspended++
      continue
    }
    // L2：归一化 name_key 模糊（镜像 cus_name 归一化后包含关系）
    const key = customer.nameKey || customerNameKey(customer.name)
    const all = await query('SELECT cus_no AS cusNo, cus_name AS cusName FROM erp_raw_customers')
    const fuzzyHits = all.filter((r) => {
      const erpKey = customerNameKey(r.cusName || '')
      return erpKey && key && (erpKey.includes(key) || key.includes(erpKey))
    })
    if (fuzzyHits.length > 0) {
      for (const hit of fuzzyHits.slice(0, 5)) {
        await query(
          `INSERT IGNORE INTO erp_customer_align (erp_customer_no, erp_name, oms_customer_id, match_type, score)
           VALUES (:cusNo, :cusName, :id, 'fuzzy', 80)`,
          { cusNo: hit.cusNo, cusName: hit.cusName, id: customer.id },
        )
      }
      fuzzy++
    } else {
      noMatch++
    }
  }
  res.json({ ok: true, total: omsCustomers.length, autoBound, fuzzy, noMatch, suspended })
}

/** 人工确认/拒绝绑定 */
async function reviewAlign(req, res) {
  await ensureErpIntegrationSchema()
  const id = Number(req.params.id)
  const action = String(req.body?.action || '')
  if (!['confirm', 'reject'].includes(action)) throw badRequest('action 仅支持 confirm / reject')
  const rows = await query('SELECT * FROM erp_customer_align WHERE id = :id LIMIT 1', { id })
  const item = rows[0]
  if (!item) throw notFound('对齐清单项不存在')
  if (item.status !== 'pending') throw badRequest('该项已处理')
  if (action === 'reject') {
    await query(`UPDATE erp_customer_align SET status = 'rejected', confirmed_by = :uid, confirmed_at = NOW() WHERE id = :id`,
      { uid: req.user.id, id })
    return res.json({ ok: true })
  }
  // confirm：绑定 OMS 客户 ↔ ERP 编号（重名/重复绑定由唯一键兜底）
  const omsId = Number(req.body?.omsCustomerId || item.oms_customer_id)
  if (!omsId) throw badRequest('缺少 OMS 客户')
  await query('UPDATE customers SET erp_customer_no = :cusNo, erp_synced_at = NOW() WHERE id = :id',
    { cusNo: item.erp_customer_no, id: omsId })
  await query(`UPDATE erp_customer_align SET status = 'confirmed', oms_customer_id = :omsId, confirmed_by = :uid, confirmed_at = NOW() WHERE id = :id`,
    { omsId, uid: req.user.id, id })
  res.json({ ok: true })
}

function safeParse(text) {
  try { return JSON.parse(text) } catch { return null }
}

// ============ 工号自动匹配（徐 2026-12-21 裁决：不用手动绑定，唯一匹配自动绑，个人设置只读显示） ============
// 匹配/自动绑定核心已抽到 employee-match.js（users 模块复用，避免交叉依赖）。

/** 匹配清单：先自动绑定唯一匹配，再返回视图（已绑/多候选/无候选） */
async function listEmployeeMatch(_req, res) {
  await ensureErpIntegrationSchema()
  await autoBindUniqueEmployees()
  res.json(await buildEmployeeMatch())
}

/** 手动绑定/解绑单个用户（兜底；工号必须存在于 COM_SEC 镜像） */
async function bindEmployee(req, res) {
  await ensureErpIntegrationSchema()
  const userId = Number(req.body?.userId)
  if (!userId) throw badRequest('userId 不合法')
  const empno = String(req.body?.empno || '').trim().toUpperCase()
  const users = await query('SELECT id FROM users WHERE id = :id LIMIT 1', { id: userId })
  if (!users[0]) throw notFound('用户不存在')
  if (empno) {
    if (!EMPNO_PATTERN.test(empno)) throw badRequest('ERP 工号须为 1~6 位字母数字（如 D00281）')
    const emps = await loadEmployeeMirror()
    if (!emps.some((e) => e.empno === empno)) throw badRequest('工号不存在于 ERP 员工镜像（COM_SEC），请核对')
  }
  await query('UPDATE users SET erp_empno = :empno WHERE id = :id', { empno: empno || null, id: userId })
  res.json({ ok: true })
}

/** 客户详情「ERP 档案对照」：按 OMS 客户 id 查绑定 + 镜像档案（自包含 ensure，不侵入 customers 模块） */
async function customerBinding(req, res) {
  await ensureErpIntegrationSchema()
  const omsId = Number(req.params.omsCustomerId)
  if (!omsId) throw badRequest('omsCustomerId 不合法')
  const rows = await query('SELECT erp_customer_no AS erpCustomerNo, erp_synced_at AS erpSyncedAt FROM customers WHERE id = :id LIMIT 1', { id: omsId })
  if (!rows[0]) throw notFound('客户不存在')
  const binding = rows[0]
  if (!binding.erpCustomerNo) return res.json({ bound: false })
  const raw = await query(
    'SELECT cus_no AS cusNo, cus_name AS cusName, raw_json AS rawJson, last_synced_at AS lastSyncedAt FROM erp_raw_customers WHERE cus_no = :cusNo LIMIT 1',
    { cusNo: binding.erpCustomerNo },
  )
  res.json({
    bound: true,
    erpCustomerNo: binding.erpCustomerNo,
    erpSyncedAt: binding.erpSyncedAt,
    profile: raw[0] ? { cusNo: raw[0].cusNo, cusName: raw[0].cusName, raw: safeParse(raw[0].rawJson), lastSyncedAt: raw[0].lastSyncedAt } : null,
  })
}

// ===== 新客户一键同步 ERP（自动挑桶取号撞号重试；徐 2026-12-23） =====

function writerBaseUrl() {
  return process.env.ERP_WRITER_URL || 'http://erp-writer:8080'
}

async function writerPost(path, body) {
  const resp = await fetch(`${writerBaseUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const result = await resp.json().catch(() => ({}))
  if (!resp.ok) {
    const err = new Error(result.error || `writer HTTP ${resp.status}`)
    err.writerError = true
    throw err
  }
  return result
}

function mirrorBaseUrl() {
  return String(process.env.ERP_MIRROR_URL || '').trim()
}

/** 镜像客户前缀查询：设了 ERP_MIRROR_URL 走独立镜像服务（解耦准备，徐 2026-12-23），否则直连镜像表回退 */
async function mirrorQueryCustomersRaw(prefix) {
  const base = mirrorBaseUrl()
  if (base) {
    try {
      const resp = await fetch(`${base}/mirror/customers?keyword=${encodeURIComponent(prefix)}&limit=50`, {
        signal: AbortSignal.timeout(8000),
      })
      if (resp.ok) {
        const data = await resp.json().catch(() => ({}))
        return (Array.isArray(data.items) ? data.items : []).map((item) => ({ rawJson: item.rawJson }))
      }
      console.warn(`[erp] mirror-service ${base} HTTP ${resp.status}，回退直连镜像表`)
    } catch (err) {
      console.warn(`[erp] mirror-service ${base} 不可达（${err?.message}），回退直连镜像表`)
    }
  }
  return query('SELECT raw_json AS rawJson FROM erp_raw_customers WHERE cus_name LIKE :prefix LIMIT 50', {
    prefix: `${prefix}%`,
  })
}

/** 挑桶：先按核心名前两字在镜像里找同集团既有桶（如京隆独墅湖厂→RJL），找不到再按拼音声母生桶 */
async function pickBucketCandidates(omsCustomerName) {
  const base = deriveBaseName(omsCustomerName)
  const candidates = []
  const prefix = base.slice(0, 2).replace(/[%_\\]/g, '')
  if (prefix.length >= 2) {
    const rows = await mirrorQueryCustomersRaw(prefix)
    const freq = new Map()
    for (const row of rows) {
      let raw = null
      try {
        raw = JSON.parse(row.rawJson)
      } catch {
        continue
      }
      const match = String(raw?.CUS_NBR || '').match(/^([A-Z]{3,4})\d{1,2}$/)
      if (match) freq.set(match[1], (freq.get(match[1]) || 0) + 1)
    }
    const sorted = [...freq.entries()].sort((a, b) => b[1] - a[1])
    if (sorted[0]) candidates.push(sorted[0][0])
  }
  for (const bucket of suggestBuckets(omsCustomerName)) {
    if (!candidates.includes(bucket)) candidates.push(bucket)
  }
  return candidates
}

/**
 * POST /customers/:omsCustomerId/create-in-erp
 * OMS 新客户一键同步 ERP：自动挑桶（同集团既有桶优先→拼音声母生桶）→ writer 桶内取号撞号重试
 * → 成功后自动绑定 erp_customer_no + 补写镜像（完工回写预检立即可见）。
 */
async function createCustomerInErp(req, res) {
  const omsId = Number(req.params.omsCustomerId || 0)
  if (!omsId) throw badRequest('缺少客户 id')
  const rows = await query(
    `SELECT id, name, address, contact_name AS contactName, contact_phone AS contactPhone,
            sales_delivery_address AS deliveryAddress, remark, erp_customer_no AS erpCustomerNo
     FROM customers WHERE id = :id LIMIT 1`,
    { id: omsId },
  )
  const customer = rows[0]
  if (!customer) throw notFound('客户不存在')
  if (customer.erpCustomerNo) throw badRequest(`客户已绑定 ERP 编号 ${customer.erpCustomerNo}，无需同步`)

  // 长度拦验（GBK 字节，不静默截断防烂档案——调研 docs/erp-customer-sync.md §7）
  const errors = validateCustomerFields(customer)
  if (errors.length) throw badRequest(errors.join('；'))

  const operatorEmpno = req.user?.erp_empno || null
  const body = {
    CUS_SN: deriveShortName(customer.name),
    CUS_FN: customer.name,
    CUS_ADD1: customer.address || null,
    CUS_ADD2: customer.deliveryAddress || null,
    CUS_CONN: customer.contactName || null,
    CUS_TEL1: customer.contactPhone || null,
    MEMO: customer.remark || null,
    KEYIN_EMPNO: operatorEmpno,
  }
  const candidates = await pickBucketCandidates(customer.name)
  if (!candidates.length) throw badRequest('无法从客户名推导编号桶，请检查客户名称')

  let cusNbr = null
  let usedBucket = null
  let lastError = null
  for (const bucket of candidates) {
    try {
      const result = await writerPost('/writeback/customer', { ...body, bucket })
      cusNbr = result.cusNbr
      usedBucket = bucket
      break
    } catch (error) {
      lastError = error
      if (String(error.message || '').includes('已满')) continue // 桶满：换下一个候选桶
      throw error
    }
  }
  if (!cusNbr) throw badRequest(`ERP 取号失败：${lastError?.message || '无可用桶'}`)

  // 自动绑定 + 补写镜像（完工回写预检读镜像，等采集器 15 分钟太慢）
  const now = new Date()
  await query('UPDATE customers SET erp_customer_no = :cusNbr, erp_synced_at = :syncedAt WHERE id = :id', {
    cusNbr,
    syncedAt: now,
    id: omsId,
  })
  const rawJson = JSON.stringify({
    CUS_NBR: cusNbr,
    CUS_SN: body.CUS_SN,
    CUS_FN: body.CUS_FN,
    CUS_ADD1: body.CUS_ADD1,
    CUS_TEL1: body.CUS_TEL1,
  })
  const rowHash = require('crypto').createHash('sha256').update(rawJson).digest('hex')
  await query(
    `INSERT INTO erp_raw_customers (cus_no, cus_name, raw_json, row_hash, last_synced_at)
     VALUES (:cusNo, :cusName, :rawJson, :rowHash, :syncedAt)
     ON DUPLICATE KEY UPDATE cus_name = VALUES(cus_name), raw_json = VALUES(raw_json),
       row_hash = VALUES(row_hash), last_synced_at = VALUES(last_synced_at)`,
    { cusNo: cusNbr, cusName: body.CUS_FN, rawJson, rowHash, syncedAt: now },
  )
  res.json({ ok: true, cusNbr, bucket: usedBucket, triedBuckets: candidates })
}

// ===== ERP 待同步队列管理面（徐 2026-12-23）：状态可见 + 人工重放 =====

async function listOutboxApi(req, res) {
  const status = ['pending', 'running', 'success', 'failed'].includes(req.query.status) ? req.query.status : null
  const limit = Math.min(Number(req.query.limit) || 50, 200)
  res.json(await outbox.listOutbox({ status, limit }))
}

async function replayOutboxApi(req, res) {
  const result = await outbox.replayOutboxTask(Number(req.params.id || 0))
  if (!result.replayed) throw badRequest('任务不存在或不在 failed 状态（success 不允许重放防重复写 ERP）')
  res.json({ ok: true })
}

async function replayAllFailedOutboxApi(req, res) {
  res.json({ ok: true, replayed: await outbox.replayAllFailed() })
}

/** 镜像服务健康探测（解耦准备可观测面）：direct=未配置 ERP_MIRROR_URL 走旧直连路径，http=经独立镜像服务 */
async function mirrorHealthApi(req, res) {
  const base = mirrorBaseUrl()
  if (!base) {
    return res.json({ mode: 'direct', reachable: true, note: '未配置 ERP_MIRROR_URL，镜像查询直连 MySQL（旧路径）' })
  }
  try {
    const resp = await fetch(`${base}/health`, { signal: AbortSignal.timeout(5000) })
    const detail = await resp.json().catch(() => ({}))
    res.json({ mode: 'http', url: base, reachable: resp.ok, detail })
  } catch (err) {
    res.json({ mode: 'http', url: base, reachable: false, error: String(err?.message || err) })
  }
}

module.exports = {
  health,
  searchCustomers,
  searchInventory: (req, res) => searchRaw(req, res, 'erp_raw_inventory'),
  searchPurchase: (req, res) => searchRaw(req, res, 'erp_raw_purchase'),
  searchShipment: (req, res) => searchRaw(req, res, 'erp_raw_shipment'),
  importCustomer,
  listAlign,
  runAlign,
  reviewAlign,
  customerBinding,
  createCustomerInErp,
  listOutboxApi,
  replayOutboxApi,
  replayAllFailedOutboxApi,
  mirrorHealthApi,
  listEmployeeMatch,
  bindEmployee,
}
