// ERP 整合 M1：只读速查 + 按需绑定（spec v2，徐拍板 AGY 方案）
// 只读查询全部走 erp_raw_* 镜像层（零 Oracle 压力）；绑定不写回 ERP。
const { query, transaction } = require('../../config/db')
const { badRequest, notFound } = require('../../utils/http-error')
const { customerNameKey } = require('../../utils/chinese')
const { ensureErpIntegrationSchema } = require('./schema')
const { nextCustomerCode } = require('../customers/controller')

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

// ============ 工号自动匹配（徐 2026-12-21：COM_SEC 镜像同步 → OMS 用户按姓名匹配工号，匹配不上手填兜底） ============

/** 姓名归一：ERP ENAME 常夹全/半角空格（如 "蒋  诚"），比对时全部剔除 */
function normEmpName(v) {
  return String(v || '').replace(/[\s　]+/g, '')
}

/** 员工镜像读取：raw_json 解析（采集器已剔除 PASSWD） */
async function loadEmployeeMirror() {
  const rows = await query(
    'SELECT raw_json AS rawJson, last_synced_at AS lastSyncedAt FROM erp_raw_employees',
  )
  const emps = []
  for (const r of rows) {
    const raw = safeParse(r.rawJson)
    if (!raw || !raw.EMPNO) continue
    emps.push({
      empno: String(raw.EMPNO).trim(),
      name: String(raw.ENAME || '').trim(),
      deptNo: raw.EDEP_NO || null,
      deptName: raw.DEP_NAME || null,
      email: raw.EMAIL || null,
      lastSyncedAt: r.lastSyncedAt,
    })
  }
  return emps
}

/** 按归一化姓名分组的候选表 */
function groupEmpsByName(emps) {
  const byName = new Map()
  for (const e of emps) {
    const key = normEmpName(e.name)
    if (!key) continue
    const list = byName.get(key) || []
    list.push(e)
    byName.set(key, list)
  }
  return byName
}

const EMPNO_PATTERN = /^[A-Z0-9]{1,6}$/

/** OMS 在职用户 × 工号匹配视图（与 apply 共用同一套计算） */
async function buildEmployeeMatch() {
  const emps = await loadEmployeeMirror()
  const byName = groupEmpsByName(emps)
  const users = await query(
    `SELECT id, username, real_name AS realName, role, erp_empno AS erpEmpno
     FROM users WHERE status = 'active' ORDER BY id`,
  )
  const items = users.map((u) => {
    const bound = u.erpEmpno || null
    const boundEmp = bound ? emps.find((e) => e.empno === bound) || null : null
    const candidates = bound ? [] : byName.get(normEmpName(u.realName)) || []
    let matchStatus
    if (bound) matchStatus = boundEmp ? 'bound' : 'bound_unknown'
    else if (candidates.length === 1) matchStatus = 'unique'
    else if (candidates.length > 1) matchStatus = 'multiple'
    else matchStatus = 'none'
    return {
      id: u.id, username: u.username, realName: u.realName, role: u.role,
      erpEmpno: bound, boundEmp, matchStatus,
      candidates: bound ? [] : candidates,
    }
  })
  const summary = { total: items.length, bound: 0, unique: 0, multiple: 0, none: 0, boundUnknown: 0 }
  for (const it of items) {
    if (it.matchStatus === 'bound') summary.bound++
    else if (it.matchStatus === 'bound_unknown') summary.boundUnknown++
    else summary[it.matchStatus]++
  }
  return { items, summary, dataAsOf: emps[0]?.lastSyncedAt || null, employeeRows: emps.length }
}

/** 匹配清单（只读）：已绑/唯一匹配/多候选/无候选 */
async function listEmployeeMatch(_req, res) {
  await ensureErpIntegrationSchema()
  res.json(await buildEmployeeMatch())
}

/** 一键自动绑定：仅填 erp_empno 为空且姓名唯一匹配的用户（多候选/无候选不动，手填兜底） */
async function applyEmployeeMatch(_req, res) {
  await ensureErpIntegrationSchema()
  const { items } = await buildEmployeeMatch()
  let applied = 0
  for (const it of items) {
    if (it.matchStatus !== 'unique') continue
    const empno = it.candidates[0].empno
    if (!EMPNO_PATTERN.test(empno)) continue
    const result = await query(
      'UPDATE users SET erp_empno = :empno WHERE id = :id AND erp_empno IS NULL',
      { empno, id: it.id },
    )
    if (Number(result.affectedRows || 0) > 0) applied++
  }
  const after = await buildEmployeeMatch()
  res.json({ ok: true, applied, summary: after.summary })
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
  listEmployeeMatch,
  applyEmployeeMatch,
  bindEmployee,
}
