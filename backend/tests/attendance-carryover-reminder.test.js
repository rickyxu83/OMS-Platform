const assert = require('node:assert/strict')

process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret'

const backendRoot = `${process.cwd()}/src/`
for (const id of Object.keys(require.cache)) {
  if (id.startsWith(backendRoot)) delete require.cache[id]
}

const sent = []
const enqueued = []

const SAMPLE_TIERS = [
  { scheme_code: 'mainland', min_years: 1, days: 5, plus_per_year: null, max_days: null },
  { scheme_code: 'mainland', min_years: 3, days: 7, plus_per_year: null, max_days: null },
  { scheme_code: 'mainland', min_years: 5, days: 10, plus_per_year: null, max_days: null },
  { scheme_code: 'mainland', min_years: 10, days: 15, plus_per_year: null, max_days: null },
  { scheme_code: 'mainland', min_years: 20, days: 15, plus_per_year: 1, max_days: 30 },
  { scheme_code: 'taiwan', min_years: 1, days: 15, plus_per_year: null, max_days: null },
  { scheme_code: 'taiwan', min_years: 20, days: 15, plus_per_year: 1, max_days: 30 },
  { scheme_code: 'taiwan_special', min_years: 0, days: 15, plus_per_year: null, max_days: null },
  { scheme_code: 'taiwan_special', min_years: 3, days: 18, plus_per_year: null, max_days: null },
  { scheme_code: 'taiwan_special', min_years: 5, days: 22, plus_per_year: null, max_days: null },
  { scheme_code: 'taiwan_special', min_years: 10, days: 22, plus_per_year: 1, max_days: 30 },
]

function installMock(modulePath, exports) {
  require.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
  }
}

installMock(require.resolve('../src/modules/settings/controller'), {
  effectiveSettings: async () => ({
    mail: {
      enabled: 'true',
      attendanceNotifyEnabled: 'true',
      host: 'smtp.example.test',
      port: '465',
      secure: 'true',
      from: 'OMS <oms@example.test>',
      user: 'oms@example.test',
      password: 'secret',
    },
    notification: { serviceOrderAdminBaseUrl: 'https://oms.example.test' },
  }),
})

installMock(require.resolve('nodemailer'), {
  createTransport: () => ({
    sendMail: async (message) => {
      sent.push(message)
      return { accepted: message.to }
    },
  }),
})

installMock(require.resolve('../src/services/attendance-notifications'), {
  ensureAttendanceEmailNotificationsTable: async () => {},
  // 与真实入队一致把 eventType 合入 payload，但只进内存数组，绝不写库/发信
  enqueueAttendanceEmailNotification: async (connection, item) => {
    enqueued.push({ ...item, payload: { ...item.payload, eventType: item.eventType } })
    return { queued: true }
  },
  queueSubmittedLeaveNotifications: async () => {},
  queueNextApprovalNotification: async () => {},
  queueRejectedLeaveNotification: async () => {},
  queueCompletedLeaveNotification: async () => {},
  queueReminderNotification: async () => {},
  queueWithdrawnLeaveNotification: async () => {},
  queueObserverNotification: async () => {},
})

const PROFILE_ROWS = [
  {
    id: 4, employee_name: '徐坚', hire_date: '2011-03-01', annual_leave_rule: 'mainland',
    annual_leave_entitled: 1, annual_leave_entitled_effective_date: null,
    annual_leave_carryover_mode: 'normal', annual_leave_carryover_effective_date: null, annual_leave_carryover_note: null,
    role: 'engineer', email: 'xu@example.test',
  },
  {
    id: 10, employee_name: '陈炫辅', hire_date: '2019-09-02', annual_leave_rule: 'taiwan',
    annual_leave_entitled: 1, annual_leave_entitled_effective_date: null,
    annual_leave_carryover_mode: 'normal', annual_leave_carryover_effective_date: null, annual_leave_carryover_note: null,
    role: 'engineer', email: 'chen@example.test',
  },
  {
    id: 11, employee_name: '清零员工', hire_date: '2015-01-01', annual_leave_rule: 'mainland',
    annual_leave_entitled: 1, annual_leave_entitled_effective_date: null,
    annual_leave_carryover_mode: 'zero', annual_leave_carryover_effective_date: null, annual_leave_carryover_note: '居家办公',
    role: 'engineer', email: 'zero@example.test',
  },
]

const VINTAGE_ROWS = [
  { employee_id: 4, total_balance: 4.5, current_balance: 4.5, prior_balance: 0, leave_used_in_year: 1.5, leave_void_in_year: 0, other_deduct_in_year: 0, settled_count: 0 },
  { employee_id: 10, total_balance: 2, current_balance: 2, prior_balance: 0, leave_used_in_year: 8, leave_void_in_year: 0, other_deduct_in_year: 0, settled_count: 0 },
  { employee_id: 11, total_balance: 6, current_balance: 6, prior_balance: 0, leave_used_in_year: 0, leave_void_in_year: 0, other_deduct_in_year: 0, settled_count: 0 },
]

async function mockQuery(sql) {
  if (/FROM attendance_schema_migrations/.test(sql)) return [{ migration_key: 'annual_leave_ledger_days_v1' }]
  if (/FROM information_schema\.COLUMNS/i.test(sql) || /FROM INFORMATION_SCHEMA\.COLUMNS/.test(sql)) {
    return [
      { columnName: 'batch_id' }, { columnName: 'last_reminded_at' }, { columnName: 'last_auto_reminded_at' },
      { columnName: 'day_type' }, { columnName: 'annual_leave_entitled' }, { columnName: 'annual_leave_entitled_effective_date' },
      { columnName: 'annual_leave_entitled_note' }, { columnName: 'annual_leave_carryover_mode' },
      { columnName: 'annual_leave_carryover_effective_date' }, { columnName: 'annual_leave_carryover_note' },
      { columnName: 'settlement_year' }, { columnName: 'scheme_code' }, { columnName: 'plus_per_year' },
      { columnName: 'max_days' }, { columnName: 'leave_type_label' }, { columnName: 'leave_reference_days' },
      { columnName: 'leave_policy_note' }, { columnName: 'submit_count' }, { columnName: 'withdraw_reason' },
      { columnName: 'workflow_version' }, { columnName: 'delegate_employee_id' }, { columnName: 'supervisor_role' },
      { columnName: 'source_type' }, { columnName: 'source_id' }, { columnName: 'source_detail' },
      { columnName: 'source_snapshot' }, { columnName: 'working_days' }, { columnName: 'overtime_day_type' },
      { columnName: 'overtime_pay_multiplier' }, { columnName: 'purpose' },
    ]
  }
  if (/FROM INFORMATION_SCHEMA\.STATISTICS/i.test(sql)) {
    return [{ indexName: 'uk_attendance_annual_leave_tiers_scheme_years' }]
  }
  if (/SELECT COUNT\(\*\) AS n, SUM\(plus_per_year IS NOT NULL\)/.test(sql)) {
    return [{ n: SAMPLE_TIERS.length, progressive: 3 }]
  }
  if (/FROM attendance_annual_leave_tiers ORDER BY/.test(sql)) return SAMPLE_TIERS
  if (/FROM attendance_leave_types/.test(sql)) {
    return [{ id: 1, code: 'annual', label: '特休', enabled: 1, requires_proof: 0, include_non_working_days: 0, counts_balance: 1 }]
  }
  if (/FROM attendance_employee_profiles p\s+LEFT JOIN users u/.test(sql)) return PROFILE_ROWS
  if (/FROM attendance_balance_ledger[\s\S]*GROUP BY employee_id/.test(sql)) return VINTAGE_ROWS
  return []
}

installMock(require.resolve('../src/config/db'), {
  query: mockQuery,
  transaction: async (callback) => callback({ execute: async (sql, params) => [await mockQuery(sql, params), []] }),
})

const { controller } = { controller: require('../src/modules/attendance/controller') }
const tiers = require('../src/modules/attendance/annual-leave-tiers')
const { sendAttendanceNotificationMail } = require('../src/services/mail')

function rowValue(html, label) {
  const match = html.match(new RegExp(`${label}</td><td[^>]*>([^<]*)</td>`))
  return match ? match[1] : null
}

;(async () => {
  // 纯函数：台籍·常规也按 0.6（不是 0.5）
  const tw = tiers.calculateVintageCarryover({
    totalBalance: 10, priorBalance: 0, schemeCode: 'taiwan', entitledDays: 15,
  })
  assert.equal(tw.rate, 0.6)
  assert.equal(tw.resultDays, 6)

  // 纯函数：陆籍 min(当年剩余, 年额一半) —— 徐坚当年剩余 4.5、年额 15（一半 7.5）→ 全结 4.5，不再错算成 2
  const mainlandCap = tiers.calculateVintageCarryover({
    totalBalance: 4.5, priorBalance: 0, leaveUsedInYear: 1.5, schemeCode: 'mainland', entitledDays: 15,
  })
  assert.equal(mainlandCap.remainingDays, 4.5)
  assert.equal(mainlandCap.carryoverCapDays, 7.5)
  assert.equal(mainlandCap.resultDays, 4.5)

  // 年末提醒 tick（12-25，12:00 上海时间）→ 入队 payload 按各收件人规则计算
  await controller.attendanceExpiryReminderTick(new Date('2026-12-25T04:00:00.000Z'))
  assert.equal(enqueued.length, 3)

  const xuItem = enqueued.find((item) => item.payload.employeeName === '徐坚')
  assert.equal(xuItem.payload.schemeCode, 'mainland')
  assert.equal(xuItem.payload.balanceDays, 4.5)
  assert.equal(xuItem.payload.carryoverCapDays, 7.5)
  assert.equal(xuItem.payload.resultDays, 4.5)
  const xuMail = await sendAttendanceNotificationMail(xuItem.payload, xuItem.recipients.map((r) => r.email))
  assert.equal(xuMail.sent, true)
  assert.deepEqual(sent[0].to, ['xu@example.test'])
  assert.match(sent[0].html, /最多可结转一半（7\.5 天）：今年剩余 4\.5 天未超过上限，全额结转/)
  assert.equal(rowValue(sent[0].html, '预计结转次年'), '4.5 天')
  assert.doesNotMatch(sent[0].html, /min\(|特休方案|陆籍|台籍|往年未用完作废<\/td>/)
  assert.equal(rowValue(sent[0].html, '员工'), null)
  assert.deepEqual([...sent[0].html.matchAll(/<tr><td[^>]*>([^<]*)<\/td>/g)].map((m) => m[1]), ['当前特休余额', '折算规则', '预计结转次年'])

  const chenItem = enqueued.find((item) => item.payload.employeeName === '陈炫辅')
  assert.equal(chenItem.payload.schemeCode, 'taiwan')
  assert.equal(chenItem.payload.carryoverRate, 0.6)
  assert.equal(chenItem.payload.resultDays, 1) // floorHalfDay(2 × 0.6 = 1.2) = 1
  await sendAttendanceNotificationMail(chenItem.payload, chenItem.recipients.map((r) => r.email))
  assert.deepEqual(sent[1].to, ['chen@example.test'])
  assert.match(sent[1].html, /今年剩余 2 天按六成（60%）折算结转/)
  assert.equal(rowValue(sent[1].html, '预计结转次年'), '1 天')
  assert.doesNotMatch(sent[1].html, /特休方案|陆籍|台籍/)

  const zeroItem = enqueued.find((item) => item.payload.employeeName === '清零员工')
  assert.equal(zeroItem.payload.carryoverMode, 'zero')
  await sendAttendanceNotificationMail(zeroItem.payload, zeroItem.recipients.map((r) => r.email))
  assert.match(sent[2].html, /12 月 31 日晚整笔清零（居家办公）/)
  assert.match(sent[2].html, /按特殊规则清零，请合理安排休假/)
  assert.equal(rowValue(sent[2].html, '预计结转次年'), '0 天')
  assert.doesNotMatch(sent[2].html, /特休方案|陆籍|台籍/)

  console.log('attendance carryover reminder tests passed')
})().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
