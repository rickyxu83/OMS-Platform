// CAL 完工回写核心（徐 2026-12-21）：OMS 工单流转 submitted（完工提交）→ ERP CSV_CAL_MAS 叫修咨询单
// - 幂等：已有 erp_cal_nbr 直接复用不重写；失败中止流转、重提自然重试（编号不复用不产生废号）
// - 仅 INSERT 新单：CSV_CLOSE='1'（处理中）+ COMPLETE_DATE 完工时间 + COMPLETE 完工人；
//   结案（CLOSE='2'）/作废/收款为 ERP 后续流程，不回写
// - 编号由 writer sidecar 走 SEQUENCE_NBR(PROGRAM_FLAG='83') 计数表行级锁取号+同事务插入（触发器回写计数器）
// - 只连 ERP 测试库（经 erp-writer sidecar），严禁生产
const { query } = require('../../config/db')
const { badRequest, notFound } = require('../../utils/http-error')

let ready = false

async function ensureCalWritebackSchema() {
  if (ready) return
  const cols = await query(
    `SELECT column_name AS columnName FROM information_schema.columns
     WHERE table_schema = DATABASE() AND table_name = 'service_orders' AND column_name IN ('erp_cal_nbr','erp_cal_synced_at')`,
  )
  const existing = new Set(cols.map((c) => c.columnName))
  if (!existing.has('erp_cal_nbr')) {
    await query('ALTER TABLE service_orders ADD COLUMN erp_cal_nbr INT NULL')
    await query('ALTER TABLE service_orders ADD KEY idx_service_orders_erp_cal (erp_cal_nbr)')
  }
  if (!existing.has('erp_cal_synced_at')) {
    await query('ALTER TABLE service_orders ADD COLUMN erp_cal_synced_at DATETIME NULL')
  }
  await query(`CREATE TABLE IF NOT EXISTS erp_cal_writeback_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    order_id BIGINT UNSIGNED NOT NULL,
    action ENUM('complete') NOT NULL,
    cal_nbr INT NULL,
    status ENUM('success','failed') NOT NULL,
    request_json LONGTEXT NULL,
    error_message TEXT NULL,
    operator_id BIGINT UNSIGNED NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_cal_wb_order (order_id, action, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  ready = true
}

async function logWriteback(orderId, calNbr, status, payload, errorMessage, operatorId) {
  await query(
    `INSERT INTO erp_cal_writeback_log (order_id, action, cal_nbr, status, request_json, error_message, operator_id)
     VALUES (:orderId, 'complete', :calNbr, :status, :payload, :errorMessage, :operatorId)`,
    {
      orderId, calNbr, status,
      payload: payload ? JSON.stringify(payload) : null,
      errorMessage: errorMessage ? String(errorMessage).slice(0, 1000) : null,
      operatorId: operatorId || null,
    },
  )
}

function writerUrl() {
  return process.env.ERP_WRITER_URL || 'http://erp-writer:8080'
}

async function callWriter(path, body) {
  const resp = await fetch(`${writerUrl()}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  })
  const result = await resp.json().catch(() => ({}))
  if (!resp.ok) throw new Error(result.error || `writer HTTP ${resp.status}`)
  return result
}

function pad2(n) {
  return String(n).padStart(2, '0')
}

/** ERP DATE 字面量口径：YYYY-MM-DD HH:mm:ss（本地时间，writer 按 TO_DATE 解析） */
function fmtErpDate(d) {
  const dt = d ? new Date(d) : new Date()
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}:${pad2(dt.getSeconds())}`
}

/**
 * OMS 工单完工（submitted）→ ERP CSV_CAL_MAS 新单（幂等：已有 erp_cal_nbr 直接复用）。
 * 返回 { calNbr, reused }；失败抛错并记日志（transition 钩子据此中止流转）。
 */
async function writebackCalComplete(orderId, operator, extra = {}) {
  await ensureCalWritebackSchema()
  const rows = await query(
    `SELECT so.id, so.order_no, so.status, so.customer_id, c.name AS customer_name,
            so.contact_name, so.contact_phone,
            so.issue_description, so.internal_note, so.target_engineer_id, so.assigned_engineer_id,
            so.service_mode, so.erp_cal_nbr AS erpCalNbr, so.submitted_at AS submittedAt
     FROM service_orders so JOIN customers c ON c.id = so.customer_id
     WHERE so.id = :id LIMIT 1`,
    { id: orderId },
  )
  const order = rows[0]
  if (!order) throw notFound('服务单不存在')
  const existing = order.erpCalNbr
  if (existing) return { calNbr: Number(existing), reused: true }

  // 行程时间（出发/到达/完成/返回）：self-report 链路显式传 extra 优先，缺省取最新 service_reports 行
  const reportRows = await query(
    `SELECT departure_at AS departureAt, actual_start_at AS actualStartAt,
            actual_end_at AS actualEndAt, return_at AS returnAt
     FROM service_reports WHERE service_order_id = :id ORDER BY id DESC LIMIT 1`,
    { id: orderId },
  )
  const report = reportRows[0] || {}
  const departureAt = extra.departureAt ?? report.departureAt
  const actualStartAt = extra.actualStartAt ?? report.actualStartAt
  const actualEndAt = extra.actualEndAt ?? report.actualEndAt
  const returnAt = extra.returnAt ?? report.returnAt

  // 客户必须已绑定 ERP 编号（M1 对齐底座）
  const custRows = await query('SELECT erp_customer_no AS erpNo FROM customers WHERE id = :id LIMIT 1', { id: order.customer_id })
  const erpNo = custRows[0]?.erpNo
  if (!erpNo) throw badRequest('客户未绑定 ERP 编号：请先在「ERP 速查 → 客户对齐管理」绑定后再完工提交')

  // 镜像客户档案（简称/全称/地址/电话）
  const rawRows = await query('SELECT raw_json AS rawJson FROM erp_raw_customers WHERE cus_no = :cusNo LIMIT 1', { cusNo: erpNo })
  let erpCust = null
  if (rawRows[0]) {
    try { erpCust = JSON.parse(rawRows[0].rawJson) } catch { erpCust = null }
  }
  const cusSn = String(erpCust?.CUS_SN || '').trim() || String(order.customer_name || '').trim()
  const cusFn = String(erpCust?.CUS_FN || '').trim() || String(order.customer_name || '').trim()
  if (!cusSn || !cusFn) throw badRequest('ERP 客户档案缺简称/全称，无法回写')

  // 处理工程师：target → assigned → 工单工程师表第一个 → 操作人
  const engRows = await query(
    'SELECT engineer_id AS engineerId FROM service_order_engineers WHERE service_order_id = :id ORDER BY created_at LIMIT 1',
    { id: orderId },
  )
  const engineerId = order.target_engineer_id || order.assigned_engineer_id || engRows[0]?.engineerId || operator.id
  const empRows = await query(
    'SELECT id, erp_empno AS empno FROM users WHERE id IN (:engId, :opId)',
    { engId: engineerId, opId: operator.id },
  )
  const engEmpno = empRows.find((r) => r.id === engineerId)?.empno
  const opEmpno = empRows.find((r) => r.id === operator.id)?.empno
  if (!engEmpno) throw badRequest('处理工程师未匹配 ERP 工号：请管理员在「ERP 速查 → 员工工号」处理')
  if (!opEmpno) throw badRequest('你的账号未匹配 ERP 工号（登记人必填）：请联系管理员在「ERP 速查 → 员工工号」处理')

  // 设备型号/序列号：目标设备优先，回退工单主设备（2026-12-23 全字段审计：OMS 有的全部带上）
  const devRows = await query(
    `SELECT d.model, d.serial_no AS serialNo
       FROM service_order_devices sod JOIN devices d ON d.id = sod.device_id
      WHERE sod.service_order_id = :id
      UNION ALL
      SELECT d.model, d.serial_no AS serialNo
        FROM service_orders so JOIN devices d ON d.id = so.device_id
       WHERE so.id = :id AND so.device_id IS NOT NULL
      LIMIT 1`,
    { id: orderId },
  )
  const device = devRows[0] || {}

  // 多序列号设备（徐 2026-12-23 拍板）：CAL_SERNO(20字节) 只写首个完整序列号，其余在 COMPLETE_DESC 注明，不静默截断
  const serialRaw = String(device.serialNo || '').trim()
  const serialParts = serialRaw ? serialRaw.split(/[;；，,、\n]+/).map((s) => s.trim()).filter(Boolean) : []
  const calSerno = serialParts.length > 0 ? serialParts[0] : (serialRaw || null)
  let completeDesc = order.internal_note || null
  if (serialParts.length > 1) {
    const note = `【设备共${serialParts.length}台，CAL 记首台序列号 ${serialParts[0]}；其余：${serialParts.slice(1).join('、')}】`
    completeDesc = completeDesc ? `${completeDesc}\n${note}` : note
  }

  const payload = {
    CSV_EMPNO: engEmpno,
    RC_ENGNBR: opEmpno,
    RC_ENGNBR2: opEmpno,
    CSV_CUS_NBR: erpNo,
    CSV_CUS_SN: cusSn,
    CSV_CUS_FN: cusFn,
    CSV_CUS_ADD: erpCust?.CUS_ADD1 || null,
    CSV_TEL: erpCust?.CUS_TEL1 || null,
    CSV_CONN: order.contact_name || null,
    CSV_MOBILE: order.contact_phone || null,
    CSV_CUS_FAX: erpCust?.CUS_FAX1 || null,
    CAL_MODEL: device.model || null,
    CAL_SERNO: calSerno,
    QUESTION_DESC: order.issue_description || null,
    COMPLETE_DESC: completeDesc,
    COMPLETE: engEmpno,
    // D.责任工程师步骤（V_CSV_CAL_STEP seq 3）：Forms 行程网格显示行；
    // 确认时点取出发/到达（工程师开始行动），缺省提交时刻，保证 D(seq3) 不晚于 E(seq4)
    ENG_ENG: engEmpno,
    ENG_DATE: fmtErpDate(departureAt || actualStartAt || order.submittedAt),
    // 完工口径（徐 2026-12-23）：ERP「完成」= 报告完工时间 actual_end_at，缺省回退提交时间
    COMPLETE_DATE: fmtErpDate(actualEndAt || order.submittedAt),
    // 行程时间：仅现场(onsite)模式写出发/返回（OUT/BACK + 工号列）；远程/内勤无出发返回概念，一律不落列（徐 2026-12-23）
    ...(order.service_mode === 'onsite' && departureAt ? { OUT_DATE: fmtErpDate(departureAt), OUT_ENG: engEmpno } : {}),
    ...(actualStartAt ? { ARR_DATE: fmtErpDate(actualStartAt), ARR_ENG: engEmpno } : {}),
    ...(order.service_mode === 'onsite' && returnAt ? { BACK_DATE: fmtErpDate(returnAt), BACK_ENG: engEmpno } : {}),
    KEYIN_DATE: fmtErpDate(),
    RECORD_DATE: fmtErpDate(),
    // DETAIL_DATE 处理日期（历史口径 midnight 对齐，2025+ 填写率 99%）：取到达/完工/提交的服务日期
    DETAIL_DATE: `${fmtErpDate(actualStartAt || actualEndAt || order.submittedAt).slice(0, 10)} 00:00:00`,
  }

  try {
    const result = await callWriter('/writeback/cal', payload)
    const calNbr = Number(result.calNbr)
    if (!Number.isInteger(calNbr) || calNbr <= 0) throw new Error(`writer 返回异常 calNbr=${result.calNbr}`)
    await query(
      'UPDATE service_orders SET erp_cal_nbr = :calNbr, erp_cal_synced_at = NOW() WHERE id = :id AND erp_cal_nbr IS NULL',
      { calNbr, id: orderId },
    )
    await logWriteback(orderId, calNbr, 'success', payload, null, operator.id)
    return { calNbr, reused: false }
  } catch (error) {
    await logWriteback(orderId, null, 'failed', payload, error.message, operator.id)
    throw error
  }
}

/**
 * 提交前预检（徐 2026-12-23 裁决：ERP 同步失败不提交、保留草稿绑定好再提交）。
 * 只校验数据前置条件（客户绑定/档案/工号），不调用 writer；失败抛 badRequest，调用方（自报告 create/update 事务内）据此整体回滚。
 */
async function precheckCalWriteback({ customerId, engineerId, operatorId }) {
  const custRows = await query('SELECT erp_customer_no AS erpNo FROM customers WHERE id = :id LIMIT 1', { id: customerId })
  const erpNo = custRows[0]?.erpNo
  if (!erpNo) {
    throw badRequest('客户未绑定 ERP 编号：请先在「ERP 速查 → 客户对齐管理」绑定后再完工提交')
  }
  const rawRows = await query(
    'SELECT raw_json AS rawJson FROM erp_raw_customers WHERE cus_no = :cusNo LIMIT 1',
    { cusNo: erpNo },
  )
  let erpCust = null
  if (rawRows[0]) {
    try {
      erpCust = JSON.parse(rawRows[0].rawJson)
    } catch {
      erpCust = null
    }
  }
  if (!String(erpCust?.CUS_SN || '').trim() || !String(erpCust?.CUS_FN || '').trim()) {
    throw badRequest('ERP 客户档案缺简称/全称，无法回写：请联系管理员处理客户对齐')
  }
  const empRows = await query('SELECT id, erp_empno AS empno FROM users WHERE id IN (:engId, :opId)', {
    engId: engineerId,
    opId: operatorId,
  })
  if (!empRows.find((row) => row.id === engineerId)?.empno) {
    throw badRequest('处理工程师未匹配 ERP 工号：请管理员在「ERP 速查 → 员工工号」处理')
  }
  if (!empRows.find((row) => row.id === operatorId)?.empno) {
    throw badRequest('你的账号未匹配 ERP 工号（登记人必填）：请联系管理员在「ERP 速查 → 员工工号」处理')
  }
}

module.exports = { writebackCalComplete, ensureCalWritebackSchema, precheckCalWriteback }
