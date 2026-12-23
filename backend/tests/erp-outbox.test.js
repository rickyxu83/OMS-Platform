'use strict'
// ERP Outbox：错误分类 + 退避纯函数测试（队列行为走 VM120 中断演练 E2E）
const assert = require('node:assert')
const { isTransientErpError } = require('../src/modules/erp-integration/lib/erp-error')
const { backoffSeconds } = require('../src/modules/erp-integration/outbox')

// transient（链路类）：入队待同步、提交成功
for (const msg of [
  'fetch failed',
  'connect ECONNREFUSED 172.18.8.27:8080',
  'connect ETIMEDOUT 10.0.0.1:1521',
  'The operation was aborted due to timeout',
  'ORA-12170: TNS:Connect timeout occurred',
  'ORA-03114: not connected to ORACLE',
  'ORA-12541: TNS:no listener',
  'ORA-01033: ORACLE initialization or shutdown in progress',
]) {
  assert.ok(isTransientErpError(new Error(msg)), `应判 transient：${msg}`)
}

// deterministic（确定性）：拦截提示，不入队
for (const msg of [
  '客户未绑定 ERP 编号：请先在「ERP 速查 → 客户对齐管理」绑定后再完工提交',
  '处理工程师未匹配 ERP 工号',
  '缺少案别（ERP 案别 J/N/F/A/B/M）',
  'ORA-00001: unique constraint violated',
  'ORA-02291: integrity constraint violated - parent key not found',
  'ORA-01401: inserted value too large for column',
  'writer HTTP 500',
  '桶 RJL 已满（99）',
]) {
  assert.ok(!isTransientErpError(new Error(msg)), `应判 deterministic：${msg}`)
}

// 退避：30s 起步翻倍，10min 封顶
assert.strictEqual(backoffSeconds(1), 30)
assert.strictEqual(backoffSeconds(2), 60)
assert.strictEqual(backoffSeconds(3), 120)
assert.strictEqual(backoffSeconds(6), 600)
assert.strictEqual(backoffSeconds(12), 600)

console.log('erp-outbox tests passed')
