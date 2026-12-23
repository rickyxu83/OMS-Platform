'use strict'
// ERP 待同步队列（Outbox，徐 2026-12-23 拍板）：
// ERP 链路中断时工单/MR 照常提交成功，回写任务入队；链路恢复后 worker 自动重试写回 ERP
// 并回填 ERP 报修单号（cal_complete→erp_cal_nbr）/ 控制号（ctl_generate→ctrl_no 并自动进审批）。
// - 幂等防重：task_type+ref_id 唯一约束，重复入队不产生重复任务；CAL/CTL 写回本身幂等复用同号
// - 失败可见：status/last_error/attempts 全量可查（GET /erp/outbox），连续失败转 failed，可人工重放
// - worker 独立于 scheduler（测试环境 SCHEDULER_DISABLED 也要能跑），默认 30s 一轮、指数退避 30s→10min
const { query } = require('../../config/db')

let tableReady = false

async function ensureErpSyncOutbox() {
  if (tableReady) return
  await query(`CREATE TABLE IF NOT EXISTS erp_sync_outbox (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    task_type VARCHAR(32) NOT NULL COMMENT 'cal_complete / ctl_generate / ctl_void',
    ref_id BIGINT UNSIGNED NOT NULL COMMENT 'service_orders.id 或 mr_orders.id',
    payload JSON NULL COMMENT '任务参数（operatorId / extra 等）',
    status ENUM('pending','running','success','failed') NOT NULL DEFAULT 'pending',
    attempts INT NOT NULL DEFAULT 0,
    max_attempts INT NOT NULL DEFAULT 12,
    next_retry_at DATETIME NOT NULL,
    last_error TEXT NULL,
    result_ref VARCHAR(32) NULL COMMENT 'ERP 报修单号 / 控制号',
    operator_id BIGINT UNSIGNED NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    completed_at DATETIME NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uk_outbox_task_ref (task_type, ref_id),
    KEY idx_outbox_due (status, next_retry_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  tableReady = true
}

/**
 * 幂等入队：同 task_type+ref_id 已有任务时不重复排队；
 * 已 failed（重试耗尽）的复活重排（attempts 清零），pending/running 不动，success 不动。
 */
async function enqueueOutbox(taskType, refId, payload = {}, operatorId = null) {
  await ensureErpSyncOutbox()
  await query(
    `INSERT INTO erp_sync_outbox (task_type, ref_id, payload, next_retry_at, operator_id)
     VALUES (:taskType, :refId, :payload, NOW(), :operatorId)
     ON DUPLICATE KEY UPDATE
       status = IF(status = 'failed', 'pending', status),
       attempts = IF(status = 'failed', 0, attempts),
       next_retry_at = IF(status = 'failed', NOW(), next_retry_at),
       payload = IF(status = 'failed', VALUES(payload), payload),
       operator_id = IF(status = 'failed', VALUES(operator_id), operator_id),
       last_error = IF(status = 'failed', NULL, last_error),
       completed_at = IF(status = 'failed', NULL, completed_at)`,
    { taskType, refId, payload: JSON.stringify(payload || {}), operatorId: operatorId || null },
  )
}

/** 指数退避：30s、60s、120s … 10min 封顶 */
function backoffSeconds(attempt) {
  return Math.min(30 * 2 ** Math.max(0, attempt - 1), 600)
}

const handlers = new Map()

/** 注册任务处理器：fn({ refId, payload, task }) → { ref }（ref=ERP 单号，回填 outbox.result_ref）；失败抛错 */
function registerTaskHandler(taskType, fn) {
  handlers.set(taskType, fn)
}

const STALE_RUNNING_MINUTES = 10

/** 扫一轮到期任务（pending 到期 + 卡死 running 复位重跑）；供 worker 与测试调用 */
async function processDueTasks(limit = 5) {
  await ensureErpSyncOutbox()
  const tasks = await query(
    `SELECT id, task_type AS taskType, ref_id AS refId, payload, attempts, max_attempts AS maxAttempts
     FROM erp_sync_outbox
     WHERE (status = 'pending' AND next_retry_at <= NOW())
        OR (status = 'running' AND updated_at < NOW() - INTERVAL ${STALE_RUNNING_MINUTES} MINUTE)
     ORDER BY next_retry_at
     LIMIT :limit`,
    { limit },
  )
  for (const task of tasks) {
    // 乐观占位：status 未变才接管，防多实例/重入重复执行
    const claimed = await query(
      "UPDATE erp_sync_outbox SET status = 'running', attempts = attempts + 1 WHERE id = :id AND status IN ('pending','running')",
      { id: task.id },
    )
    if (!claimed.affectedRows) continue
    const attemptNo = task.attempts + 1
    const handler = handlers.get(task.taskType)
    try {
      if (!handler) throw new Error(`无处理器：${task.taskType}`)
      let payload = {}
      try {
        payload = task.payload ? JSON.parse(task.payload) : {}
      } catch {
        payload = {}
      }
      const result = await handler({ refId: task.refId, payload, task })
      await query(
        "UPDATE erp_sync_outbox SET status = 'success', result_ref = :ref, last_error = NULL, completed_at = NOW() WHERE id = :id",
        { ref: result?.ref != null ? String(result.ref) : null, id: task.id },
      )
      console.log(`[erp-outbox] #${task.id} ${task.taskType}#${task.refId} 同步成功 ref=${result?.ref ?? '-'}`)
    } catch (error) {
      const message = String(error?.message || error).slice(0, 1000)
      const exhausted = attemptNo >= task.maxAttempts
      await query(
        `UPDATE erp_sync_outbox
         SET status = :status, last_error = :message, next_retry_at = NOW() + INTERVAL :delay SECOND
         WHERE id = :id`,
        { status: exhausted ? 'failed' : 'pending', message, delay: backoffSeconds(attemptNo), id: task.id },
      )
      console.error(`[erp-outbox] #${task.id} ${task.taskType}#${task.refId} 第 ${attemptNo} 次失败${exhausted ? '（已达上限转 failed）' : ''}：${message}`)
    }
  }
}

let workerTimer = null

/** worker 独立于 scheduler（测试环境 SCHEDULER_DISABLED=true 也要能跑）；ERP_OUTBOX_ENABLED=false 可关 */
function startOutboxWorker() {
  if (String(process.env.ERP_OUTBOX_ENABLED || 'true').toLowerCase() === 'false') {
    console.log('[erp-outbox] Disabled (ERP_OUTBOX_ENABLED=false)')
    return
  }
  const intervalMs = Number(process.env.ERP_OUTBOX_INTERVAL_MS || 30000)
  // 启动延迟 5s 先扫一轮（补上停机期间到期任务），之后固定间隔
  const run = () => processDueTasks().catch((err) => console.error('[erp-outbox] 扫描失败：', err))
  setTimeout(run, 5000)
  workerTimer = setInterval(run, intervalMs)
  workerTimer.unref()
  console.log(`[erp-outbox] worker started, interval=${intervalMs}ms`)
}

// ============ 管理面（GET /erp/outbox + 重放） ============

async function listOutbox({ status = null, limit = 50 } = {}) {
  await ensureErpSyncOutbox()
  const rows = await query(
    `SELECT id, task_type AS taskType, ref_id AS refId, status, attempts, max_attempts AS maxAttempts,
            next_retry_at AS nextRetryAt, last_error AS lastError, result_ref AS resultRef,
            operator_id AS operatorId, created_at AS createdAt, updated_at AS updatedAt, completed_at AS completedAt
     FROM erp_sync_outbox
     ${status ? 'WHERE status = :status' : ''}
     ORDER BY id DESC
     LIMIT :limit`,
    { status, limit },
  )
  const statsRows = await query(
    "SELECT status, COUNT(*) AS cnt FROM erp_sync_outbox GROUP BY status",
  )
  const stats = { pending: 0, running: 0, success: 0, failed: 0 }
  for (const row of statsRows) stats[row.status] = Number(row.cnt)
  return { items: rows, stats }
}

/** 人工重放：failed → pending 立即重试；success 不允许重放（防重复写 ERP） */
async function replayOutboxTask(id) {
  await ensureErpSyncOutbox()
  const result = await query(
    `UPDATE erp_sync_outbox
     SET status = 'pending', attempts = 0, next_retry_at = NOW(), last_error = NULL, completed_at = NULL
     WHERE id = :id AND status = 'failed'`,
    { id },
  )
  return { replayed: result.affectedRows > 0 }
}

/** 一键重放全部 failed */
async function replayAllFailed() {
  await ensureErpSyncOutbox()
  const result = await query(
    `UPDATE erp_sync_outbox
     SET status = 'pending', attempts = 0, next_retry_at = NOW(), last_error = NULL, completed_at = NULL
     WHERE status = 'failed'`,
  )
  return { replayed: result.affectedRows }
}

module.exports = {
  ensureErpSyncOutbox,
  enqueueOutbox,
  registerTaskHandler,
  processDueTasks,
  startOutboxWorker,
  backoffSeconds,
  listOutbox,
  replayOutboxTask,
  replayAllFailed,
}
