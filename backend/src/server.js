const app = require('./app')
const env = require('./config/env')
const { startScheduler } = require('./services/scheduler')

// ERP 待同步队列（Outbox，徐 2026-12-23）：链路中断时提交成功+入队，恢复自动重试回填。
// worker 独立于 scheduler（测试环境 SCHEDULER_DISABLED=true 也要能跑）。
const outbox = require('./modules/erp-integration/outbox')
const { writebackCalComplete } = require('./modules/erp-integration/cal-writeback')
const { generateCtlForMr, voidCtlInErpIfNeeded } = require('./modules/erp-integration/ctl-writeback')

// CAL 完工回写重试：payload.extra 带原始时间参数；回填 erp_cal_nbr 由 writebackCalComplete 内部完成（幂等复用同号）
outbox.registerTaskHandler('cal_complete', async ({ refId, payload }) => {
  const result = await writebackCalComplete(refId, { id: payload.operatorId }, payload.extra || {})
  return { ref: result.calNbr }
})

// MR 控制号重试：生成回填 ctrl_no 后，MR 仍停「待生成控制号」则自动进审批（enterApprovalAfterCtl 内部判定状态）
outbox.registerTaskHandler('ctl_generate', async ({ refId, payload }) => {
  const result = await generateCtlForMr(refId, { id: payload.operatorId }, payload.extra || {})
  // lazy require 防循环依赖（mr controller → ctl-writeback → outbox 注册链路）
  const { enterApprovalAfterCtl } = require('./modules/mr/lib/controller')
  await enterApprovalAfterCtl(refId, payload.operatorId)
  return { ref: result.ctlno }
})

// MR 作废同步重试（void 本身幂等：已作废过自动跳过）
outbox.registerTaskHandler('ctl_void', async ({ refId, payload }) => {
  const result = await voidCtlInErpIfNeeded(refId, { id: payload.operatorId })
  if (result.failed) throw new Error(result.error || 'ERP 作废同步失败')
  return { ref: result.voided || null }
})

app.listen(env.port, env.host, () => {
  console.log(`API server listening on http://${env.host}:${env.port}`)
  if (process.env.SCHEDULER_DISABLED === 'true') {
    console.log('[scheduler] Disabled (SCHEDULER_DISABLED=true)')
  } else {
    startScheduler()
  }
  outbox.startOutboxWorker()
})
