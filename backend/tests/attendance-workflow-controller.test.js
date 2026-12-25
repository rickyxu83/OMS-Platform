const assert = require('node:assert/strict')

function clearBackendModuleCache() {
  const backendRoot = `${process.cwd()}/src/`
  for (const id of Object.keys(require.cache)) {
    if (id.startsWith(backendRoot)) delete require.cache[id]
  }
}

function installMock(modulePath, exports) {
  require.cache[modulePath] = {
    id: modulePath,
    filename: modulePath,
    loaded: true,
    exports,
  }
}

function createResponse() {
  return {
    statusCode: 200,
    body: null,
    status(value) {
      this.statusCode = value
      return this
    },
    json(value) {
      this.body = value
      return this
    },
  }
}

function isRequestListQuery(sql) {
  return /FROM attendance_requests r\s+JOIN attendance_employee_profiles p ON p\.id = r\.employee_id[\s\S]*LIMIT 300/.test(sql)
}

function isServiceOrderSnapshotFallbackQuery(sql) {
  return /FROM service_orders so[\s\S]*LEFT JOIN service_reports sr ON sr\.service_order_id = so\.id[\s\S]*WHERE so\.id IN \(:orderId0/.test(sql)
}

function requestColumnRows() {
  return [
    'workflow_version',
    'delegate_employee_id',
    'working_days',
    'supervisor_role',
    'source_type',
    'source_id',
    'source_detail',
    'source_snapshot',
    'overtime_day_type',
    'overtime_pay_multiplier',
    'leave_type_label',
    'leave_reference_days',
    'leave_policy_note',
  ].map((columnName) => ({ columnName }))
}

// 假别元数据（spec 004）：与 leave-types.js seed 对齐，behavior 与旧写死版本一致
function leaveTypeRows() {
  return [
    { id: 1, code: 'annual', label: '特休', enabled: 1, sort_order: 10, requires_proof: 0, include_non_working_days: 0, counts_balance: 1, reference_days: null, policy_note: null, paid_quota_days: null, exceed_deduction_percent: null, system_reserved: 1 },
    { id: 2, code: 'sick', label: '病假', enabled: 1, sort_order: 20, requires_proof: 1, include_non_working_days: 0, counts_balance: 0, reference_days: null, policy_note: null, paid_quota_days: 3, exceed_deduction_percent: 30, system_reserved: 0 },
    { id: 3, code: 'personal', label: '事假', enabled: 1, sort_order: 30, requires_proof: 0, include_non_working_days: 0, counts_balance: 0, reference_days: null, policy_note: null, paid_quota_days: null, exceed_deduction_percent: null, system_reserved: 0 },
    { id: 4, code: 'marriage', label: '婚假', enabled: 1, sort_order: 40, requires_proof: 1, include_non_working_days: 1, counts_balance: 0, reference_days: null, policy_note: null, paid_quota_days: null, exceed_deduction_percent: null, system_reserved: 0 },
    { id: 5, code: 'bereavement', label: '丧假', enabled: 1, sort_order: 50, requires_proof: 0, include_non_working_days: 1, counts_balance: 0, reference_days: null, policy_note: null, paid_quota_days: null, exceed_deduction_percent: null, system_reserved: 0 },
  ]
}

async function loadController({
  delegateEmployeeId = 9,
  requestColumns = requestColumnRows(),
  connectionExecute = async () => [[], []],
  queryHandler = null,
  hasPermission = async () => false,
  hasAnyPermission = async () => false,
} = {}) {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-secret'
  clearBackendModuleCache()

  const calls = []
  async function query(sql, params = {}) {
    calls.push({ sql, params })
    // queryHandler 优先于默认 mock，便于各用例覆盖特定查询（如代理人角色）
    if (queryHandler) {
      const handled = await queryHandler(sql, params)
      if (handled !== undefined) return handled
    }
    if (/information_schema\.COLUMNS/.test(sql) && /attendance_requests/.test(sql)) return requestColumns
    if (/information_schema\.STATISTICS/.test(sql)) return [{ indexName: 'idx_attendance_requests_source' }]
    if (/FROM attendance_schema_migrations/.test(sql)) return [{ migration_key: 'annual_leave_ledger_days_v1' }]
    if (/SELECT holiday_date, holiday_name/.test(sql) && /is_active = 1/.test(sql)) return []
    if (/SELECT COUNT\(\*\) AS n FROM attendance_leave_types/.test(sql)) return [{ n: leaveTypeRows().length }]
    if (/FROM attendance_leave_types/.test(sql)) return leaveTypeRows()
    if (/SELECT id, start_at, overtime_result/.test(sql)) return []
    if (/SELECT p\.\*/.test(sql) && /p\.user_id = :userId/.test(sql)) {
      return [{ id: 5, user_id: 42, employee_name: '申请人', attendance_enabled: 1 }]
    }
    if (/SELECT p\.id, p\.user_id/.test(sql) && /p\.id = :employeeId/.test(sql)) {
      if (Number(params.employeeId) !== Number(delegateEmployeeId)) return []
      return [{ id: delegateEmployeeId, user_id: 77, employee_name: '代理人', attendance_enabled: 1, user_role: 'engineer' }]
    }
    // 申请提交前置余额校验（特休按天、调休按小时）：mock 默认给足余额，避免拦截正常流程
    if (/^\s*SELECT COALESCE\(SUM\(delta_hours\)/.test(sql) && /FROM attendance_balance_ledger/.test(sql)) {
      return [{ balance_hours: 100 }]
    }
    if (/FROM attendance_supervisor_role_rules/.test(sql) && /LIMIT 1/.test(sql)) {
      return [{ supervisor_role: 'engineering_supervisor' }]
    }
    if (/INSERT INTO attendance_requests/.test(sql)) return { insertId: 321 }
    return []
  }

  installMock(require.resolve('../src/config/db'), {
    query,
    transaction: async (callback) => callback({ execute: connectionExecute }),
  })
  installMock(require.resolve('../src/permissions/store'), {
    hasAnyPermission,
    hasPermission,
  })

  return { controller: require('../src/modules/attendance/controller'), calls }
}

async function createLeave(bodyOverrides = {}, loadOptions = {}, userRole = 'engineer') {
  const { controller, calls } = await loadController(loadOptions)
  const req = {
    user: { id: 42, role: userRole },
    body: {
      requestType: 'leave',
      leaveType: 'annual',
      delegateEmployeeId: 9,
      startAt: '2026-07-10T09:00',
      endAt: '2026-07-14T18:00',
      hours: 40,
      ...bodyOverrides,
    },
  }
  const res = createResponse()
  let thrown = null
  try {
    await controller.createRequest(req, res)
  } catch (error) {
    thrown = error
  }
  return { calls, response: res, thrown }
}

;(async () => {
  // 加班窗口（2026-11-12：仅近 5 个工作日可申请）：工单时间字段统一用「本周一」动态日期——
  // 保证落在申请窗口内且避开周末语义（部分用例依赖工作日加班口径）
  const monday = new Date()
  monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7))
  const todayStamp = `${monday.getFullYear()}-${String(monday.getMonth() + 1).padStart(2, '0')}-${String(monday.getDate()).padStart(2, '0')}`
  // 本周六：原 07-18（周六）用例全天计加班语义，窗口内同样覆盖
  const saturdayStamp = (() => { const d = new Date(); d.setDate(d.getDate() + ((6 - d.getDay()) % 7)); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` })()
  {
    const result = await createLeave()
    assert.equal(result.thrown, null)
    assert.equal(result.response.statusCode, 201)
    assert.equal(result.response.body.id, 321)
    assert.equal(result.response.body.status, 'draft')
    const insert = result.calls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.ok(insert)
    assert.match(insert.sql, /workflow_version/)
    assert.equal(insert.params.workflowVersion, 4)
    assert.equal(insert.params.delegateEmployeeId, 9)
    assert.equal(insert.params.workingDays, 3)
    assert.equal(insert.params.hours, 24)
    assert.ok(result.calls.some((call) => /INSERT IGNORE INTO attendance_approval_role_rule_steps/.test(call.sql)))
    // 所有角色均可申请后，不再清理非申请角色的审批规则
    assert.equal(result.calls.some((call) => /DELETE FROM attendance_approval_role_rule_steps/.test(call.sql)), false)
    assert.equal(result.calls.some((call) => /DELETE FROM attendance_supervisor_role_rules/.test(call.sql)), false)
    assert.equal(result.calls.some((call) => /DELETE FROM attendance_requests/.test(call.sql)), false)
  }

  // 权限收窄后所有角色（含 admin/dispatcher/operations_director）均可提交考勤申请
  for (const role of ['admin', 'dispatcher', 'operations_director']) {
    const result = await createLeave({}, {}, role)
    assert.equal(result.thrown, null, `${role} should be able to create leave`)
    assert.equal(result.response.statusCode, 201)
    assert.ok(result.calls.some((call) => /INSERT INTO attendance_requests/.test(call.sql)))
  }

  // 代理人规则（2026-11-06）：司机豁免代理人；工程师代理人仅限工程师/工程主管；销售仅限销售/销售主管
  {
    const result = await createLeave({ delegateEmployeeId: null }, {}, 'driver')
    assert.equal(result.thrown, null, 'driver 不传代理人也应能提交')
    const insert = result.calls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.ok(insert)
    assert.equal(insert.params.delegateEmployeeId, null)
  }
  {
    // 工程师的代理人是销售 → 拒绝
    const result = await createLeave({}, {
      queryHandler: async (sql, params) => {
        if (/SELECT p\.id, p\.user_id/.test(sql) && /p\.id = :employeeId/.test(sql) && Number(params.employeeId) === 9) {
          return [{ id: 9, user_id: 77, employee_name: '代理人', attendance_enabled: 1, user_role: 'sales' }]
        }
        return undefined
      },
    }, 'engineer')
    assert.equal(result.thrown?.message, '代理人只能选工程师或工程主管')
  }
  {
    // 工程师的代理人是工程主管 → 通过
    const result = await createLeave({}, {
      queryHandler: async (sql, params) => {
        if (/SELECT p\.id, p\.user_id/.test(sql) && /p\.id = :employeeId/.test(sql) && Number(params.employeeId) === 9) {
          return [{ id: 9, user_id: 77, employee_name: '代理人', attendance_enabled: 1, user_role: 'engineering_supervisor' }]
        }
        return undefined
      },
    }, 'engineer')
    assert.equal(result.thrown, null)
    assert.equal(result.response.statusCode, 201)
  }
  {
    // 销售的代理人是工程师 → 拒绝
    const result = await createLeave({}, {
      queryHandler: async (sql, params) => {
        if (/SELECT p\.id, p\.user_id/.test(sql) && /p\.id = :employeeId/.test(sql) && Number(params.employeeId) === 9) {
          return [{ id: 9, user_id: 77, employee_name: '代理人', attendance_enabled: 1, user_role: 'engineer' }]
        }
        return undefined
      },
    }, 'sales')
    assert.equal(result.thrown?.message, '代理人只能选销售或销售主管')
  }

  {
    const result = await createLeave({
      leaveType: 'marriage',
      startAt: '2026-07-10T09:00',
      endAt: '2026-07-16T18:00',
      hours: 56,
    })
    assert.equal(result.thrown, null)
    const insert = result.calls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.equal(insert.params.workingDays, 7)
    assert.equal(insert.params.hours, 56)
  }

  {
    const result = await createLeave({ delegateEmployeeId: null })
    assert.equal(result.thrown?.status, 400)
    assert.match(result.thrown?.message || '', /代理人/)
  }

  {
    const result = await createLeave({ delegateEmployeeId: 5 })
    assert.equal(result.thrown?.status, 400)
    assert.match(result.thrown?.message || '', /本人/)
  }

  {
    const result = await createLeave({}, {
      queryHandler: async (sql) => {
        if (/SELECT r\.id[\s\S]*FROM attendance_requests r[\s\S]*r\.request_type = 'leave'/.test(sql)) {
          return [{ id: 900 }]
        }
        return undefined
      },
    })
    assert.equal(result.thrown?.status, 400)
    assert.match(result.thrown?.message || '', /已有请假/)
    assert.equal(result.calls.some((call) => /INSERT INTO attendance_requests/.test(call.sql)), false)
  }

  {
    const { controller, calls } = await loadController({
      queryHandler: async (sql) => {
        if (/AS unavailable[\s\S]*FROM attendance_employee_profiles p/.test(sql)) {
          return [
            { id: 9, user_id: 77, employee_name: '代理人甲', unavailable: 1 },
            { id: 10, user_id: 78, employee_name: '代理人乙', unavailable: 0 },
          ]
        }
        return undefined
      },
    })
    const req = {
      user: { id: 42, role: 'engineer' },
      query: { startAt: '2026-07-14T09:00', endAt: '2026-07-14T18:00' },
    }
    const res = createResponse()
    await controller.listDelegates(req, res)
    assert.deepEqual(res.body.items, [
      { id: 9, userId: 77, employeeName: '代理人甲', unavailable: true, unavailableReason: '所选时段已有请假' },
      { id: 10, userId: 78, employeeName: '代理人乙', unavailable: false, unavailableReason: null },
    ])
    const delegateQuery = calls.find((call) => /AS unavailable[\s\S]*FROM attendance_employee_profiles p/.test(call.sql))
    assert.ok(delegateQuery)
    assert.equal(delegateQuery.params.startAt, '2026-07-14 09:00:00')
    assert.equal(delegateQuery.params.endAt, '2026-07-14 18:00:00')
    assert.match(delegateQuery.sql, /pending_supervisor/)
    assert.match(delegateQuery.sql, /approved/)
    assert.doesNotMatch(delegateQuery.sql, /status IN \([^)]*draft/)
    // 2026-11-12 生产事故回归：mysql2 namedPlaceholders+execute 不展开数组，IN 必须拼字面量
    assert.match(delegateQuery.sql, /u\.role IN \('engineer', 'engineering_supervisor'\)/)
    assert.equal('scopeRoles' in delegateQuery.params, false)
  }

  {
    const { controller } = await loadController({
      queryHandler: async (sql) => {
        if (/SELECT applicant_role, step_order, approver_role/.test(sql)) {
          return [
            { applicant_role: 'admin', step_order: 1, approver_role: 'administrative_supervisor' },
            { applicant_role: 'assistant', step_order: 1, approver_role: 'operations_director' },
            { applicant_role: 'dispatcher', step_order: 1, approver_role: 'operations_director' },
            { applicant_role: 'operations_director', step_order: 1, approver_role: 'admin' },
            { applicant_role: 'engineer', step_order: 1, approver_role: 'engineering_supervisor' },
          ]
        }
        return undefined
      },
    })
    const req = { user: { id: 1, role: 'admin' }, body: {} }
    const res = createResponse()
    await controller.listApprovalRoleRules(req, res)
    assert.deepEqual(res.body.items.map((item) => item.applicantRole), [
      'admin',
      'assistant',
      'assistant_supervisor',
      'dispatcher',
      'operations_director',
      'engineering_supervisor',
      'administrative_supervisor',
      'sales_supervisor',
      'sales',
      'engineer',
      'purchaser',
      'driver',
      'finance',
      'import_export',
    ])
    assert.ok(res.body.roles.some((item) => item.role === 'admin'))
    assert.ok(res.body.roles.some((item) => item.role === 'operations_director'))
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 321,
            workflow_version: 2,
            employee_id: 5,
            delegate_employee_id: 9,
            employee_name: '申请人',
            applicant_email: 'applicant@example.test',
            request_type: 'leave',
            leave_type: 'annual',
            working_days: 3,
            start_at: `${todayStamp} 09:00`,
            end_at: `${todayStamp} 18:00`,
            supervisor_role: 'engineering_supervisor',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/FROM files/.test(sql)) return [[{ proof_count: 0 }], []]
        if (/FROM users/.test(sql) && /role = :role/.test(sql)) {
          return [[
            { id: 88, name: '工程主管甲', email: 'supervisor-a@example.test' },
            { id: 89, name: '工程主管乙', email: 'supervisor-b@example.test' },
          ], []]
        }
        if (/FROM attendance_employee_profiles p/.test(sql) && /p\.id = :employeeId/.test(sql)) {
          return [[{ id: 9, employee_name: '代理人', user_id: 77, email: 'delegate@example.test', user_role: 'engineer' }], []]
        }
        return [{ affectedRows: 1, insertId: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '321' }, body: {} }
    const res = createResponse()
    await controller.submitRequest(req, res)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.status, 'pending_supervisor')
    const stepInserts = executeCalls.filter((call) => /INSERT INTO attendance_request_approvals/.test(call.sql))
    assert.equal(stepInserts.length, 3)
    assert.equal(stepInserts[0].params.stepType, 'supervisor')
    assert.equal(stepInserts[0].params.status, 'pending')
    assert.equal(stepInserts[1].params.status, 'waiting')
    const notificationInserts = executeCalls.filter((call) => /INSERT IGNORE INTO attendance_email_notifications/.test(call.sql))
    assert.equal(notificationInserts.length, 3)
    assert.deepEqual(JSON.parse(notificationInserts[0].params.recipientEmails), [
      'supervisor-a@example.test',
      'supervisor-b@example.test',
    ])
    assert.equal(notificationInserts[0].params.eventType, 'approval_pending')
    assert.deepEqual(JSON.parse(notificationInserts[1].params.recipientEmails), ['delegate@example.test'])
    assert.equal(notificationInserts[1].params.eventType, 'delegate_info')
    // 上线初期旁观通知（佬 2026-12-25 裁决）：提交即抄送 Cindy，全类型第三封（此 mock 下收件人解析为空 → skipped）
    assert.equal(notificationInserts[2].params.eventType, 'observer_info')
  }

  {
    // 司机提交无代理人草稿（2026-11-12 生产事故回归：create 豁免了司机，submit 漏豁免导致卡提交）
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 322,
            workflow_version: 4,
            employee_id: 5,
            applicant_role: 'driver',
            delegate_employee_id: null,
            employee_name: '司机甲',
            applicant_email: 'driver@example.test',
            request_type: 'leave',
            leave_type: 'personal',
            working_days: 0.5,
            start_at: `${todayStamp} 09:00`,
            end_at: `${todayStamp} 13:00`,
            supervisor_role: 'administrative_supervisor',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/FROM files/.test(sql)) return [[{ proof_count: 0 }], []]
        if (/FROM users/.test(sql) && /role IN \(:approverRole/.test(sql)) {
          return [[{ role: 'administrative_supervisor', user_count: 1 }], []]
        }
        if (/FROM users/.test(sql) && /role = :role/.test(sql)) {
          return [[{ id: 88, name: '行政主管甲', email: 'admin-sup@example.test' }], []]
        }
        return [[], []]
      },
    })
    const req = { user: { id: 42, role: 'driver' }, params: { id: '322' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.submitRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, '司机无代理人草稿应能提交')
    assert.equal(res.body.ok, true)
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 325,
            workflow_version: 2,
            employee_id: 5,
            delegate_employee_id: 9,
            request_type: 'leave',
            leave_type: 'annual',
            working_days: 1,
            supervisor_role: 'engineering_supervisor',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/FROM files/.test(sql)) return [[{ proof_count: 0 }], []]
        if (/INSERT IGNORE INTO attendance_email_notifications/.test(sql)) throw new Error('queue unavailable')
        return [{ affectedRows: 1, insertId: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '325' }, body: {} }
    const res = createResponse()
    const originalConsoleError = console.error
    console.error = () => {}
    try {
      await controller.submitRequest(req, res)
    } finally {
      console.error = originalConsoleError
    }
    assert.equal(res.body.ok, true)
    assert.equal(res.body.status, 'pending_supervisor')
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 324,
            workflow_version: 2,
            employee_id: 5,
            delegate_employee_id: 9,
            request_type: 'leave',
            leave_type: 'annual',
            working_days: 1,
            start_at: `${todayStamp} 09:00`,
            end_at: `${todayStamp} 18:00`,
            supervisor_role: 'engineering_supervisor',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/SELECT r\.id[\s\S]*FROM attendance_requests r[\s\S]*r\.delegate_employee_id = :employeeId AND r\.id <>/.test(sql)) return [[], []]
        if (/SELECT r\.id[\s\S]*FROM attendance_requests r/.test(sql)) return [[{ id: 901 }], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '324' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.submitRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /已有请假/)
    assert.equal(executeCalls.some((call) => /INSERT INTO attendance_request_approvals/.test(call.sql)), false)
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 322,
            workflow_version: 2,
            employee_id: 5,
            delegate_employee_id: 9,
            request_type: 'leave',
            leave_type: 'sick',
            working_days: 1,
            supervisor_role: 'engineering_supervisor',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/FROM files/.test(sql)) return [[{ proof_count: 0 }], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '322' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.submitRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /上传证明/)
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      hasPermission: async () => true,
      queryHandler: async (sql) => {
        if (/SELECT applicant_role, step_order, approver_role/.test(sql)) {
          return [
            { applicant_role: 'assistant', step_order: 1, approver_role: 'administrative_supervisor' },
            { applicant_role: 'assistant', step_order: 2, approver_role: 'operations_director' },
          ]
        }
        return undefined
      },
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = {
      user: { id: 1, role: 'admin' },
      body: {
        items: [{
          applicantRole: 'assistant',
          steps: [
            { approverRole: 'administrative_supervisor' },
            { approverRole: 'operations_director' },
          ],
        }],
      },
    }
    const res = createResponse()
    await controller.updateApprovalRoleRules(req, res)
    assert.deepEqual(
      res.body.items.find((item) => item.applicantRole === 'assistant').steps.map((step) => step.approverRole),
      ['administrative_supervisor', 'operations_director'],
    )
    const inserts = executeCalls.filter((call) => /INSERT INTO attendance_approval_role_rule_steps/.test(call.sql))
    assert.deepEqual(inserts.map((call) => call.params.stepOrder), [1, 2])
    assert.ok(executeCalls.some((call) => /DELETE FROM attendance_approval_role_rule_steps/.test(call.sql)))
    assert.ok(executeCalls.some((call) => /INSERT INTO attendance_supervisor_role_rules/.test(call.sql) && call.params.supervisorRole === 'administrative_supervisor'))
  }

  {
    const { controller } = await loadController({ hasPermission: async () => true })
    const req = {
      user: { id: 1, role: 'admin' },
      body: {
        items: [{
          applicantRole: 'guest',
          steps: [{ approverRole: 'administrative_supervisor' }],
        }],
      },
    }
    const res = createResponse()
    let thrown = null
    try {
      await controller.updateApprovalRoleRules(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /申请人角色规则不正确/)
  }

  {
    const { controller } = await loadController({ hasPermission: async () => true })
    const req = {
      user: { id: 1, role: 'admin' },
      body: {
        items: [{
          applicantRole: 'assistant',
          steps: [
            { approverRole: 'administrative_supervisor' },
            { approverRole: 'administrative_supervisor' },
          ],
        }],
      },
    }
    const res = createResponse()
    let thrown = null
    try {
      await controller.updateApprovalRoleRules(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /不能重复/)
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 330,
            workflow_version: 3,
            employee_id: 5,
            delegate_employee_id: 9,
            request_type: 'leave',
            leave_type: 'annual',
            working_days: 5,
            start_at: `${todayStamp} 09:00`,
            end_at: `${todayStamp} 18:00`,
            applicant_role: 'assistant',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) {
          return [[{ approver_role: 'administrative_supervisor' }], []]
        }
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) {
          return [[
            { role: 'administrative_supervisor', user_count: 2 },
            { role: 'operations_director', user_count: 1 },
          ], []]
        }
        return [{ affectedRows: 1, insertId: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'assistant' }, params: { id: '330' }, body: {} }
    const res = createResponse()
    await controller.submitRequest(req, res)
    assert.equal(res.body.status, 'pending_approval')
    const stepInserts = executeCalls.filter((call) => /INSERT INTO attendance_request_approvals/.test(call.sql))
    assert.equal(stepInserts.length, 2)
    assert.deepEqual(stepInserts.map((call) => call.params.assigneeRole), ['administrative_supervisor', 'operations_director'])
    assert.deepEqual(stepInserts.map((call) => call.params.status), ['pending', 'waiting'])
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 331,
            workflow_version: 3,
            employee_id: 5,
            delegate_employee_id: 9,
            request_type: 'leave',
            leave_type: 'annual',
            working_days: 5,
            applicant_role: 'assistant',
            status: 'draft',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) {
          return [[{ approver_role: 'administrative_supervisor' }], []]
        }
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) {
          return [[{ role: 'administrative_supervisor', user_count: 1 }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'assistant' }, params: { id: '331' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.submitRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /运营负责人/)
  }

  {
    clearBackendModuleCache()
    const fileCalls = []
    installMock(require.resolve('../src/config/db'), {
      query: async (sql, params = {}) => {
        fileCalls.push({ sql, params })
        if (/information_schema\.columns/.test(sql)) return [{ exists: 1 }]
        if (/FROM attendance_requests r/.test(sql)) {
          return [{
            id: 321,
            status: 'draft',
            submitted_by: 42,
            is_current_approver: 0,
          }]
        }
        if (/INSERT INTO files/.test(sql)) return { insertId: 700 }
        return []
      },
    })
    installMock(require.resolve('../src/permissions/store'), {
      hasAnyPermission: async () => false,
      hasPermission: async () => false,
    })
    const fileController = require('../src/modules/files/controller')
    const req = {
      user: { id: 42, role: 'engineer' },
      query: {},
      body: { ownerType: 'attendance_request', ownerId: '321', purpose: 'leave_proof' },
      file: {
        originalname: 'proof.pdf',
        path: '/tmp/oms-attendance-proof-test.pdf',
        mimetype: 'application/pdf',
        size: 128,
      },
    }
    const res = createResponse()
    await fileController.upload(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.id, 700)
    assert.equal(res.body.purpose, 'leave_proof')
    assert.ok(fileCalls.some((call) => /FROM attendance_requests r/.test(call.sql)))
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 321,
            workflow_version: 2,
            employee_id: 5,
            employee_name: '申请人',
            applicant_email: 'applicant@example.test',
            request_type: 'leave',
            leave_type: 'annual',
            hours: 24,
            working_days: 3,
            status: 'pending_delegate',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{
            id: 11,
            request_id: 321,
            step_type: 'delegate',
            step_order: 1,
            assignee_employee_id: 9,
            assignee_role: null,
            assignee_user_id: 77,
            status: 'pending',
          }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /status = 'waiting'/.test(sql)) {
          return [[{
            id: 12,
            request_id: 321,
            step_type: 'supervisor',
            step_order: 2,
            assignee_employee_id: null,
            assignee_role: 'engineering_supervisor',
            status: 'waiting',
          }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 77, role: 'engineer' }, params: { id: '321' }, body: {} }
    const res = createResponse()
    await controller.approveDelegate(req, res)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.status, 'pending_supervisor')
    assert.ok(executeCalls.some((call) => /SET status = 'approved'/.test(call.sql) && call.params.id === 11))
    assert.ok(executeCalls.some((call) => /SET status = 'pending'/.test(call.sql) && call.params.id === 12))
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{ id: 323, workflow_version: 2, status: 'pending_delegate' }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{
            id: 13,
            request_id: 323,
            step_type: 'delegate',
            assignee_employee_id: 9,
            assignee_user_id: 77,
            status: 'pending',
          }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 78, role: 'engineer' }, params: { id: '323' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.approveDelegate(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 403)
  }

  {
    const requestColumns = requestColumnRows().filter((row) => row.columnName !== 'source_snapshot')
    const { controller, calls } = await loadController({ requestColumns })
    const req = { user: { id: 42, role: 'engineer' }, query: { scope: 'mine' } }
    const res = createResponse()
    await controller.listRequests(req, res)
    assert.ok(calls.some((call) => /ADD COLUMN source_snapshot JSON NULL/.test(call.sql)))
  }

  {
    const executeCalls = []
    const orderRow = {
      id: 88,
      order_no: 'SO-20260713-088',
      status: 'completed',
      engineer_count: 2,
      customer_name: '测试客户',
      contact_name: '王小姐',
      contact_phone: '13800000000',
      device_name: 'PowerVault ME5 / SN-88',
      service_mode: 'onsite',
      service_type: 'repair',
      issue_description: '存储控制器告警',
      // 服务时间取当天（2026-11-12 加班窗口：仅近 5 个工作日可申请，固定历史日期会被拦）
      service_at: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')} 18:00:00`,
      departure_at: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')} 17:00:00`,
      actual_start_at: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')} 18:00:00`,
      actual_end_at: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')} 21:00:00`,
      return_at: `${new Date().getFullYear()}-${String(new Date().getMonth() + 1).padStart(2, '0')}-${String(new Date().getDate()).padStart(2, '0')} 22:00:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) {
          return [[{ approver_role: 'engineering_supervisor' }], []]
        }
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) {
          return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        }
        if (/FROM attendance_supervisor_role_rules/.test(sql)) {
          return [[{ supervisor_role: 'engineering_supervisor' }], []]
        }
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 901 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { segmentKey: 'work', overtimeResult: 'comp_time' },
    }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)

    assert.equal(res.statusCode, 201)
    assert.equal(res.body.status, 'pending_approval')
    const insert = executeCalls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.ok(insert)
    assert.match(insert.sql, /\(4, :employeeId/)
    assert.match(insert.sql, /source_snapshot/)
    const approvalInsert = executeCalls.find((call) => /INSERT INTO attendance_request_approvals/.test(call.sql))
    assert.equal(approvalInsert?.params.stepType, 'role')
    assert.equal(approvalInsert?.params.assigneeRole, 'engineering_supervisor')
    const snapshot = JSON.parse(insert.params.sourceSnapshot)
    // 时间字段为当天动态值（加班窗口限制），只断言形状与其余字段
    for (const key of ['serviceAt', 'departureAt', 'actualStartAt', 'actualEndAt', 'returnAt']) {
      assert.ok(snapshot[key] && String(snapshot[key]).startsWith(`${new Date().getFullYear()}-`), `${key} 应为当天`)
    }
    assert.deepEqual({ ...snapshot, serviceAt: null, departureAt: null, actualStartAt: null, actualEndAt: null, returnAt: null }, {
      serviceAt: null, departureAt: null, actualStartAt: null, actualEndAt: null, returnAt: null,
      id: 88,
      orderNo: 'SO-20260713-088',
      customerName: '测试客户',
      contactName: '王小姐',
      contactPhone: '13800000000',
      deviceName: 'PowerVault ME5 / SN-88',
      serviceMode: 'onsite',
      serviceType: 'repair',
      issueDescription: '存储控制器告警',
    })
  }

  // 路上时间：工程师自报去程出发/回程返回，拆成 travel_out / travel_back 两条独立申请，
  // 自报时间按段留痕进快照；无有效加班时长的程不生成
  {
    const executeCalls = []
    const orderRow = {
      id: 88,
      order_no: 'SO-20260713-088',
      status: 'completed',
      engineer_count: 2,
      customer_name: '测试客户',
      contact_name: '王小姐',
      contact_phone: '13800000000',
      device_name: 'PowerVault ME5 / SN-88',
      service_mode: 'onsite',
      service_type: 'repair',
      issue_description: '存储控制器告警',
      service_at: `${todayStamp} 18:00`,
      departure_at: `${todayStamp} 16:00`,
      actual_start_at: `${todayStamp} 18:00`,
      actual_end_at: `${todayStamp} 21:00`,
      return_at: `${todayStamp} 22:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) {
          return [[{ approver_role: 'engineering_supervisor' }], []]
        }
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) {
          return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        }
        if (/FROM attendance_supervisor_role_rules/.test(sql)) {
          return [[{ supervisor_role: 'engineering_supervisor' }], []]
        }
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 902 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    // 自报去程 15:00 出发（早于工单 16:00），回程 23:00 返回（晚于工单 22:00）
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { segmentKey: 'travel', overtimeResult: 'comp_time', departureAt: `${todayStamp} 15:00`, returnAt: `${todayStamp} 23:00` },
    }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)

    assert.equal(res.statusCode, 201)
    const insert = executeCalls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.ok(insert)
    assert.equal(insert.params.overtimeKind, 'travel')
    assert.equal(insert.params.sourceDetail, 'travel_back')
    assert.equal(insert.params.overtimeResult, 'comp_time')
    // 去程 15:00->18:00 整段在平日 18:00 前，overtimeWindow 判定无有效加班，travel_out 不生成；
    // 回程 21:00->23:00 计 2h，生成 travel_back
    assert.equal(insert.params.hours, 2)
    const snapshot = JSON.parse(insert.params.sourceSnapshot)
    assert.equal(snapshot.reportedReturnAt, `${todayStamp} 23:00`)
    // travel_back 段快照只留回程自报；去程自报随 travel_out 未生成不留痕
    assert.equal(Object.hasOwn(snapshot, 'reportedDepartureAt'), false)
    // 工单原始时间不被覆盖
    assert.equal(snapshot.departureAt, `${todayStamp} 16:00`)
    assert.equal(snapshot.returnAt, `${todayStamp} 22:00`)
  }

  // 路上时间零差异：提交与工单相同的默认时间，不应写入 reported* 留痕（避免污染无差异快照）
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-1', status: 'completed', customer_name: 'C', engineer_count: 2,
      service_at: `${todayStamp} 18:00`, departure_at: `${todayStamp} 16:00`,
      actual_start_at: `${todayStamp} 18:00`, actual_end_at: `${todayStamp} 21:00`, return_at: `${todayStamp} 23:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) {
          return [[{ approver_role: 'engineering_supervisor' }], []]
        }
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) {
          return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        }
        if (/FROM attendance_supervisor_role_rules/.test(sql)) {
          return [[{ supervisor_role: 'engineering_supervisor' }], []]
        }
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 903 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    // 提交与工单完全一致的默认时间
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { segmentKey: 'travel', overtimeResult: 'comp_time', departureAt: `${todayStamp} 16:00`, returnAt: `${todayStamp} 23:00` },
    }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    const insert = executeCalls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    const snapshot = JSON.parse(insert.params.sourceSnapshot)
    assert.equal(Object.hasOwn(snapshot, 'reportedDepartureAt'), false)
    assert.equal(Object.hasOwn(snapshot, 'reportedReturnAt'), false)
  }

  // 工作日 9:00 前早段加班（产品裁决 2026-08-28）：去程 08:00->09:00 计 1h，生成 travel_out
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-1', status: 'completed', customer_name: 'C', engineer_count: 1,
      service_at: `${todayStamp} 09:00`, departure_at: `${todayStamp} 08:00`,
      actual_start_at: `${todayStamp} 09:00`, actual_end_at: `${todayStamp} 15:00`, return_at: `${todayStamp} 15:30`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) {
          return [[{ approver_role: 'engineering_supervisor' }], []]
        }
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) {
          return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        }
        if (/FROM attendance_supervisor_role_rules/.test(sql)) {
          return [[{ supervisor_role: 'engineering_supervisor' }], []]
        }
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 904 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { overtimeResult: 'comp_time' },
    }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    const insert = executeCalls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.ok(insert)
    // 早段 08:00->09:00 计 1 小时；中部 09:00-15:00 不计；回程 15:00-15:30 无晚段
    assert.equal(insert.params.overtimeKind, 'travel')
    assert.equal(insert.params.sourceDetail, 'travel_out')
    assert.equal(insert.params.hours, 1)
  }

  // 路上时间防倒挂：去程出发晚于工单到达 -> 400
  {
    const orderRow = {
      id: 88, order_no: 'SO-1', status: 'completed', customer_name: 'C', engineer_count: 2,
      service_at: `${todayStamp} 18:00`, departure_at: `${todayStamp} 16:00`,
      actual_start_at: `${todayStamp} 18:00`, actual_end_at: `${todayStamp} 21:00`, return_at: `${todayStamp} 22:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { segmentKey: 'travel', overtimeResult: 'comp_time', departureAt: `${todayStamp} 19:00` },
    }
    const res = createResponse()
    let thrown = null
    try {
      await controller.createServiceOrderOvertimeRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /去程出发时间不能晚于工单到达时间/)
  }

  // 路上时间防倒挂：回程返回早于工单完工 -> 400
  {
    const orderRow = {
      id: 88, order_no: 'SO-1', status: 'completed', customer_name: 'C', engineer_count: 2,
      service_at: `${todayStamp} 18:00`, departure_at: `${todayStamp} 16:00`,
      actual_start_at: `${todayStamp} 18:00`, actual_end_at: `${todayStamp} 21:00`, return_at: `${todayStamp} 22:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { segmentKey: 'travel', overtimeResult: 'comp_time', returnAt: `${todayStamp} 20:00` },
    }
    const res = createResponse()
    let thrown = null
    try {
      await controller.createServiceOrderOvertimeRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /回程返回时间不能早于工单完成时间/)
  }

  // 历史 work 段占用兼容：早期申请的 source_detail 为中文「工单加班」，排除法口径下同样拦截 work 段重复申请
  {
    const orderRow = {
      id: 88, order_no: 'SO-LEGACY', status: 'completed', customer_name: 'C',
      service_at: `${saturdayStamp} 06:00`, departure_at: `${saturdayStamp} 05:00`,
      actual_start_at: `${saturdayStamp} 06:00`, actual_end_at: `${saturdayStamp} 13:00`, return_at: `${saturdayStamp} 14:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        // 模拟历史：work 段占用查询（排除法条件）命中一条旧「工单加班」记录；travel 段未占用
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) {
          return params.segmentKey === 'work' ? [[{ id: 16 }], []] : [[], []]
        }
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) return [[{ approver_role: 'engineering_supervisor' }], []]
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        if (/FROM attendance_supervisor_role_rules/.test(sql)) return [[{ supervisor_role: 'engineering_supervisor' }], []]
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 1300 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '88' }, body: { overtimeResult: 'comp_time' } }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    // work 段被历史「工单加班」占用拦截，只补去程/回程两段
    const segmentKeys = res.body.created.map((item) => item.segmentKey).sort()
    assert.deepEqual(segmentKeys, ['travel_back', 'travel_out'])
  }

  // 休息日短去程：掐整后不足一小时，按 0.5 小时保底生成 travel_out（时段保留原始起止）
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-MIN', status: 'completed', customer_name: 'C',
      service_at: `${saturdayStamp} 11:35`, departure_at: `${saturdayStamp} 11:10`,
      actual_start_at: `${saturdayStamp} 11:35`, actual_end_at: `${saturdayStamp} 14:50`, return_at: `${saturdayStamp} 20:35`,
    }
    let insertId = 1200
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) return [[{ approver_role: 'engineering_supervisor' }], []]
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        if (/FROM attendance_supervisor_role_rules/.test(sql)) return [[{ supervisor_role: 'engineering_supervisor' }], []]
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: insertId++ }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    // 2026-07-18 周六（休息日全天算加班）：按佬 2026-12-07 分钟分档口径——
    // 去程 11:10–11:35 仅 25 分钟 <30 分钟 → 不计（不生成）；
    // 工作 11:35–14:50 共 195 分钟 → floor(195/30)/2 = 3.0h；回程 14:50–20:35 共 345 分钟 → floor(345/30)/2 = 5.5h
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '88' }, body: { overtimeResult: 'comp_time' } }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.created.length, 2, '去程 25 分钟 <30 分钟不计，只生成工作与回程两段')
    const inserts = executeCalls.filter((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.equal(inserts.find((call) => call.params.sourceDetail === 'work').params.hours, 3)
    assert.equal(inserts.find((call) => call.params.sourceDetail === 'travel_back').params.hours, 5.5)
    // 展示时段保留原始时间（不再掐整点）
    assert.equal(inserts.find((call) => call.params.sourceDetail === 'work').params.startAt, `${saturdayStamp} 11:35`)
    assert.equal(inserts.find((call) => call.params.sourceDetail === 'work').params.endAt, `${saturdayStamp} 14:50`)
  }

  // 平日 18:00 前的短窗口：无加班事实，保底不生效（去程不生成，工作全程 18:00 前也不生成）
  {
    const orderRow = {
      id: 88, order_no: 'SO-EARLY', status: 'completed', customer_name: 'C',
      service_at: `${todayStamp} 16:35`, departure_at: `${todayStamp} 16:10`,
      actual_start_at: `${todayStamp} 16:35`, actual_end_at: `${todayStamp} 17:40`, return_at: `${todayStamp} 17:55`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '88' }, body: { overtimeResult: 'comp_time' } }
    const res = createResponse()
    let thrown = null
    try {
      await controller.createServiceOrderOvertimeRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /没有可申请的加班时段/)
  }

  // 单工程师工单：往返时间以工单为准，自报覆盖静默忽略（不留痕、不影响核算）
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-SOLO', status: 'completed', customer_name: 'C', engineer_count: 1,
      service_at: `${todayStamp} 06:00`, departure_at: `${todayStamp} 05:00`,
      actual_start_at: `${todayStamp} 06:00`, actual_end_at: `${todayStamp} 13:00`, return_at: `${todayStamp} 14:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) return [[{ approver_role: 'engineering_supervisor' }], []]
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        if (/FROM attendance_supervisor_role_rules/.test(sql)) return [[{ supervisor_role: 'engineering_supervisor' }], []]
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 1400 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    // 传了与工单不同的自报往返时间：单人工单应被忽略，去程按工单 05:00–06:00 = 1h、快照无留痕
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { segmentKey: 'travel_out', overtimeResult: 'comp_time', departureAt: `${todayStamp} 03:00`, returnAt: `${todayStamp} 23:00` },
    }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    const insert = executeCalls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.equal(insert.params.sourceDetail, 'travel_out')
    assert.equal(insert.params.hours, 1)
    const snapshot = JSON.parse(insert.params.sourceSnapshot)
    assert.equal(Object.hasOwn(snapshot, 'reportedDepartureAt'), false)
    assert.equal(Object.hasOwn(snapshot, 'reportedReturnAt'), false)
  }

  // travel_out / travel_back 单段申请：均为合法 segmentKey，只生成对应程一条申请（休息日各 1h）
  {
    for (const segmentKey of ['travel_out', 'travel_back']) {
      const executeCalls = []
      const orderRow = {
        id: 88, order_no: 'SO-LEG', status: 'completed', customer_name: 'C',
        service_at: `${saturdayStamp} 06:00`, departure_at: `${saturdayStamp} 05:00`,
        actual_start_at: `${saturdayStamp} 06:00`, actual_end_at: `${saturdayStamp} 13:00`, return_at: `${saturdayStamp} 14:00`,
      }
      const { controller } = await loadController({
        connectionExecute: async (sql, params = {}) => {
          executeCalls.push({ sql, params })
          if (/SELECT p\.\*, u\.role/.test(sql)) {
            return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
          }
          if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
          if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
          if (/FROM attendance_approval_role_rule_steps/.test(sql)) return [[{ approver_role: 'engineering_supervisor' }], []]
          if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
          if (/FROM attendance_supervisor_role_rules/.test(sql)) return [[{ supervisor_role: 'engineering_supervisor' }], []]
          if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 1100 }, []]
          return [{ affectedRows: 1 }, []]
        },
      })
      const req = {
        user: { id: 42, role: 'engineer' },
        params: { id: '88' },
        body: { segmentKey, overtimeResult: 'comp_time' },
      }
      const res = createResponse()
      await controller.createServiceOrderOvertimeRequest(req, res)
      assert.equal(res.statusCode, 201)
      assert.equal(res.body.created.length, 1)
      assert.equal(res.body.created[0].segmentKey, segmentKey)
      assert.equal(res.body.created[0].hours, 1)
      const insert = executeCalls.find((call) => /INSERT INTO attendance_requests/.test(call.sql))
      assert.equal(insert.params.sourceDetail, segmentKey)
      assert.equal(insert.params.overtimeResult, 'comp_time')
    }
  }

  // 不带 segmentKey：一把提交，去程 + 回程 + 工作三段各生成一条申请
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-BOTH', status: 'completed', customer_name: 'C',
      service_at: `${saturdayStamp} 06:00`, departure_at: `${saturdayStamp} 05:00`,
      actual_start_at: `${saturdayStamp} 06:00`, actual_end_at: `${saturdayStamp} 13:00`, return_at: `${saturdayStamp} 14:00`,
    }
    let insertId = 1000
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) return [[{ approver_role: 'engineering_supervisor' }], []]
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        if (/FROM attendance_supervisor_role_rules/.test(sql)) return [[{ supervisor_role: 'engineering_supervisor' }], []]
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: insertId++ }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    // 该工单为休息日（2026-07-18 是周六），三段全程算加班：去程 05:00-06:00 = 1h，回程 13:00-14:00 = 1h，工作 06:00-13:00 = 7h
    const req = {
      user: { id: 42, role: 'engineer' },
      params: { id: '88' },
      body: { overtimeResult: 'pay' },
    }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.created.length, 3)
    const details = res.body.created.map((item) => item.segmentKey).sort()
    assert.deepEqual(details, ['travel_back', 'travel_out', 'work'])
    const inserts = executeCalls.filter((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.equal(inserts.length, 3)
    const travelOutInsert = inserts.find((call) => call.params.sourceDetail === 'travel_out')
    const travelBackInsert = inserts.find((call) => call.params.sourceDetail === 'travel_back')
    const workInsert = inserts.find((call) => call.params.sourceDetail === 'work')
    // 去程/回程固定转调休，即便 body 传了 pay
    assert.equal(travelOutInsert.params.overtimeResult, 'comp_time')
    assert.equal(travelOutInsert.params.hours, 1)
    assert.equal(travelBackInsert.params.overtimeResult, 'comp_time')
    assert.equal(travelBackInsert.params.hours, 1)
    // 工作段按 body 的 pay，休息日 1 倍
    assert.equal(workInsert.params.overtimeResult, 'pay')
    assert.equal(workInsert.params.hours, 7)
  }

  // work 段已申请过：只补去程/回程两段（历史半报状态的兼容）
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-HALF', status: 'completed', customer_name: 'C',
      service_at: `${saturdayStamp} 06:00`, departure_at: `${saturdayStamp} 05:00`,
      actual_start_at: `${saturdayStamp} 06:00`, actual_end_at: `${saturdayStamp} 13:00`, return_at: `${saturdayStamp} 14:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        // work 段已占用，去程/回程未占用
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) {
          return params.segmentKey === 'work' ? [[{ id: 700 }], []] : [[], []]
        }
        if (/FROM attendance_approval_role_rule_steps/.test(sql)) return [[{ approver_role: 'engineering_supervisor' }], []]
        if (/SELECT role, COUNT\(\*\) AS user_count/.test(sql)) return [[{ role: 'engineering_supervisor', user_count: 1 }, { role: 'administrative_supervisor', user_count: 1 }], []]
        if (/FROM attendance_supervisor_role_rules/.test(sql)) return [[{ supervisor_role: 'engineering_supervisor' }], []]
        if (/INSERT INTO attendance_requests/.test(sql)) return [{ insertId: 1010 }, []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '88' }, body: { overtimeResult: 'comp_time' } }
    const res = createResponse()
    await controller.createServiceOrderOvertimeRequest(req, res)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.created.length, 2)
    const segmentKeys = res.body.created.map((item) => item.segmentKey).sort()
    assert.deepEqual(segmentKeys, ['travel_back', 'travel_out'])
    const inserts = executeCalls.filter((call) => /INSERT INTO attendance_requests/.test(call.sql))
    assert.equal(inserts.length, 2)
    assert.deepEqual(inserts.map((call) => call.params.sourceDetail).sort(), ['travel_back', 'travel_out'])
  }

  // 两段都无有效加班时长（平日全程在 18:00 前）：报错，不生成任何申请
  {
    const executeCalls = []
    const orderRow = {
      id: 88, order_no: 'SO-NONE', status: 'completed', customer_name: 'C',
      service_at: `${todayStamp} 09:30`, departure_at: `${todayStamp} 09:00`,
      // 全程落在平日 9:00–18:00 正常时段内（早段 9:00 前/晚段 18:00 后均无），无任何可计加班时段
      actual_start_at: `${todayStamp} 09:00`, actual_end_at: `${todayStamp} 17:00`, return_at: `${todayStamp} 17:00`,
    }
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        executeCalls.push({ sql })
        if (/SELECT p\.\*, u\.role/.test(sql)) {
          return [[{ id: 5, user_id: 42, employee_name: '申请人', role: 'engineer', attendance_enabled: 1 }], []]
        }
        if (/FROM service_orders so/.test(sql)) return [[orderRow], []]
        if (/SELECT id\s+FROM attendance_requests/.test(sql)) return [[], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '88' }, body: { overtimeResult: 'comp_time' } }
    const res = createResponse()
    let thrown = null
    try {
      await controller.createServiceOrderOvertimeRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /没有可申请的加班时段/)
    assert.equal(executeCalls.some((call) => /INSERT INTO attendance_requests/.test(call.sql)), false)
  }

  {
    let fallbackQueries = 0
    const firstSnapshot = {
      id: 88,
      orderNo: 'SO-SNAPSHOT-FIRST',
      customerName: '首次申请客户',
      contactName: '首次申请联系人',
      contactPhone: '13800000000',
      deviceName: '首次申请设备',
      serviceMode: 'onsite',
      serviceType: 'repair',
      issueDescription: '首次申请问题',
      serviceAt: `${todayStamp} 18:00`,
      departureAt: `${todayStamp} 17:00`,
      actualStartAt: `${todayStamp} 18:00`,
      actualEndAt: `${todayStamp} 21:00`,
      returnAt: `${todayStamp} 22:00`,
    }
    const secondSnapshot = {
      id: 88,
      orderNo: 'SO-SNAPSHOT-SECOND',
      customerName: '二次申请客户',
      contactName: '二次申请联系人',
      contactPhone: '13900000000',
      deviceName: '二次申请设备',
      serviceMode: 'remote',
      serviceType: 'support',
      issueDescription: '二次申请问题',
      serviceAt: `${todayStamp} 19:00`,
      departureAt: `${todayStamp} 18:00`,
      actualStartAt: `${todayStamp} 19:00`,
      actualEndAt: `${todayStamp} 22:00`,
      returnAt: `${todayStamp} 23:00`,
    }
    const { controller } = await loadController({
      queryHandler: async (sql) => {
        if (isRequestListQuery(sql)) return [
          {
            id: 902, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 88,
            source_snapshot: JSON.stringify(firstSnapshot), start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 21:00`, hours: 3,
          },
          {
            id: 906, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 88,
            source_snapshot: secondSnapshot, start_at: `${todayStamp} 19:00`, end_at: `${todayStamp} 22:00`, hours: 3,
          },
        ]
        if (isServiceOrderSnapshotFallbackQuery(sql)) {
          fallbackQueries += 1
          return []
        }
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 42, role: 'engineer' }, query: { scope: 'mine' } }, res)
    assert.deepEqual(res.body.items.map((item) => ({ id: item.id, serviceOrder: item.serviceOrder })), [
      { id: 902, serviceOrder: firstSnapshot },
      { id: 906, serviceOrder: secondSnapshot },
    ])
    assert.equal(res.body.items.every((item) => !Object.hasOwn(item, 'source_snapshot')), true)
    assert.equal(fallbackQueries, 0)
  }

  {
    let fallbackQueries = 0
    let fallbackQuery = null
    const currentOrder89 = {
      id: 89,
      orderNo: 'SO-CURRENT-89',
      customerName: '当前客户 89',
      contactName: '当前联系人 89',
      contactPhone: '13900000089',
      deviceName: '当前设备 89',
      serviceMode: 'remote',
      serviceType: 'support',
      issueDescription: '当前问题 89',
      serviceAt: `${todayStamp} 18:00`,
      departureAt: '',
      actualStartAt: `${todayStamp} 18:00`,
      actualEndAt: `${todayStamp} 20:00`,
      returnAt: '',
    }
    const currentOrder91 = {
      id: 91,
      orderNo: 'SO-CURRENT-91',
      customerName: '当前客户 91',
      contactName: '当前联系人 91',
      contactPhone: '13900000091',
      deviceName: '当前设备 91',
      serviceMode: 'onsite',
      serviceType: 'repair',
      issueDescription: '当前问题 91',
      serviceAt: `${todayStamp} 19:00`,
      departureAt: `${todayStamp} 18:00`,
      actualStartAt: `${todayStamp} 19:00`,
      actualEndAt: `${todayStamp} 22:00`,
      returnAt: `${todayStamp} 23:00`,
    }
    const { controller } = await loadController({
      queryHandler: async (sql, params) => {
        if (isRequestListQuery(sql)) return [
          {
            id: 903, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 89,
            source_snapshot: null, start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
          {
            id: 907, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 91,
            source_snapshot: null, start_at: `${todayStamp} 19:00`, end_at: `${todayStamp} 22:00`, hours: 3,
          },
          {
            id: 908, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 89,
            source_snapshot: null, start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
        ]
        if (isServiceOrderSnapshotFallbackQuery(sql)) {
          fallbackQueries += 1
          fallbackQuery = { sql, params }
          return [
            {
              id: 89, order_no: 'SO-CURRENT-89', customer_name: '当前客户 89',
              contact_name: '当前联系人 89', contact_phone: '13900000089',
              device_name: '当前设备 89', service_mode: 'remote',
              service_type: 'support', issue_description: '当前问题 89',
              service_at: `${todayStamp} 18:00`, departure_at: null,
              actual_start_at: `${todayStamp} 18:00`, actual_end_at: `${todayStamp} 20:00`, return_at: null,
            },
            {
              id: 91, order_no: 'SO-CURRENT-91', customer_name: '当前客户 91',
              contact_name: '当前联系人 91', contact_phone: '13900000091',
              device_name: '当前设备 91', service_mode: 'onsite',
              service_type: 'repair', issue_description: '当前问题 91',
              service_at: `${todayStamp} 19:00`, departure_at: `${todayStamp} 18:00`,
              actual_start_at: `${todayStamp} 19:00`, actual_end_at: `${todayStamp} 22:00`, return_at: `${todayStamp} 23:00`,
            },
          ]
        }
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 42, role: 'engineer' }, query: { scope: 'mine' } }, res)
    assert.equal(fallbackQueries, 1)
    assert.ok(fallbackQuery)
    assert.equal(fallbackQuery.params.orderId0, 89)
    assert.equal(fallbackQuery.params.orderId1, 91)
    assert.equal(Object.hasOwn(fallbackQuery.params, 'orderId2'), false)
    assert.doesNotMatch(fallbackQuery.sql, /:orderId2/)
    assert.deepEqual(res.body.items.map((item) => ({ id: item.id, serviceOrder: item.serviceOrder })), [
      { id: 903, serviceOrder: currentOrder89 },
      { id: 907, serviceOrder: currentOrder91 },
      { id: 908, serviceOrder: currentOrder89 },
    ])
  }

  {
    let fallbackQueries = 0
    let fallbackQuery = null
    const { controller } = await loadController({
      queryHandler: async (sql, params) => {
        if (isRequestListQuery(sql)) return [
          {
            id: 904, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 90,
            source_snapshot: '{invalid-json', start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
          {
            id: 909, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 92,
            source_snapshot: [], start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
          {
            id: 910, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 93,
            source_snapshot: { orderNo: 'SO-MISSING-ID' }, start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
          {
            id: 911, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 94,
            source_snapshot: { id: 999, orderNo: 'SO-WRONG-SOURCE' }, start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
          {
            id: 912, employee_id: 5, request_type: 'overtime', source_type: 'service_order', source_id: 95,
            source_snapshot: { id: 95, customerName: { name: '嵌套客户' } }, start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`, hours: 2,
          },
        ]
        if (isServiceOrderSnapshotFallbackQuery(sql)) {
          fallbackQueries += 1
          fallbackQuery = { sql, params }
          return []
        }
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 42, role: 'engineer' }, query: { scope: 'mine' } }, res)
    assert.equal(fallbackQueries, 1)
    assert.ok(fallbackQuery)
    assert.deepEqual(fallbackQuery.params, {
      orderId0: 90,
      orderId1: 92,
      orderId2: 93,
      orderId3: 94,
      orderId4: 95,
    })
    assert.match(fallbackQuery.sql, /:orderId4/)
    assert.doesNotMatch(fallbackQuery.sql, /:orderId5/)
    assert.deepEqual(res.body.items.map((item) => item.serviceOrder), [
      { id: 90, unavailable: true },
      { id: 92, unavailable: true },
      { id: 93, unavailable: true },
      { id: 94, unavailable: true },
      { id: 95, unavailable: true },
    ])
  }

  {
    const { controller } = await loadController({
      queryHandler: async (sql) => {
        if (/FROM attendance_requests r/.test(sql)) return [{
          id: 905, employee_id: 5, request_type: 'leave', leave_type: 'annual', source_type: null, source_id: null,
          source_snapshot: null, start_at: `${todayStamp} 09:00`, end_at: `${todayStamp} 18:00`, hours: 8,
        }]
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 42, role: 'engineer' }, query: { scope: 'mine' } }, res)
    assert.equal(res.body.items[0].serviceOrder, null)
  }

  {
    const { controller } = await loadController()
    const req = {
      user: { id: 42, role: 'engineer' },
      query: { scope: 'anything' },
    }
    const res = createResponse()
    let thrown = null
    try {
      await controller.listRequests(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 400)
    assert.match(thrown?.message || '', /查询范围/)
  }

  {
    const { controller, calls } = await loadController({
      queryHandler: async (sql) => {
        if (isRequestListQuery(sql)) return []
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 88, role: 'administrative_supervisor' }, query: { scope: 'supervisor' } }, res)
    const listQuery = calls.find((call) => isRequestListQuery(call.sql))
    assert.ok(listQuery)
    assert.match(listQuery.sql, /workflow_version, 1\) >= 3/)
    assert.match(listQuery.sql, /a\.step_type = 'role'/)
    assert.match(listQuery.sql, /r\.submitted_by <> :currentUserId/)
  }

  // 申请明细 related scope：审批链任一环节指派给本人/本人角色即可见，不限制环节状态；无 view-all 权限也放行
  {
    const { controller, calls } = await loadController({
      queryHandler: async (sql) => {
        if (isRequestListQuery(sql)) return []
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 88, role: 'sales_supervisor' }, query: { scope: 'related' } }, res)
    const listQuery = calls.find((call) => isRequestListQuery(call.sql))
    assert.ok(listQuery)
    // v2+ 流程：审批步骤表按 指派人/角色 匹配，且不筛步骤状态（历史环节也算相关）
    assert.match(listQuery.sql, /EXISTS[\s\S]*attendance_request_approvals a[\s\S]*ap\.user_id = :currentUserId/)
    assert.match(listQuery.sql, /a\.assignee_role = :currentRole/)
    assert.ok(!listQuery.sql.includes("a.status = 'pending'"))
    // v1 旧流程：用申请行 supervisor_role / 档案直属主管匹配
    assert.match(listQuery.sql, /r\.supervisor_role = :currentRole/)
    assert.match(listQuery.sql, /p\.supervisor_employee_id = :relatedEmployeeId/)
    // 绝不是全员可见
    assert.ok(!/WHERE 1 = 1/.test(listQuery.sql))
    assert.equal(listQuery.params.currentRole, 'sales_supervisor')
    assert.equal(listQuery.params.currentUserId, 88)
    assert.equal(listQuery.params.relatedEmployeeId, 5)
  }

  // scope=all：无 view-all 权限的角色（如业务主管）必须被拒绝
  {
    const { controller, calls } = await loadController()
    const res = createResponse()
    let thrown = null
    try {
      await controller.listRequests({ user: { id: 88, role: 'sales_supervisor' }, query: { scope: 'all' } }, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 403)
    assert.ok(!calls.some((call) => isRequestListQuery(call.sql)))
  }

  // scope=all 查档（2026-12-25 佬裁决）：只看已提交（待审批及以后），他人 draft/withdrawn 不可见
  {
    const { controller, calls } = await loadController({
      hasAnyPermission: async (_role, keys) => (Array.isArray(keys) ? keys : [keys]).includes('attendance.view'),
      queryHandler: async (sql) => {
        if (isRequestListQuery(sql)) return []
        return undefined
      },
    })
    const res = createResponse()
    await controller.listRequests({ user: { id: 12, role: 'assistant_supervisor' }, query: { scope: 'all' } }, res)
    const listQuery = calls.find((call) => isRequestListQuery(call.sql))
    assert.ok(listQuery)
    assert.match(listQuery.sql, /r\.status NOT IN \('draft', 'withdrawn'\)/)
  }

  // 待审批数量：supervisor 待办 + 行政 pending_admin，按申请 ID 去重
  {
    const { controller } = await loadController({
      hasPermission: async (_role, key) => key === 'attendance.admin.approve',
      queryHandler: async (sql) => {
        // supervisor scope count 查询
        if (/FROM attendance_requests r/.test(sql) && /r\.status IN \(/.test(sql) && !/FOR UPDATE/.test(sql)) {
          return [{ id: 501 }, { id: 502 }]
        }
        // 行政 pending_admin 查询（502 与 supervisor 重叠，应去重）
        if (/WHERE r\.status = 'pending_admin'/.test(sql)) {
          return [{ id: 502 }, { id: 503 }]
        }
        return undefined
      },
    })
    const res = createResponse()
    await controller.pendingApprovalCount({ user: { id: 88, role: 'administrative_supervisor' } }, res)
    // 501、502、503 去重后为 3
    assert.equal(res.body.count, 3)
  }

  // 待审批数量：无行政权限时不计 pending_admin
  {
    const { controller } = await loadController({
      hasPermission: async () => false,
      queryHandler: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /r\.status IN \(/.test(sql) && !/FOR UPDATE/.test(sql)) {
          return [{ id: 601 }]
        }
        if (/WHERE r\.status = 'pending_admin'/.test(sql)) {
          throw new Error('无行政权限不应查询 pending_admin')
        }
        return undefined
      },
    })
    const res = createResponse()
    await controller.pendingApprovalCount({ user: { id: 42, role: 'engineer' } }, res)
    assert.equal(res.body.count, 1)
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 390,
            workflow_version: 3,
            employee_id: 5,
            employee_name: '申请人',
            applicant_email: 'applicant@example.test',
            request_type: 'leave',
            leave_type: 'personal',
            hours: 4,
            status: 'pending_approval',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{
            id: 31,
            request_id: 390,
            step_type: 'role',
            step_order: 1,
            assignee_role: 'administrative_supervisor',
            status: 'pending',
          }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /status = 'waiting'/.test(sql)) {
          return [[{
            id: 32,
            request_id: 390,
            step_type: 'role',
            step_order: 2,
            assignee_role: 'operations_director',
            status: 'waiting',
          }], []]
        }
        if (/SELECT COUNT\(\*\) AS step_count/.test(sql)) return [[{ step_count: 2 }], []]
        if (/FROM users/.test(sql) && /role = :role/.test(sql)) {
          return [[{ id: 99, name: '运营负责人', email: 'operations@example.test' }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 88, role: 'administrative_supervisor' }, params: { id: '390' }, body: {} }
    const res = createResponse()
    await controller.approveRole(req, res)
    assert.equal(res.body.status, 'pending_approval')
    assert.ok(executeCalls.some((call) => /SET status = 'approved'/.test(call.sql) && call.params.id === 31))
    assert.ok(executeCalls.some((call) => /SET status = 'pending'/.test(call.sql) && call.params.id === 32))
    const notification = executeCalls.find((call) => /INSERT IGNORE INTO attendance_email_notifications/.test(call.sql))
    assert.equal(notification?.params.eventKey, 'request:390:approval:2:c1')
    assert.deepEqual(JSON.parse(notification.params.recipientEmails), ['operations@example.test'])
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 391,
            workflow_version: 3,
            status: 'pending_approval',
            submitted_by: 88,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 33, step_type: 'role', assignee_role: 'administrative_supervisor', status: 'pending' }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 88, role: 'administrative_supervisor' }, params: { id: '391' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.approveRole(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 403)
    assert.match(thrown?.message || '', /不能审批自己的申请/)
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 392,
            workflow_version: 3,
            status: 'pending_approval',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 34, step_type: 'role', assignee_role: 'administrative_supervisor', status: 'pending' }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 1, role: 'admin' }, params: { id: '392' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.approveRole(req, res)
    } catch (error) {
      thrown = error
    }
    // 权限收窄后：管理员/行政主管可审批任意环节（防止配置角色无审批权限时申请卡死）
    assert.equal(thrown, null)
    assert.equal(res.body.ok, true)
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 393,
            workflow_version: 3,
            employee_name: '申请人',
            applicant_email: 'applicant@example.test',
            request_type: 'leave',
            leave_type: 'personal',
            start_at: `${todayStamp} 09:00`,
            end_at: `${todayStamp} 18:00`,
            status: 'pending_approval',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 35, step_type: 'role', assignee_role: 'administrative_supervisor', status: 'pending' }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = {
      user: { id: 88, role: 'administrative_supervisor' },
      params: { id: '393' },
      body: { reason: '资料不完整' },
    }
    const res = createResponse()
    await controller.rejectRequest(req, res)
    assert.equal(res.body.ok, true)
    assert.ok(executeCalls.some((call) => /UPDATE attendance_request_approvals/.test(call.sql) && call.params.reason === '资料不完整'))
    assert.ok(executeCalls.some((call) => /UPDATE attendance_requests/.test(call.sql) && call.params.reason === '资料不完整'))
    const notification = executeCalls.find((call) => /INSERT IGNORE INTO attendance_email_notifications/.test(call.sql))
    assert.equal(notification?.params.eventType, 'rejected')
    assert.deepEqual(JSON.parse(notification.params.recipientEmails), ['applicant@example.test'])
    assert.equal(JSON.parse(notification.params.payload).rejectedReason, '资料不完整')
  }

  // v4 回归（2026-08-24 事故：approveRole/rejectRequest 版本门禁漏 4，业务主管审批 v4 申请报「申请不属于当前审批流程」）
  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 490,
            workflow_version: 4,
            employee_id: 6,
            employee_name: '业务员',
            applicant_email: 'sales@example.test',
            request_type: 'leave',
            leave_type: 'personal',
            hours: 8,
            status: 'pending_approval',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 51, request_id: 490, step_type: 'role', step_order: 1, assignee_role: 'sales_supervisor', status: 'pending' }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /status = 'waiting'/.test(sql)) {
          return [[{ id: 52, request_id: 490, step_type: 'role', step_order: 2, assignee_role: 'administrative_supervisor', status: 'waiting' }], []]
        }
        if (/SELECT COUNT\(\*\) AS step_count/.test(sql)) return [[{ step_count: 2 }], []]
        if (/FROM users/.test(sql) && /role = :role/.test(sql)) {
          return [[{ id: 88, name: '行政主管', email: 'admin@example.test' }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const res = createResponse()
    await controller.approveRole({ user: { id: 5, role: 'sales_supervisor' }, params: { id: '490' }, body: {} }, res)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.status, 'pending_approval')
    assert.ok(executeCalls.some((call) => /SET status = 'approved'/.test(call.sql) && call.params.id === 51))
    assert.ok(executeCalls.some((call) => /SET status = 'pending'/.test(call.sql) && call.params.id === 52))
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 491,
            workflow_version: 4,
            employee_name: '业务员',
            applicant_email: 'sales@example.test',
            request_type: 'leave',
            leave_type: 'personal',
            start_at: '2026-08-24 09:00:00',
            end_at: '2026-08-24 18:00:00',
            status: 'pending_approval',
            submitted_by: 42,
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 53, step_type: 'role', assignee_role: 'sales_supervisor', status: 'pending' }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const res = createResponse()
    await controller.rejectRequest({
      user: { id: 5, role: 'sales_supervisor' },
      params: { id: '491' },
      body: { reason: '事由不充分' },
    }, res)
    assert.equal(res.body.ok, true)
    assert.ok(executeCalls.some((call) => /UPDATE attendance_request_approvals/.test(call.sql) && call.params.reason === '事由不充分'))
    assert.ok(executeCalls.some((call) => /UPDATE attendance_requests/.test(call.sql) && call.params.reason === '事由不充分'))
  }

  {
    const { controller } = await loadController({
      connectionExecute: async (sql) => {
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 400,
            workflow_version: 2,
            employee_id: 5,
            request_type: 'leave',
            leave_type: 'personal',
            hours: 4,
            status: 'pending_supervisor',
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{
            id: 20,
            request_id: 400,
            step_type: 'supervisor',
            assignee_role: 'engineering_supervisor',
            status: 'pending',
          }], []]
        }
        if (/status = 'waiting'/.test(sql)) return [[{ id: 21, step_type: 'hr', status: 'waiting' }], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 1, role: 'admin' }, params: { id: '400' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.approveSupervisor(req, res)
    } catch (error) {
      thrown = error
    }
    // 权限收窄后：管理员/行政主管可审批任意环节，v2 遗留流程同样兜底
    assert.equal(thrown, null)
    assert.equal(res.body.ok, true)
  }

  {
    const executeCalls = []
    let balanceQueryCount = 0
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 401,
            workflow_version: 2,
            employee_id: 5,
            employee_name: '申请人',
            applicant_email: 'applicant@example.test',
            request_type: 'leave',
            leave_type: 'annual',
            hours: 4,
            status: 'pending_supervisor',
          }], []]
        }
        if (/FROM attendance_request_approvals a/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{
            id: 22,
            request_id: 401,
            step_type: 'supervisor',
            assignee_role: 'engineering_supervisor',
            status: 'pending',
          }], []]
        }
        if (/status = 'waiting'/.test(sql)) return [[], []]
        if (/FROM attendance_employee_profiles/.test(sql) && /FOR UPDATE/.test(sql)) return [[{ id: 5 }], []]
        if (/COALESCE\(SUM\(delta_hours\)/.test(sql)) {
          balanceQueryCount += 1
          const balance = balanceQueryCount === 1 ? 10 : 9.5
          return [[{ balance_hours: balance, balance_days: balance }], []]
        }
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 88, role: 'engineering_supervisor' }, params: { id: '401' }, body: {} }
    const res = createResponse()
    await controller.approveSupervisor(req, res)
    assert.equal(res.body.status, 'approved')
    assert.ok(executeCalls.some((call) => /FROM attendance_employee_profiles/.test(call.sql) && /FOR UPDATE/.test(call.sql)))
    const notification = executeCalls.find((call) => /INSERT IGNORE INTO attendance_email_notifications/.test(call.sql))
    assert.equal(notification?.params.eventType, 'completed')
    const payload = JSON.parse(notification.params.payload)
    assert.equal(payload.annualLeaveUsedDays, 0.5)
    assert.equal(payload.annualLeaveBalanceDays, 9.5)
  }

  {
    const executeCalls = []
    const { controller } = await loadController({
      hasPermission: async () => true,
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 402,
            workflow_version: 2,
            employee_id: 5,
            request_type: 'leave',
            leave_type: 'annual',
            hours: 4,
            status: 'approved',
          }], []]
        }
        if (/FROM attendance_employee_profiles/.test(sql) && /FOR UPDATE/.test(sql)) return [[{ id: 5 }], []]
        if (/FROM attendance_balance_ledger/.test(sql) && /GROUP BY balance_type/.test(sql)) return [[], []]
        return [{ affectedRows: 1 }, []]
      },
    })
    const req = { user: { id: 1, role: 'admin' }, params: { id: '402' }, body: { reason: '测试冲回' } }
    const res = createResponse()
    await controller.voidRequest(req, res)
    assert.equal(res.body.ok, true)
    assert.ok(executeCalls.some((call) => /FROM attendance_employee_profiles/.test(call.sql) && /FOR UPDATE/.test(call.sql)))
  }
  // ===== spec 020：撤回/驳回回草稿 + 原条修改重提 =====
  {
    // 撤回（待代理人确认中）→ 回 draft + 步骤 skipped + 撤回原因落库 + 通知当前环节
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 501, workflow_version: 4, employee_id: 5,
            applicant_role: 'engineer',
            delegate_employee_id: 9, request_type: 'leave', leave_type: 'personal',
            start_at: `${todayStamp} 09:00`, end_at: `${todayStamp} 18:00`,
            status: 'pending_delegate', submitted_by: 42, submit_count: 1,
            employee_name: '申请人', applicant_email: 'a@example.test',
          }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 901, request_id: 501, step_type: 'delegate', step_order: 1, assignee_employee_id: 9, assignee_role: null, status: 'pending', assignee_user_id: 77 }], []]
        }
        return [[], []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '501' }, body: { reason: '时间填错了' } }
    const res = createResponse()
    await controller.withdrawRequest(req, res)
    assert.equal(res.body.ok, true)
    const skip = executeCalls.find((call) => /UPDATE attendance_request_approvals/.test(call.sql) && /'skipped'/.test(call.sql))
    assert.ok(skip, '待审步骤应标 skipped')
    assert.match(skip.params.skipReason, /申请人撤回：时间填错了/)
    const upd = executeCalls.find((call) => /UPDATE attendance_requests/.test(call.sql) && /status = :targetStatus/.test(call.sql))
    assert.ok(upd, '撤回应更新申请状态')
    assert.equal(upd.params.targetStatus, 'draft', '请假撤回应回到草稿')
    assert.equal(upd.params.reason, '时间填错了')
    const notify = executeCalls.find((call) => /INSERT IGNORE INTO attendance_email_notifications/.test(call.sql))
    assert.ok(notify, '撤回应给当前环节发通知')
    assert.match(notify.params.eventKey, /request:501:withdrawn:1:c1/)
  }

  {
    // 加班撤回（2026-12-25 佬实测修复）：直接终态 withdrawn 释放工单时段，不回 draft 占坑
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 504, workflow_version: 4, employee_id: 5,
            applicant_role: 'engineer',
            delegate_employee_id: null, request_type: 'overtime', overtime_kind: 'work', overtime_result: 'comp_time',
            start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`,
            status: 'pending_approval', submitted_by: 42, submit_count: 1,
            employee_name: '申请人', applicant_email: 'a@example.test',
          }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 903, request_id: 504, step_type: 'role', step_order: 1, assignee_employee_id: null, assignee_role: 'engineering_supervisor', status: 'pending', assignee_user_id: null }], []]
        }
        return [[], []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '504' }, body: { reason: '填错了' } }
    const res = createResponse()
    await controller.withdrawRequest(req, res)
    assert.equal(res.body.ok, true)
    const upd = executeCalls.find((call) => /UPDATE attendance_requests/.test(call.sql) && /status = :targetStatus/.test(call.sql))
    assert.ok(upd, '撤回应更新申请状态')
    assert.equal(upd.params.targetStatus, 'withdrawn', '加班撤回应直接终态释放时段')
  }

  {
    // 草稿丢弃 → withdrawn 终态（2026-11-12 补充：覆盖加班草稿只能重提或丢弃的场景）
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{ id: 502, workflow_version: 4, employee_id: 5, status: 'draft', submitted_by: 42, request_type: 'overtime', batch_id: null }], []]
        }
        return [[], []]
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '502' }, body: {} }
    const res = createResponse()
    let thrown = null
    try {
      await controller.withdrawRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, '草稿应可丢弃: ' + (thrown && thrown.message))
    const upd = executeCalls.find((call) => /UPDATE attendance_requests/.test(call.sql) && /status = 'withdrawn'/.test(call.sql))
    assert.ok(upd, '草稿撤回应落 withdrawn 终态')
    // 草稿无待审步骤，不应有 skipped 标记与通知
    assert.equal(executeCalls.some((call) => /'skipped'/.test(call.sql)), false)
    assert.equal(executeCalls.some((call) => /attendance_email_notifications/.test(call.sql)), false)
  }

  {
    // 驳回 → 回 draft（不再终态 rejected）+ 驳回原因保留 + 其余待审步骤 skipped
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 503, workflow_version: 4, employee_id: 5,
            applicant_role: 'engineer',
            delegate_employee_id: 9, request_type: 'leave', leave_type: 'annual',
            start_at: `${todayStamp} 09:00`, end_at: `${todayStamp} 18:00`,
            status: 'pending_approval', submitted_by: 42, submit_count: 1,
            employee_name: '申请人', applicant_email: 'a@example.test',
          }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 902, request_id: 503, step_type: 'role', step_order: 2, assignee_employee_id: null, assignee_role: 'engineering_supervisor', status: 'pending', assignee_user_id: null }], []]
        }
        return [[], []]
      },
    })
    // 审批人是工程主管角色
    const req = { user: { id: 88, role: 'engineering_supervisor' }, params: { id: '503' }, body: { reason: '时段与实际不符' } }
    const res = createResponse()
    let thrown = null
    try {
      await controller.rejectRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, '驳回不应报错: ' + (thrown && thrown.message))
    const upd = executeCalls.find((call) => /UPDATE attendance_requests/.test(call.sql) && /status = :targetStatus/.test(call.sql))
    assert.ok(upd, '驳回应更新申请状态')
    assert.equal(upd.params.targetStatus, 'draft', '请假驳回应回到草稿')
    assert.equal(upd.params.reason, '时段与实际不符')
    const skip = executeCalls.find((call) => /UPDATE attendance_request_approvals/.test(call.sql) && /'skipped'/.test(call.sql))
    assert.ok(skip, '其余待审步骤应标 skipped')
  }

  {
    // 加班驳回（2026-12-25 佬实测修复）：直接终态 rejected 释放工单时段，不回 draft 占坑
    const executeCalls = []
    const { controller } = await loadController({
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 505, workflow_version: 4, employee_id: 5,
            applicant_role: 'engineer',
            delegate_employee_id: null, request_type: 'overtime', overtime_kind: 'work', overtime_result: 'comp_time',
            start_at: `${todayStamp} 18:00`, end_at: `${todayStamp} 20:00`,
            status: 'pending_approval', submitted_by: 42, submit_count: 1,
            employee_name: '申请人', applicant_email: 'a@example.test',
          }], []]
        }
        if (/FROM attendance_request_approvals/.test(sql) && /a\.status = 'pending'/.test(sql)) {
          return [[{ id: 904, request_id: 505, step_type: 'role', step_order: 1, assignee_employee_id: null, assignee_role: 'engineering_supervisor', status: 'pending', assignee_user_id: null }], []]
        }
        return [[], []]
      },
    })
    const req = { user: { id: 88, role: 'engineering_supervisor' }, params: { id: '505' }, body: { reason: '时段不对' } }
    const res = createResponse()
    let thrown = null
    try {
      await controller.rejectRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, '驳回不应报错: ' + (thrown && thrown.message))
    const upd = executeCalls.find((call) => /UPDATE attendance_requests/.test(call.sql) && /status = :targetStatus/.test(call.sql))
    assert.ok(upd, '驳回应更新申请状态')
    assert.equal(upd.params.targetStatus, 'rejected', '加班驳回应直接终态释放时段')
  }

  {
    // 编辑重提全流程：update（改时段/代理人）→ draft → submit → 步骤重新生成 + 轮次 c2
    const executeCalls = []
    const { controller } = await loadController({
      queryHandler: async (sql, params = {}) => {
        if (/SELECT \* FROM attendance_requests WHERE id = :id/.test(sql)) {
          return [{
            id: 504, workflow_version: 4, employee_id: 5,
            delegate_employee_id: 9, request_type: 'leave', leave_type: 'annual',
            status: 'withdrawn', submitted_by: 42, submit_count: 1,
          }]
        }
        return undefined
      },
      connectionExecute: async (sql, params = {}) => {
        executeCalls.push({ sql, params })
        if (/FROM attendance_requests r/.test(sql) && /FOR UPDATE/.test(sql)) {
          return [[{
            id: 504, workflow_version: 4, employee_id: 5,
            applicant_role: 'engineer',
            delegate_employee_id: 9, request_type: 'leave', leave_type: 'annual',
            working_days: 3,
            start_at: `${todayStamp} 09:00`, end_at: `${todayStamp} 18:00`,
            status: 'draft', submitted_by: 42, submit_count: 1,
            employee_name: '申请人', applicant_email: 'a@example.test',
          }], []]
        }
        if (/FROM files/.test(sql)) return [[{ proof_count: 0 }], []]
        if (/FROM users/.test(sql) && /role IN \(:approverRole/.test(sql)) {
          return [[
            { role: 'engineering_supervisor', user_count: 1 },
            { role: 'administrative_supervisor', user_count: 1 },
            { role: 'operations_director', user_count: 1 },
          ], []]
        }
        if (/FROM users/.test(sql) && /role = :role/.test(sql)) {
          return [[{ id: 88, name: '工程主管甲', email: 'sup@example.test' }], []]
        }
        return [[], []]
      },
    })
    // 1) 修改（已撤回条目可编辑）
    const updateReq = {
      user: { id: 42, role: 'engineer' },
      params: { id: '504' },
      body: {
        requestType: 'leave', leaveType: 'annual', delegateEmployeeId: 9,
        startAt: '2026-07-10T09:00', endAt: '2026-07-14T18:00', hours: 40,
      },
    }
    const updateRes = createResponse()
    let thrown = null
    try {
      await controller.updateRequest(updateReq, updateRes)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, '已撤回条目应可修改: ' + (thrown && thrown.message))
    assert.equal(updateRes.body.status, 'draft')
    // 2) 重新提交
    const submitReq = { user: { id: 42, role: 'engineer' }, params: { id: '504' }, body: {} }
    const submitRes = createResponse()
    thrown = null
    try {
      await controller.submitRequest(submitReq, submitRes)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown, null, '重提不应报错: ' + (thrown && thrown.message))
    assert.equal(submitRes.body.ok, true)
    // 轮次累加到 2
    const cycleUpd = executeCalls.find((call) => /UPDATE attendance_requests/.test(call.sql) && /submit_count = :cycle/.test(call.sql))
    assert.ok(cycleUpd)
    assert.equal(cycleUpd.params.cycle, 2)
    // 审批步骤重新生成（第一步为代理人确认）
    const stepInserts = executeCalls.filter((call) => /INSERT INTO attendance_request_approvals/.test(call.sql))
    assert.ok(stepInserts.length >= 1, '重提应重新生成审批步骤')
    assert.equal(stepInserts[0].params.stepType, 'delegate')
  }

  {
    // update 越权与非可编辑状态
    const { controller } = await loadController({
      queryHandler: async (sql) => {
        if (/SELECT \* FROM attendance_requests WHERE id = :id/.test(sql)) {
          return [{ id: 505, request_type: 'leave', status: 'pending_approval', submitted_by: 99 }]
        }
        return undefined
      },
    })
    const req = { user: { id: 42, role: 'engineer' }, params: { id: '505' }, body: { requestType: 'leave' } }
    const res = createResponse()
    let thrown = null
    try {
      await controller.updateRequest(req, res)
    } catch (error) {
      thrown = error
    }
    assert.equal(thrown?.status, 403, '非本人修改应 403')
  }

  {
    // 加班窗口（2026-11-12 佬裁决）：近 5 个工作日，含今天
    const { controller } = await loadController()
    // 周三 → 窗口起点为上周三（周三/周二/周一/上周五/上周四 共 5 个工作日）
    const start = controller.overtimeApplyWindowStart(new Date(2026, 10, 11)) // 2026-11-11 周三
    const pad = (n) => String(n).padStart(2, '0')
    const fmt = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
    assert.equal(fmt(start), '2026-11-05') // 11/5 周四（11/11,10,9,6,5 五个工作日）
    // 周六 → 窗口含周五起往前 5 个工作日
    const sat = controller.overtimeApplyWindowStart(new Date(2026, 10, 14)) // 2026-11-14 周六
    assert.equal(fmt(sat), '2026-11-09') // 11/13,12,11,10,9 五个工作日 → 起点 11/9 周一
  }

})().catch((error) => {
  console.error(error)
  process.exit(1)
})
