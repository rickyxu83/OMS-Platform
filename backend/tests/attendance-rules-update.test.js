const assert = require('node:assert/strict')

// 环境门禁（env.js）：tier 纯函数模块也会经 config/db → config/env 加载，须在首次 require 前声明
process.env.NODE_ENV = 'test'
process.env.JWT_SECRET = 'test-secret'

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

function loadControllerWithMocks({ queryHandler, executeHandler }) {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-secret'
  clearBackendModuleCache()

  const queryCalls = []
  const executeCalls = []

  async function query(sql, params = {}) {
    queryCalls.push({ sql, params })
    if (/FROM attendance_schema_migrations/.test(sql)) return [{ migration_key: 'annual_leave_ledger_days_v1' }]
    if (/FROM information_schema\.COLUMNS/i.test(sql) || /FROM INFORMATION_SCHEMA\.COLUMNS/.test(sql)) {
      return [
        { columnName: 'batch_id' },
        { columnName: 'last_reminded_at' },
        { columnName: 'last_auto_reminded_at' },
        { columnName: 'day_type' },
        { columnName: 'annual_leave_entitled' },
        { columnName: 'annual_leave_entitled_effective_date' },
        { columnName: 'annual_leave_entitled_note' },
        { columnName: 'annual_leave_carryover_mode' },
        { columnName: 'annual_leave_carryover_effective_date' },
        { columnName: 'annual_leave_carryover_note' },
        { columnName: 'settlement_year' },
        { columnName: 'scheme_code' },
        { columnName: 'plus_per_year' },
        { columnName: 'max_days' },
        { columnName: 'leave_type_label' },
        { columnName: 'leave_reference_days' },
        { columnName: 'leave_policy_note' },
        { columnName: 'submit_count' },
        { columnName: 'withdraw_reason' },
        { columnName: 'workflow_version' },
        { columnName: 'delegate_employee_id' },
        { columnName: 'supervisor_role' },
        { columnName: 'source_type' },
        { columnName: 'source_id' },
        { columnName: 'source_detail' },
        { columnName: 'source_snapshot' },
        { columnName: 'working_days' },
        { columnName: 'overtime_day_type' },
        { columnName: 'overtime_pay_multiplier' },
        { columnName: 'purpose' },
      ]
    }
    if (/FROM INFORMATION_SCHEMA\.STATISTICS/i.test(sql)) {
      return [{ indexName: 'uk_attendance_annual_leave_tiers_scheme_years' }]
    }
    if (/SELECT COUNT\(\*\) AS n, SUM\(plus_per_year IS NOT NULL\)/.test(sql)) {
      return [{ n: SAMPLE_TIERS.length, progressive: 3 }]
    }
    if (/FROM attendance_annual_leave_tiers ORDER BY/.test(sql)) {
      return SAMPLE_TIERS
    }
    if (/FROM attendance_leave_types/.test(sql)) {
      return [{ id: 1, code: 'annual', label: '特休', enabled: 1, requires_proof: 0, include_non_working_days: 0, counts_balance: 1 }]
    }
    if (queryHandler) {
      const custom = await queryHandler(sql, params)
      if (custom !== undefined) return custom
    }
    return []
  }

  const connection = {
    async execute(sql, params = {}) {
      executeCalls.push({ sql, params })
      if (executeHandler) {
        const custom = await executeHandler(sql, params)
        if (custom !== undefined) return custom
      }
      return [[], []]
    },
  }

  installMock(require.resolve('../src/config/db'), {
    query,
    transaction: async (callback) => callback(connection),
  })

  return {
    controller: require('../src/modules/attendance/controller'),
    tiers: require('../src/modules/attendance/annual-leave-tiers'),
    queryCalls,
    executeCalls,
  }
}

;(async () => {
  // ===== 1. 纯函数：需求 1 vintage 作废 + 折算率 + 浮点半天取整 =====
  {
    const tiers = require('../src/modules/attendance/annual-leave-tiers')

    // 徐的算例：25 年 10 天 + 26 年 10 天，未请假，26 年底 20 天 → 先扣 25 年 10 天 → 剩 10 天 × 0.5 = 5 天
    const xu = tiers.calculateVintageCarryover({
      totalBalance: 20,
      priorBalance: 10,
      leaveUsedInYear: 0,
      schemeCode: 'mainland',
    })
    assert.equal(xu.priorExpiredDays, 10)
    assert.equal(xu.remainingDays, 10)
    assert.equal(xu.rate, 0.5)
    assert.equal(xu.resultDays, 5)
    assert.equal(xu.mode, 'normal')

    // FIFO 部分消耗前年：25 年 10 天 + 26 年 10 天，26 年请了 3 天（余额 17 天）→ 前年剩 7 天作废 → 当年 10 天 × 0.5 = 5 天
    const partial = tiers.calculateVintageCarryover({
      totalBalance: 17,
      priorBalance: 10,
      leaveUsedInYear: 3,
      schemeCode: 'mainland',
    })
    assert.equal(partial.priorExpiredDays, 7)
    assert.equal(partial.remainingDays, 10)
    assert.equal(partial.resultDays, 5)

    // FIFO 完全消耗前年：25 年 10 天 + 26 年 10 天，26 年请了 12 天（余额 8 天）→ 前年作废 0 → 8 × 0.5 = 4 天
    const consumedAll = tiers.calculateVintageCarryover({
      totalBalance: 8,
      priorBalance: 10,
      leaveUsedInYear: 12,
      schemeCode: 'mainland',
    })
    assert.equal(consumedAll.priorExpiredDays, 0)
    assert.equal(consumedAll.remainingDays, 8)
    assert.equal(consumedAll.resultDays, 4)

    // 作废冲回不可洗白前年 vintage：请 3 天后作废 3 天 → 净消耗 0 → 前年 10 天仍整笔作废
    const voided = tiers.calculateVintageCarryover({
      totalBalance: 20,
      priorBalance: 10,
      leaveUsedInYear: 3,
      leaveVoidInYear: 3,
      schemeCode: 'mainland',
    })
    assert.equal(voided.priorExpiredDays, 10)
    assert.equal(voided.remainingDays, 10)
    assert.equal(voided.resultDays, 5)

    // 台籍·特批 0.6 折算率 + IEEE-754 精度（2.5 × 0.6 = 1.5 不应被误差截成 1.0）
    const twSpecial = tiers.calculateVintageCarryover({
      totalBalance: 18,
      priorBalance: 5,
      leaveUsedInYear: 2,
      schemeCode: 'taiwan_special',
    })
    assert.equal(twSpecial.priorExpiredDays, 3)
    assert.equal(twSpecial.remainingDays, 15)
    assert.equal(twSpecial.rate, 0.6)
    assert.equal(twSpecial.resultDays, 9)

    assert.equal(tiers.floorHalfDay(2.5 * 0.6), 1.5)
    assert.equal(tiers.floorHalfDay(3.5 * 0.6), 2)
    assert.equal(tiers.floorHalfDay(8.5 * 0.5), 4)

    // 佬 2026-12-25 裁决：非台籍结转 = min(当年剩余, 当年额度×0.5)（以额度一半为封顶基准）
    // 算例：当年 15 天额度、年终剩 7 天 → 7 ≤ 7.5 不再打折，全结 7 天（旧口径会错算成 3.5）
    const capUnder = tiers.calculateVintageCarryover({
      totalBalance: 7,
      priorBalance: 0,
      leaveUsedInYear: 8,
      schemeCode: 'mainland',
      entitledDays: 15,
    })
    assert.equal(capUnder.remainingDays, 7)
    assert.equal(capUnder.resultDays, 7)

    // 超过基准仍封顶：当年 15 天额度、剩 10 天 → 结 7.5
    const capOver = tiers.calculateVintageCarryover({
      totalBalance: 10,
      priorBalance: 0,
      leaveUsedInYear: 5,
      schemeCode: 'mainland',
      entitledDays: 15,
    })
    assert.equal(capOver.remainingDays, 10)
    assert.equal(capOver.resultDays, 7.5)

    // 台籍不动：给 entitledDays 也仍按旧口径 剩余×0.6
    const twUntouched = tiers.calculateVintageCarryover({
      totalBalance: 15,
      priorBalance: 0,
      schemeCode: 'taiwan_special',
      entitledDays: 15,
    })
    assert.equal(twUntouched.remainingDays, 15)
    assert.equal(twUntouched.resultDays, 9)

    // entitledDays 缺失（兼容旧调用）回退旧口径 剩余×0.5
    const legacy = tiers.calculateVintageCarryover({
      totalBalance: 10,
      priorBalance: 0,
      leaveUsedInYear: 5,
      schemeCode: 'mainland',
    })
    assert.equal(legacy.resultDays, 5)

    // 需求 4：清零模式直接归零
    const zeroed = tiers.calculateVintageCarryover({
      totalBalance: 12,
      priorBalance: 4,
      schemeCode: 'mainland',
      carryoverMode: 'zero',
    })
    assert.equal(zeroed.mode, 'zero')
    assert.equal(zeroed.resultDays, 0)
    assert.equal(zeroed.rate, 0)

    // 需求 4：无特休权益跳过
    const noEnt = tiers.calculateVintageCarryover({
      totalBalance: 5,
      schemeCode: 'mainland',
      entitled: false,
    })
    assert.equal(noEnt.mode, 'no_entitlement')
    assert.equal(noEnt.resultDays, 0)
  }

  // ===== 2. 纯函数：需求 4 生效日期与需求 2 次年跨档计算 =====
  {
    const tiers = require('../src/modules/attendance/annual-leave-tiers')

    assert.equal(tiers.isAnnualLeaveEntitledOn({ annual_leave_entitled: 1 }, '2026-12-05'), true)
    assert.equal(tiers.isAnnualLeaveEntitledOn({ annual_leave_entitled: 0, annual_leave_entitled_effective_date: null }, '2026-12-05'), false)
    assert.equal(tiers.isAnnualLeaveEntitledOn({ annual_leave_entitled: 0, annual_leave_entitled_effective_date: '2027-01-01' }, '2026-12-31'), true)
    assert.equal(tiers.isAnnualLeaveEntitledOn({ annual_leave_entitled: 0, annual_leave_entitled_effective_date: '2027-01-01' }, '2027-01-01'), false)

    assert.equal(tiers.effectiveCarryoverModeOn({ annual_leave_carryover_mode: 'normal' }, '2026-12-31'), 'normal')
    assert.equal(tiers.effectiveCarryoverModeOn({ annual_leave_carryover_mode: 'zero', annual_leave_carryover_effective_date: null }, '2026-12-31'), 'zero')
    assert.equal(tiers.effectiveCarryoverModeOn({ annual_leave_carryover_mode: 'zero', annual_leave_carryover_effective_date: '2027-01-01' }, '2026-12-31'), 'normal')
    assert.equal(tiers.effectiveCarryoverModeOn({ annual_leave_carryover_mode: 'zero', annual_leave_carryover_effective_date: '2026-12-31' }, '2026-12-31'), 'zero')

    // 跨档：2023-03-15 入职陆籍，2026 满2年(5天) → 2027 满3年(7天) +2天
    const up1 = tiers.calculateNextYearTierUpgrade({
      hireDate: '2023-03-15',
      schemeCode: 'mainland',
      tiers: SAMPLE_TIERS,
      year: 2026,
    })
    assert.deepEqual(up1, {
      effectiveDate: '2027-01-01',
      currentTierYears: 2,
      currentDays: 5,
      nextTierYears: 3,
      nextDays: 7,
      deltaDays: 2,
      schemeCode: 'mainland',
      schemeLabel: '陆籍',
      skippedNoEntitlement: false,
    })

    // 跨档：2025-03-01 入职陆籍，2026 满0年(0天) → 2027 满1年(5天) +5天
    const up2 = tiers.calculateNextYearTierUpgrade({
      hireDate: '2025-03-01',
      schemeCode: 'mainland',
      tiers: SAMPLE_TIERS,
      year: 2026,
    })
    assert.equal(up2.currentDays, 0)
    assert.equal(up2.nextDays, 5)
    assert.equal(up2.deltaDays, 5)

    // 已离职（2026-11-30）不出现在 2027 跨档名单
    const resigned = tiers.calculateNextYearTierUpgrade({
      hireDate: '2023-03-15',
      leaveDate: '2026-11-30',
      schemeCode: 'mainland',
      tiers: SAMPLE_TIERS,
      year: 2026,
    })
    assert.equal(resigned, null)

    // 无特休权益标记 skippedNoEntitlement=true
    const skipped = tiers.calculateNextYearTierUpgrade({
      hireDate: '2023-03-15',
      schemeCode: 'mainland',
      tiers: SAMPLE_TIERS,
      year: 2026,
      entitledNextYear: false,
    })
    assert.equal(skipped.skippedNoEntitlement, true)
  }

  // ===== 3. 控制器：runAnnualLeaveCarryover（需求 1 + 需求 4 联测） =====
  {
    const inserted = []
    const { controller } = loadControllerWithMocks({
      executeHandler(sql, params) {
        if (/SELECT COUNT\(\*\) AS n[\s\S]*FROM attendance_balance_ledger/.test(sql)) {
          return [[{ n: 0 }], []]
        }
        if (/FROM attendance_employee_profiles p/.test(sql)) {
          return [[
            // 员工 1：徐的算例（25年 10天 + 26年 10天 = 20天 → 应作废 10 天 + 折算扣 5 天 → 剩 5 天）
            {
              employee_id: 1, employee_name: '测试正常员工', annual_leave_rule: 'mainland',
              annual_leave_entitled: 1, annual_leave_entitled_effective_date: null, annual_leave_entitled_note: null,
              annual_leave_carryover_mode: 'normal', annual_leave_carryover_effective_date: null, annual_leave_carryover_note: null,
            },
            // 员工 2：特休权益 = 无（应跳过）
            {
              employee_id: 2, employee_name: '测试无特休', annual_leave_rule: 'mainland',
              annual_leave_entitled: 0, annual_leave_entitled_effective_date: null, annual_leave_entitled_note: '特殊雇佣约定',
              annual_leave_carryover_mode: 'normal', annual_leave_carryover_effective_date: null, annual_leave_carryover_note: null,
            },
            // 员工 3：年末结转 = 清零（应整笔清零 -8 天）
            {
              employee_id: 3, employee_name: '测试清零员工', annual_leave_rule: 'mainland',
              annual_leave_entitled: 1, annual_leave_entitled_effective_date: null, annual_leave_entitled_note: null,
              annual_leave_carryover_mode: 'zero', annual_leave_carryover_effective_date: '2026-12-31', annual_leave_carryover_note: '居家办公',
            },
          ], []]
        }
        if (/FROM attendance_balance_ledger[\s\S]*GROUP BY employee_id/.test(sql)) {
          return [[
            { employee_id: 1, total_balance: 20, current_balance: 20, prior_balance: 10, leave_used_in_year: 0, leave_void_in_year: 0, other_deduct_in_year: 0, settled_count: 0 },
            { employee_id: 2, total_balance: 10, current_balance: 10, prior_balance: 0, leave_used_in_year: 0, leave_void_in_year: 0, other_deduct_in_year: 0, settled_count: 0 },
            { employee_id: 3, total_balance: 8, current_balance: 8, prior_balance: 2, leave_used_in_year: 0, leave_void_in_year: 0, other_deduct_in_year: 0, settled_count: 0 },
          ], []]
        }
        if (/INSERT INTO attendance_balance_ledger/.test(sql)) {
          inserted.push({ sql, params })
          return [{ insertId: inserted.length }, []]
        }
        return undefined
      },
    })

    const result = await controller.runAnnualLeaveCarryover(2026)
    assert.equal(result.skipped, false)
    assert.equal(result.count, 2)
    assert.equal(result.expiredCount, 1)
    assert.equal(result.carryoverCount, 1)
    assert.equal(result.zeroedCount, 1)
    assert.equal(inserted.length, 3)

    // 员工 1：先 vintage_expire -10，再 year_end_carryover -5
    assert.equal(inserted[0].params.employeeId, 1)
    assert.equal(inserted[0].params.delta, -10)
    assert.equal(inserted[0].params.settlementYear, 2026)
    assert.match(inserted[0].sql, /'vintage_expire'/)

    assert.equal(inserted[1].params.employeeId, 1)
    assert.equal(inserted[1].params.delta, -5)
    assert.equal(inserted[1].params.settlementYear, 2026)
    assert.match(inserted[1].sql, /'year_end_carryover'/)

    // 员工 2：无特休权益，完全不入账
    assert.equal(inserted.some((row) => row.params.employeeId === 2), false)

    // 员工 3：清零 -8，备注包含居家办公
    assert.equal(inserted[2].params.employeeId, 3)
    assert.equal(inserted[2].params.delta, -8)
    assert.match(inserted[2].params.note, /清零 8 天 → 0 天/)
    assert.match(inserted[2].params.note, /居家办公/)
  }

  // ===== 4. 控制器：runAnnualLeaveGrant & runAnnualLeaveTierUpgradeCheck（需求 2 + 需求 4） =====
  {
    const inserted = []
    const { controller } = loadControllerWithMocks({
      executeHandler(sql, params) {
        if (/FROM attendance_employee_profiles p/.test(sql)) {
          return [[
            // 员工 10：2023-03-15 入职陆籍，2027 跨档满 3 年 → 7 天（未发放）
            { employee_id: 10, employee_name: '跨档员工', hire_date: '2023-03-15', leave_date: null, annual_leave_rule: 'mainland', annual_leave_entitled: 1, annual_leave_entitled_effective_date: null },
            // 员工 11：2021-10-08 入职陆籍，2027 应发 10 天，但此前 2027 已发 7 天 → 应补差 +3 天
            { employee_id: 11, employee_name: '补差员工', hire_date: '2021-10-08', leave_date: null, annual_leave_rule: 'mainland', annual_leave_entitled: 1, annual_leave_entitled_effective_date: null },
            // 员工 12：特休权益 = 无 → 应跳过
            { employee_id: 12, employee_name: '无权益员工', hire_date: '2020-01-01', leave_date: null, annual_leave_rule: 'mainland', annual_leave_entitled: 0, annual_leave_entitled_effective_date: null },
          ], []]
        }
        if (/FROM attendance_balance_ledger[\s\S]*settlement_year = :year/.test(sql)) {
          return [[
            { employee_id: 11, granted_days: 7, annual_grant_count: 1 },
          ], []]
        }
        if (/INSERT INTO attendance_balance_ledger/.test(sql)) {
          inserted.push({ sql, params })
          return [{ insertId: inserted.length }, []]
        }
        return undefined
      },
    })

    // 4a. upgradeOnly 模式（日常 tick）：只给已有 annual_grant 的员工 11 补差 +3，不给未发过的员工 10 发全额
    const upOnly = await controller.runAnnualLeaveTierUpgradeCheck(2027)
    assert.equal(upOnly.grantedCount, 0)
    assert.equal(upOnly.upgradedCount, 1)
    assert.equal(inserted.length, 1)
    assert.equal(inserted[0].params.employeeId, 11)
    assert.equal(inserted[0].params.delta, 3)
    assert.match(inserted[0].sql, /'tier_upgrade'/)
    assert.match(inserted[0].params.note, /补差 \+3 天/)

    // 4b. 完整年度发放模式（1月1日）：员工 10 发 7 天并标注跨档升级（5→7），员工 12 跳过
    inserted.length = 0
    const full = await controller.runAnnualLeaveGrant(2027)
    assert.equal(full.grantedCount, 1)
    assert.equal(full.upgradedCount, 1)
    assert.equal(full.skippedCount, 1)
    const emp10 = inserted.find((row) => row.params.employeeId === 10)
    assert.ok(emp10)
    assert.equal(emp10.params.delta, 7)
    assert.match(emp10.sql, /'annual_grant'/)
    assert.match(emp10.params.note, /跨档升级/)
    assert.equal(inserted.some((row) => row.params.employeeId === 12), false)
  }

  // ===== 5. 控制器：无特休权益员工禁止创建特休申请（需求 4 门禁） =====
  {
    const { controller } = loadControllerWithMocks({
      queryHandler(sql) {
        if (/FROM attendance_employee_profiles p[\s\S]*p\.user_id = :userId/.test(sql)) {
          return [{
            id: 20, user_id: 20, employee_name: '无特休员工', attendance_enabled: 1,
            annual_leave_entitled: 0, annual_leave_entitled_effective_date: null,
          }]
        }
        if (/FROM attendance_employee_profiles p[\s\S]*p\.id = :employeeId/.test(sql)) {
          return [{ id: 21, user_id: 21, employee_name: '代理人', attendance_enabled: 1, user_role: 'engineer' }]
        }
        return undefined
      },
    })

    let caught = null
    try {
      await controller.createRequest(
        {
          user: { id: 20, role: 'engineer' },
          body: {
            requestType: 'leave',
            leaveType: 'annual',
            delegateEmployeeId: 21,
            startAt: '2026-12-10 09:00:00',
            endAt: '2026-12-10 18:00:00',
            hours: 8,
          },
        },
        createResponse(),
      )
    } catch (error) {
      caught = error
    }
    assert.ok(caught, '无特休权益员工创建特休申请应被拒绝')
    assert.equal(caught.status, 400)
    assert.match(caught.message, /无特休权益/)
  }

  // ===== 5b. 控制器：特休权益生效日期在未来时，生效日前仍允许申请；生效日及之后拒绝 =====
  {
    const { controller } = loadControllerWithMocks({
      queryHandler(sql) {
        if (/FROM attendance_employee_profiles p[\s\S]*p\.user_id = :userId/.test(sql)) {
          return [{
            id: 22, user_id: 22, employee_name: '未来生效无特休', attendance_enabled: 1,
            annual_leave_entitled: 0, annual_leave_entitled_effective_date: '2027-01-01',
          }]
        }
        if (/FROM attendance_employee_profiles p[\s\S]*p\.id = :employeeId/.test(sql)) {
          return [{ id: 21, user_id: 21, employee_name: '代理人', attendance_enabled: 1, user_role: 'engineer' }]
        }
        if (/COALESCE\(SUM\(delta_hours\), 0\)/.test(sql)) return [{ balance_hours: 10 }]
        if (/INSERT INTO attendance_requests/.test(sql)) return { insertId: 901 }
        return undefined
      },
    })

    // 请假开始日在 2027-01-04（已到生效日）应拒绝
    let caught = null
    try {
      await controller.createRequest(
        {
          user: { id: 22, role: 'engineer' },
          body: {
            requestType: 'leave',
            leaveType: 'annual',
            delegateEmployeeId: 21,
            startAt: '2027-01-04 09:00:00',
            endAt: '2027-01-04 18:00:00',
            hours: 8,
          },
        },
        createResponse(),
      )
    } catch (error) {
      caught = error
    }
    assert.ok(caught)
    assert.match(caught.message, /无特休权益/)

    // 请假开始日在 2026-12-10（尚未到生效日）应放行
    const okRes = createResponse()
    await controller.createRequest(
      {
        user: { id: 22, role: 'engineer' },
        body: {
          requestType: 'leave',
          leaveType: 'annual',
          delegateEmployeeId: 21,
          startAt: '2026-12-10 09:00:00',
          endAt: '2026-12-10 18:00:00',
          hours: 8,
        },
      },
      okRes,
    )
    assert.equal(okRes.statusCode, 201)
    assert.equal(okRes.body.id, 901)
  }

  // ===== 6. 控制器：updateEmployee 写入参与假勤与特休特殊规则，且未传字段保持原值（需求 3 + 需求 4） =====
  {
    const { controller, queryCalls } = loadControllerWithMocks({
      queryHandler(sql) {
        if (/SELECT id FROM attendance_employee_profiles WHERE id = :id/.test(sql)) {
          return [{ id: 2 }]
        }
        return undefined
      },
    })

    const res = createResponse()
    await controller.updateEmployee(
      {
        user: { id: 1, role: 'admin' },
        params: { id: '2' },
        body: {
          employeeName: '林智强',
          nationality: 'mainland',
          annualLeaveRule: 'mainland',
          attendanceEnabled: false,
          annualLeaveEntitled: false,
          annualLeaveEntitledEffectiveDate: '2027-01-01',
          annualLeaveEntitledNote: '测试备注',
          annualLeaveCarryoverMode: 'zero',
          annualLeaveCarryoverEffectiveDate: '2026-12-31',
          annualLeaveCarryoverNote: '居家办公',
        },
      },
      res,
    )
    assert.deepEqual(res.body, { ok: true })
    const updateCall = queryCalls.find((call) => /UPDATE attendance_employee_profiles/.test(call.sql))
    assert.ok(updateCall)
    assert.equal(updateCall.params.attendanceEnabled, 0)
    assert.equal(updateCall.params.hasEntitled, 1)
    assert.equal(updateCall.params.annualLeaveEntitled, 0)
    assert.equal(updateCall.params.annualLeaveEntitledEffectiveDate, '2027-01-01')
    assert.equal(updateCall.params.annualLeaveCarryoverMode, 'zero')
    assert.equal(updateCall.params.annualLeaveCarryoverNote, '居家办公')
    assert.equal(updateCall.params.hasHireDate, 0, '未传 hireDate 时不应覆盖原值')
  }

  console.log('attendance-rules-update.test.js: all assertions passed')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
