const assert = require('node:assert/strict')

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret'

// 仅调休人员名单（佬 2026-12-25 裁决：陈炫辅 sf.chen 加班只能转调休不能申请加班费）：
// 名单内 overtimeResult='pay' 一律拦截；名单外不受影响；大小写/空白不敏感
const { isOvertimeCompTimeOnly, assertOvertimeResultAllowedForUser } = require('../src/modules/attendance/controller')

assert.equal(isOvertimeCompTimeOnly({ username: 'sf.chen@starkgrp.com' }), true)
assert.equal(isOvertimeCompTimeOnly({ username: ' SF.Chen@starkgrp.com ' }), true)
assert.equal(isOvertimeCompTimeOnly({ username: 'ricky.xu@starkgrp.com' }), false)
assert.equal(isOvertimeCompTimeOnly({}), false)
assert.equal(isOvertimeCompTimeOnly(null), false)

// 名单内：pay 拦截、comp_time 放行
assert.throws(
  () => assertOvertimeResultAllowedForUser({ username: 'sf.chen@starkgrp.com' }, 'pay'),
  /只能转调休/,
)
assert.doesNotThrow(() => assertOvertimeResultAllowedForUser({ username: 'sf.chen@starkgrp.com' }, 'comp_time'))

// 名单外：pay/comp_time 均放行
assert.doesNotThrow(() => assertOvertimeResultAllowedForUser({ username: 'scott.wu@starkgrp.com' }, 'pay'))
assert.doesNotThrow(() => assertOvertimeResultAllowedForUser({ username: 'scott.wu@starkgrp.com' }, 'comp_time'))

console.log('attendance overtime comp-time-only tests passed')
