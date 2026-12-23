'use strict'
// ERP 写回错误分类（徐 2026-12-23 拍板）：
// - transient（链路类：连不上 erp-writer / Oracle、超时、TNS 断连）→ 提交成功 + 入 erp_sync_outbox 待同步，恢复自动重试
// - deterministic（确定性：客户未绑定、工号缺失、案别缺失、Oracle 业务约束错）→ 提交前预检拦截 / 留页提示，不入队
// 判定只看错误消息特征；拿不准的一律按 deterministic（宁可拦截提示，不静默吞错）

const TRANSIENT_PATTERNS = [
  /fetch failed/i,
  /ECONNREFUSED/i,
  /ECONNRESET/i,
  /ETIMEDOUT/i,
  /EHOSTUNREACH/i,
  /ENETUNREACH/i,
  /ENOTFOUND/i,
  /socket hang up/i,
  /network\s*timeout/i,
  /\btimed?\s*out\b/i,
  /operation was aborted/i,
  /ORA-0311[34]/, // end-of-file on communication channel / not connected
  /ORA-12170/, // TNS connect timeout
  /ORA-1254[15]/, // no listener / connect failed
  /ORA-12528/, // TNS listener blocking
  /ORA-01033/, // initialization or shutdown in progress
  /TNS-/i,
  /listener/i,
]

function isTransientErpError(err) {
  const message = String(err?.message || err || '')
  return TRANSIENT_PATTERNS.some((pattern) => pattern.test(message))
}

module.exports = { isTransientErpError }
