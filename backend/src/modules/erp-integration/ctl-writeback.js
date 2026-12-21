// CTL 回写核心（徐 2026-12-21 拍板 B 方案 + 驳回更正）：
// - control number 是 MR 审批前置：提交时 ctrl_no 空 → 先回写 ERP 生成填回再进审批
// - 驳回不作废、修改重提 ctlno 不变（幂等：已有号直接复用）
// - 仅 OMS 手动作废（applyVoid 生效）才同步 ERP 作废（改 CTL_VALIDATE='2' 不删行）
// - 手动填已有号走老流程：不回写、不作废
// 只连 ERP 测试库（经 erp-writer sidecar），严禁生产。
const { query } = require('../../config/db')
const { badRequest, notFound } = require('../../utils/http-error')

let logTableReady = false

async function ensureCtlWritebackLog() {
  if (logTableReady) return
  await query(`CREATE TABLE IF NOT EXISTS erp_ctl_writeback_log (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    mr_id BIGINT UNSIGNED NOT NULL,
    action ENUM('generate','void') NOT NULL,
    ctlno VARCHAR(16) NULL,
    status ENUM('success','failed') NOT NULL,
    request_json LONGTEXT NULL,
    error_message TEXT NULL,
    operator_id BIGINT UNSIGNED NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_ctl_wb_mr (mr_id, action, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  logTableReady = true
}

async function logWriteback(mrId, action, ctlno, status, payload, errorMessage, operatorId) {
  await query(
    `INSERT INTO erp_ctl_writeback_log (mr_id, action, ctlno, status, request_json, error_message, operator_id)
     VALUES (:mrId, :action, :ctlno, :status, :payload, :errorMessage, :operatorId)`,
    {
      mrId, action, ctlno, status,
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

/**
 * 为 MR 生成 ERP control number（幂等：已有 ctrl_no 直接复用，驳回重提不变）。
 * 返回 { ctlno, reused }。失败抛错并记日志（提交钩子据此中止提交）。
 */
async function generateCtlForMr(mrId, operator, extra = {}) {
  await ensureCtlWritebackLog()
  const rows = await query(
    `SELECT id, ctrl_no, customer_id, customer_name, sales_owner_id, customer_po,
            total_excluding_tax, payment_terms, payment_other, contract_no, case_category, created_by
     FROM mr_orders WHERE id = :id LIMIT 1`,
    { id: mrId },
  )
  const mr = rows[0]
  if (!mr) throw notFound('MR 申请不存在')
  const existing = String(mr.ctrl_no || '').trim()
  if (existing) return { ctlno: existing, reused: true }

  // 客户必须已绑定 ERP 编号（M1 对齐底座）
  const custRows = await query('SELECT erp_customer_no AS erpNo FROM customers WHERE id = :id LIMIT 1', { id: mr.customer_id })
  const erpNo = custRows[0]?.erpNo
  if (!erpNo) throw badRequest('客户未绑定 ERP 编号：请先在「ERP 速查 → 客户对齐管理」绑定后再提交')

  // 镜像取客户档案（ERP CUST 用简称）
  const rawRows = await query('SELECT raw_json AS rawJson FROM erp_raw_customers WHERE cus_no = :no LIMIT 1', { no: erpNo })
  let erpCust = null
  if (rawRows[0]?.rawJson) {
    try { erpCust = JSON.parse(rawRows[0].rawJson) } catch { erpCust = null }
  }

  // 工号映射：业务员（MR 业务负责人，缺省建单人）+ 打单人员（当前操作人）
  const salesId = mr.sales_owner_id || mr.created_by || operator.id
  const salesRows = await query('SELECT erp_empno AS empno FROM users WHERE id = :id LIMIT 1', { id: salesId })
  const opRows = await query('SELECT erp_empno AS empno, erp_zone AS zone FROM users WHERE id = :id LIMIT 1', { id: operator.id })
  if (!salesRows[0]?.empno) throw badRequest('业务员未匹配 ERP 工号（姓名在 ERP 员工表不唯一或不存在）：请管理员在「ERP 速查 → 员工工号」处理')
  if (!opRows[0]?.empno) throw badRequest('你的账号未匹配 ERP 工号（姓名在 ERP 员工表不唯一或不存在）：请联系管理员在「ERP 速查 → 员工工号」处理')

  if (!String(extra.currency || '').trim()) throw badRequest('缺少案别（ERP 案别 J/N/F/A/B/M）')
  // 部门区码：弹窗显式值 → 操作人 erp_zone（由绑定工号的部门自动带出，仅管理员可改特殊值）
  const zone = String(extra.zone || '').trim() || String(opRows[0].zone || '').trim()
  if (!zone) throw badRequest('你的 ERP 部门区码未识别（工号未绑定或部门无有效区码）：请联系管理员')

  const payload = {
    CURRENCY: String(extra.currency).trim(),
    ZONE: zone,
    CUST: erpCust?.CUS_SN || mr.customer_name,
    EMPNO: opRows[0].empno,
    SALES: salesRows[0].empno,
    CUS_ID: erpNo,
    PROJECT_DESC: String(extra.projectDesc || '').trim() || `${erpCust?.CUS_SN || mr.customer_name} MR#${mrId}`,
    DES: String(extra.des || '').trim(),
    AMT: mr.total_excluding_tax || 0,
    ORI_CUS_ORD: mr.customer_po || '',
    // PUR_PAYTERM 是 3 位代码列，OMS payment_terms 枚举（如 monthly_90）不能直接写（ORA-01401 超长）；
    // 代码留空，OMS 收款条件原文放 PAYTERM_DESC（300 字自由文本）
    PUR_PAYTERM: '',
    PAYTERM_DESC: [mr.payment_terms, mr.payment_other].filter(Boolean).join('；').slice(0, 290) || '',
    CONTRACT_NBR: mr.contract_no || '',
    CUS_CURRENCY: 'RMB',
    CUR_RATE: 1,
  }

  try {
    const result = await callWriter('/writeback/ctl', payload)
    // 条件更新防并发重复生成：仅当 ctrl_no 仍为空才填回
    await query('UPDATE mr_orders SET ctrl_no = :ctlno WHERE id = :id AND (ctrl_no IS NULL OR ctrl_no = "")',
      { ctlno: result.ctlno, id: mrId })
    await logWriteback(mrId, 'generate', result.ctlno, 'success', payload, null, operator.id)
    return { ctlno: result.ctlno, reused: false }
  } catch (err) {
    await logWriteback(mrId, 'generate', null, 'failed', payload, err.message, operator.id)
    throw badRequest(`ERP 生成 control number 失败：${err.message}`)
  }
}

/**
 * OMS 手动作废生效后同步 ERP 作废（仅 OMS 生成的单；手动填的老流程号不动）。
 * 幂等：已成功作废过则跳过。失败只记日志不阻断 OMS 作废（可后续重试）。
 */
async function voidCtlInErpIfNeeded(mrId, operator) {
  await ensureCtlWritebackLog()
  const rows = await query('SELECT ctrl_no AS ctrlNo FROM mr_orders WHERE id = :id LIMIT 1', { id: mrId })
  const ctlno = String(rows[0]?.ctrlNo || '').trim()
  if (!ctlno) return { skipped: true, reason: '无 ctrl_no' }

  const gen = await query(
    "SELECT id FROM erp_ctl_writeback_log WHERE mr_id = :id AND action = 'generate' AND status = 'success' LIMIT 1",
    { id: mrId },
  )
  if (!gen[0]) return { skipped: true, reason: '非 OMS 生成（老流程编号不同步作废）' }

  const voided = await query(
    "SELECT id FROM erp_ctl_writeback_log WHERE mr_id = :id AND action = 'void' AND status = 'success' LIMIT 1",
    { id: mrId },
  )
  if (voided[0]) return { skipped: true, reason: '已作废过' }

  try {
    await callWriter('/writeback/void', { ctlno })
    await logWriteback(mrId, 'void', ctlno, 'success', null, null, operator.id)
    return { voided: ctlno }
  } catch (err) {
    await logWriteback(mrId, 'void', ctlno, 'failed', null, err.message, operator.id)
    console.error(`[erp] MR#${mrId} CTL ${ctlno} 作废同步失败：${err.message}`)
    return { failed: true, error: err.message }
  }
}

module.exports = { generateCtlForMr, voidCtlInErpIfNeeded, ensureCtlWritebackLog }
