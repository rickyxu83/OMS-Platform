const { query, transaction } = require('../../config/db')
const { randomUUID } = require('node:crypto')
const { badRequest, forbidden, notFound } = require('../../utils/http-error')
const { hasAnyPermission, hasPermission } = require('../../permissions/store')
const {
  ALL_ROLES,
  ROLE_LABELS,
  ATTENDANCE_APPLICANT_ROLES,
  ATTENDANCE_NON_APPLICANT_ROLES,
} = require('../../permissions/catalog')
const { ensureFilePurposeColumn } = require('../files/controller')
const {
  ensureAttendanceEmailNotificationsTable,
  enqueueAttendanceEmailNotification,
  queueSubmittedLeaveNotifications,
  queueNextApprovalNotification,
  queueRejectedLeaveNotification,
  queueCompletedLeaveNotification,
  queueReminderNotification,
  queueWithdrawnLeaveNotification,
  queueObserverNotification,
} = require('../../services/attendance-notifications')
const { isTriplePayDate, triplePayDatesInRange } = require('./triple-pay-days')
const {
  buildApprovalSteps,
  calculateWorkingLeaveRange,
  requestStatusForStep,
} = require('./workflow')
const {
  ensureLeaveTypeSchema,
  leaveTypeMap,
  listLeaveTypeRows,
  leaveQuotaUsageYtd,
  payload: leaveTypePayload,
  createLeaveType,
  updateLeaveType,
  deleteLeaveType,
  referencedCounts,
} = require('./leave-types')
const {
  SCHEMES,
  schemeOf,
  schemeLabelOf,
  normalizeDateKey,
  isAnnualLeaveEntitledOn,
  effectiveCarryoverModeOn,
  ensureAnnualLeaveTierSchema,
  listTierRows,
  tierPayload,
  tierYearsOf,
  suggestedDaysOf,
  annualEntitledDaysOf,
  replaceTiers,
  decorateAnnualLeaveSuggestion,
  calculateVintageCarryover,
  carryoverPreviewOf,
  calculateNextYearTierUpgrade,
  quarterOfMonth,
  quarterRange,
  compExpiryOf,
} = require('./annual-leave-tiers')

const requestTypes = new Set(['leave', 'overtime', 'comp_time'])
// 假别再枚举已表驱动（attendance_leave_types，spec 004），不再写死 Set
const overtimeKinds = new Set(['travel', 'work'])
const overtimeResults = new Set(['comp_time', 'pay'])
const finalStatuses = new Set(['approved', 'rejected', 'withdrawn', 'voided'])
const leaveConflictStatuses = Object.freeze([
  'pending_delegate',
  'pending_approval',
  'pending_supervisor',
  'pending_hr',
  'pending_vp',
  'pending_admin',
  'approved',
])
const leaveConflictStatusSql = leaveConflictStatuses.map((status) => "'" + status + "'").join(', ')
const roleSet = new Set(ALL_ROLES)
const attendanceApplicantRoleSet = new Set(ATTENDANCE_APPLICANT_ROLES)
// 代理人规则（2026-11-06 佬裁决）：
// - 司机不需要代理人，请假/调休直接进审批链
// - 工程师的代理人只能选工程师/工程主管；销售同理（销售/销售主管）
const DELEGATE_EXEMPT_ROLES = new Set(['driver'])
// 仅调休不付加班费的人员名单（佬 2026-12-25 裁决：陈炫辅 sf.chen 加班只能转调休，不能申请加班费）。
// 按 username 精确匹配；后端在创建/编辑/工单加班三个入口统一拦截 overtimeResult='pay'，前端据 /attendance/me 标志禁用选项。
const OVERTIME_COMP_TIME_ONLY_USERNAMES = new Set(['sf.chen@starkgrp.com'])

function isOvertimeCompTimeOnly(user) {
  return OVERTIME_COMP_TIME_ONLY_USERNAMES.has(String(user?.username || '').trim().toLowerCase())
}

function assertOvertimeResultAllowedForUser(user, overtimeResult) {
  if (overtimeResult === 'pay' && isOvertimeCompTimeOnly(user)) {
    throw badRequest('你的加班申请只能转调休，不能申请加班费')
  }
}
const DELEGATE_ROLE_SCOPE = Object.freeze({
  engineer: Object.freeze(['engineer', 'engineering_supervisor']),
  sales: Object.freeze(['sales', 'sales_supervisor']),
})

const defaultSupervisorRoleRules = Object.freeze({
  assistant: 'operations_director',
  engineering_supervisor: 'operations_director',
  administrative_supervisor: 'admin',
  sales_supervisor: 'operations_director',
  sales: 'sales_supervisor',
  engineer: 'engineering_supervisor',
  finance: 'operations_director',
  import_export: 'operations_director',
})
let schemaReadyPromise = null

const WORK_HOURS_PER_DAY = 8
// 加班付费统一按申请时长计（1 倍）。三倍折算已取消（2026-08-21）：系统不做 300% 折算，
// 由行政线下按法定节假日自行计算，仅以 isTriplePay 角标提示审批与财务。
const DEFAULT_PAY_MULTIPLIER = 1
const { BUILTIN_LEGAL_HOLIDAYS } = require('./legal-holidays-data')
const { fetchYearHolidays } = require('./holiday-sync')
const legalHolidayCache = new Map()
const makeupWorkdayCache = new Set()

// 加班申请窗口（2026-11-12 佬裁决）：仅可申请当前日期往前 5 个工作日内的加班，
// 候选列表同步只显示窗口内工单，替代按人忽略候选的功能。
function overtimeApplyWindowStart(now = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  const cursor = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  let count = 0
  // 含今天在内往前数 5 个工作日（今天不是工作日则不计入，继续往前）
  while (count < 5) {
    const day = `${cursor.getFullYear()}-${pad(cursor.getMonth() + 1)}-${pad(cursor.getDate())}`
    const dow = cursor.getDay()
    const isWorkday = (!legalHolidayCache.has(day) && dow !== 0 && dow !== 6) || makeupWorkdayCache.has(day)
    if (isWorkday) count += 1
    if (count >= 5) break
    cursor.setDate(cursor.getDate() - 1)
  }
  return cursor
}

function overtimeServiceAtInWindow(serviceAt, now = new Date()) {
  const value = serviceAt instanceof Date ? serviceAt : new Date(String(serviceAt || '').replace(' ', 'T'))
  if (!Number.isFinite(value.getTime())) return false
  return value >= overtimeApplyWindowStart(now)
}
const holidaySources = new Set(['builtin', 'manual', 'auto'])
const holidayDayTypes = new Set(['legal_holiday', 'makeup_workday'])

function activeLeaveOverlapCondition(alias = 'r') {
  return [
    alias + ".request_type = 'leave'",
    alias + '.status IN (' + leaveConflictStatusSql + ')',
    alias + '.start_at < :endAt',
    alias + '.end_at > :startAt',
  ].join(' AND ')
}

async function findConflictingLeave(executeRows, { employeeId, startAt, endAt }) {
  const rows = await executeRows(
    [
      'SELECT r.id',
      'FROM attendance_requests r',
      'WHERE r.employee_id = :employeeId',
      '  AND ' + activeLeaveOverlapCondition('r'),
      'LIMIT 1',
    ].join('\n'),
    { employeeId, startAt, endAt },
  )
  return rows[0] || null
}

function text(value) {
  return String(value ?? '').trim()
}

function nullableText(value) {
  const normalized = text(value)
  return normalized || null
}

function normalizeHolidayDate(value) {
  const normalized = text(value).replace('T', ' ').slice(0, 10)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(normalized)) throw badRequest('节假日日期格式不正确')
  return normalized
}

function normalizeHolidayYear(value) {
  const normalized = text(value)
  if (!normalized) return ''
  if (!/^\d{4}$/.test(normalized)) throw badRequest('节假日年份格式不正确')
  return normalized
}

function positiveNumber(value, label) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) throw badRequest(`${label}必须大于 0`)
  return Math.round(number * 100) / 100
}

function roundBalance(value) {
  return Math.round(Number(value) * 100) / 100
}

function annualLeaveDaysFromHours(hours) {
  return roundBalance(Number(hours || 0) / WORK_HOURS_PER_DAY)
}

function assertHalfUnit(value, label) {
  if (Math.abs(Number(value) * 2 - Math.round(Number(value) * 2)) > 0.0001) {
    throw badRequest(`${label}必须以 0.5 为单位`)
  }
}

function assertWholeHour(value, label) {
  if (Math.abs(Number(value) - Math.round(Number(value))) > 0.0001) throw badRequest(`${label}必须以整小时为单位`)
}

// 调休午休窗口（产品裁决 2026-08-28）：12:00-13:00 不计入调休时长，8 小时 = 一天
const COMP_LUNCH_START_MINUTES = 12 * 60
const COMP_LUNCH_END_MINUTES = 13 * 60

function lunchWindowsCrossed(start, end) {
  // [start, end) 覆盖的 12:00-13:00 午休窗口数量（每个自然日最多一个）
  let count = 0
  const startDay = new Date(start.getFullYear(), start.getMonth(), start.getDate()).getTime()
  const lastDay = new Date(end.getFullYear(), end.getMonth(), end.getDate()).getTime()
  for (let day = startDay; day <= lastDay; day += 86400000) {
    const d = new Date(day)
    const lunchStart = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 12, 0, 0)
    const lunchEnd = new Date(d.getFullYear(), d.getMonth(), d.getDate(), 13, 0, 0)
    if (end > lunchStart && start < lunchEnd) count += 1
  }
  return count
}

// 调休结束时间推算：起止跨度自动补偿被覆盖的午休窗口（每窗 +1h，跨天多窗迭代收敛）
function compTimeEndAt(startAt, hours) {
  const start = new Date(String(startAt).replace(' ', 'T'))
  if (!Number.isFinite(start.getTime())) throw badRequest('调休开始时间格式不正确')
  const startMinutes = start.getHours() * 60 + start.getMinutes()
  if (startMinutes >= COMP_LUNCH_START_MINUTES && startMinutes < COMP_LUNCH_END_MINUTES) {
    throw badRequest('调休开始时间不能在 12:00-13:00 午休时段内')
  }
  let end = new Date(start.getTime() + Number(hours) * 3600000)
  for (let i = 0; i < 3; i += 1) {
    const extra = lunchWindowsCrossed(start, end)
    const next = new Date(start.getTime() + (Number(hours) + extra) * 3600000)
    if (next.getTime() === end.getTime()) break
    end = next
  }
  const local = new Date(end.getTime() - end.getTimezoneOffset() * 60000)
  return `${local.toISOString().slice(0, 16).replace('T', ' ')}:00`
}

function assertTimeRange(startAt, endAt) {
  const startTime = Date.parse(startAt.replace(' ', 'T'))
  const endTime = Date.parse(endAt.replace(' ', 'T'))
  if (!Number.isFinite(startTime) || !Number.isFinite(endTime)) throw badRequest('开始或结束时间格式不正确')
  if (endTime <= startTime) throw badRequest('结束时间必须晚于开始时间')
  const start = new Date(startTime)
  const end = new Date(endTime)
  if (start.getMinutes() || start.getSeconds() || end.getMinutes() || end.getSeconds()) {
    throw badRequest('开始和结束时间必须为整点')
  }
}

function leaveSlot(value, boundary) {
  const normalized = text(value).replace('T', ' ')
  const match = normalized.match(/^(\d{4}-\d{2}-\d{2})\s+(\d{2}):(\d{2})(?::(\d{2}))?/)
  if (!match) throw badRequest(boundary === 'start' ? '请假开始时间格式不正确' : '请假结束时间格式不正确')
  const [, date, hour, minute, second = '00'] = match
  if (minute !== '00' || second !== '00') throw badRequest('请假时段必须以整点为单位')
  if (boundary === 'start') {
    if (hour === '09') return { date, half: 0, value: `${date} 09:00:00` }
    if (hour === '14') return { date, half: 1, value: `${date} 14:00:00` }
    throw badRequest('请假开始时段必须是上午或下午')
  }
  if (hour === '14') return { date, half: 0, value: `${date} 14:00:00` }
  if (hour === '18') return { date, half: 1, value: `${date} 18:00:00` }
  throw badRequest('请假结束时段必须是上午或下午')
}

function leaveDateIndex(date) {
  const match = text(date).match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) throw badRequest('请假日期格式不正确')
  const utc = Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Math.floor(utc / 86400000)
}

function normalizeLeaveRange(startAt, endAt, inputHours) {
  const start = leaveSlot(startAt, 'start')
  const end = leaveSlot(endAt, 'end')
  const startIndex = leaveDateIndex(start.date) * 2 + start.half
  const endIndex = leaveDateIndex(end.date) * 2 + end.half
  if (endIndex < startIndex) throw badRequest('请假结束时段不能早于开始时段')
  const hours = (endIndex - startIndex + 1) * 4
  if (Math.abs(hours - Number(inputHours)) > 0.0001) throw badRequest('请假时长必须与开始、结束时段一致')
  return {
    startAt: start.value,
    endAt: end.value,
    hours,
  }
}

function addHoursDateTime(startAt, hours) {
  const start = new Date(String(startAt).replace(' ', 'T'))
  if (!Number.isFinite(start.getTime())) throw badRequest('开始时间格式不正确')
  return formatMysqlDateTime(new Date(start.getTime() + Number(hours) * 3600000))
}

function optionalDate(value) {
  const normalized = text(value)
  return normalized || null
}

function toIsoMinute(value) {
  if (!value) return ''
  return String(value).replace('T', ' ').slice(0, 16)
}

function dateKey(value) {
  if (typeof value === 'string') {
    const match = value.trim().match(/^(\d{4}-\d{2}-\d{2})/)
    if (match) return match[1]
  }
  const date = value instanceof Date ? value : new Date(value)
  if (!Number.isFinite(date.getTime())) return ''
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function shanghaiDateParts(date = new Date()) {
  const shifted = new Date(date.getTime() + 8 * 60 * 60 * 1000)
  return {
    year: shifted.getUTCFullYear(),
    month: shifted.getUTCMonth() + 1,
    day: shifted.getUTCDate(),
  }
}

function shanghaiDateKey(date = new Date()) {
  const { year, month, day } = shanghaiDateParts(date)
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}

function overtimeDayType(startAt) {
  const date = toDate(startAt)
  if (!date) return 'workday'
  const key = dateKey(date)
  if (legalHolidayCache.has(key)) return 'legal_holiday'
  if (makeupWorkdayCache.has(key)) return 'workday'
  if (date.getDay() === 0 || date.getDay() === 6) return 'rest_day'
  return 'workday'
}

function overtimePayMultiplier(dayType, result = '') {
  // dayType 保留入参以兼容调用点；付费加班一律 1 倍，不再按法定节假日乘 3
  return result === 'pay' ? DEFAULT_PAY_MULTIPLIER : null
}

function userDisplayName(user) {
  return text(user?.real_name || user?.realName || user?.username || `用户 #${user?.id || ''}`)
}

async function ensureSchema() {
  if (!schemaReadyPromise) {
    schemaReadyPromise = (async () => {
      await query(
        `CREATE TABLE IF NOT EXISTS attendance_employee_profiles (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          user_id BIGINT UNSIGNED NULL,
          employee_name VARCHAR(100) NOT NULL,
          nationality VARCHAR(32) NOT NULL DEFAULT 'mainland',
          hire_date DATE NULL,
          leave_date DATE NULL,
          supervisor_employee_id BIGINT UNSIGNED NULL,
          attendance_enabled TINYINT(1) NOT NULL DEFAULT 1,
          annual_leave_rule VARCHAR(64) NOT NULL DEFAULT 'mainland',
          annual_leave_entitled TINYINT(1) NOT NULL DEFAULT 1,
          annual_leave_entitled_effective_date DATE NULL,
          annual_leave_entitled_note VARCHAR(255) NULL,
          annual_leave_carryover_mode VARCHAR(32) NOT NULL DEFAULT 'normal',
          annual_leave_carryover_effective_date DATE NULL,
          annual_leave_carryover_note VARCHAR(255) NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uniq_attendance_employee_user (user_id),
          KEY idx_attendance_employee_supervisor (supervisor_employee_id),
          KEY idx_attendance_employee_enabled (attendance_enabled)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_requests (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          workflow_version INT UNSIGNED NOT NULL DEFAULT 1,
          submit_count INT UNSIGNED NOT NULL DEFAULT 0,
          employee_id BIGINT UNSIGNED NOT NULL,
          delegate_employee_id BIGINT UNSIGNED NULL,
          request_type VARCHAR(32) NOT NULL,
          leave_type VARCHAR(32) NULL,
          overtime_kind VARCHAR(32) NULL,
          overtime_result VARCHAR(32) NULL,
          overtime_day_type VARCHAR(32) NULL,
          overtime_pay_multiplier DECIMAL(4,2) NULL,
          supervisor_role VARCHAR(64) NULL,
          source_type VARCHAR(32) NULL,
          source_id BIGINT UNSIGNED NULL,
          source_detail VARCHAR(64) NULL,
          source_snapshot JSON NULL,
          start_at DATETIME NOT NULL,
          end_at DATETIME NOT NULL,
          hours DECIMAL(8,2) NOT NULL,
          working_days DECIMAL(6,2) NULL,
          reason TEXT NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'pending_supervisor',
          submitted_by BIGINT UNSIGNED NOT NULL,
          submitted_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          supervisor_approved_by BIGINT UNSIGNED NULL,
          supervisor_approved_at DATETIME NULL,
          admin_approved_by BIGINT UNSIGNED NULL,
          admin_approved_at DATETIME NULL,
          rejected_by BIGINT UNSIGNED NULL,
          rejected_at DATETIME NULL,
          rejected_reason TEXT NULL,
          withdrawn_by BIGINT UNSIGNED NULL,
          withdrawn_at DATETIME NULL,
          withdraw_reason VARCHAR(500) NULL,
          voided_by BIGINT UNSIGNED NULL,
          voided_at DATETIME NULL,
          void_reason TEXT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_attendance_requests_employee (employee_id),
          KEY idx_attendance_requests_source (source_type, source_id),
          KEY idx_attendance_requests_status (status),
          KEY idx_attendance_requests_type (request_type),
          KEY idx_attendance_requests_start_at (start_at)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_request_approvals (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          request_id BIGINT UNSIGNED NOT NULL,
          step_type VARCHAR(32) NOT NULL,
          step_order INT UNSIGNED NOT NULL,
          assignee_employee_id BIGINT UNSIGNED NULL,
          assignee_role VARCHAR(64) NULL,
          status VARCHAR(32) NOT NULL DEFAULT 'waiting',
          approved_by BIGINT UNSIGNED NULL,
          approved_at DATETIME NULL,
          rejected_by BIGINT UNSIGNED NULL,
          rejected_at DATETIME NULL,
          rejected_reason TEXT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          UNIQUE KEY uniq_attendance_request_step (request_id, step_order),
          KEY idx_attendance_approval_pending (status, step_type),
          KEY idx_attendance_approval_assignee (assignee_employee_id, status),
          KEY idx_attendance_approval_role (assignee_role, status)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_balance_ledger (
          id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
          employee_id BIGINT UNSIGNED NOT NULL,
          request_id BIGINT UNSIGNED NULL,
          balance_type VARCHAR(32) NOT NULL,
          delta_hours DECIMAL(8,2) NOT NULL,
          action VARCHAR(32) NOT NULL,
          settlement_year SMALLINT NULL,
          note TEXT NULL,
          created_by BIGINT UNSIGNED NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (id),
          KEY idx_attendance_ledger_employee (employee_id),
          KEY idx_attendance_ledger_request (request_id),
          KEY idx_attendance_ledger_balance_type (balance_type),
          KEY idx_attendance_balance_settlement (balance_type, action, settlement_year)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_schema_migrations (
          migration_key VARCHAR(100) NOT NULL,
          applied_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          PRIMARY KEY (migration_key)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_supervisor_role_rules (
          applicant_role VARCHAR(64) NOT NULL,
          supervisor_role VARCHAR(64) NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (applicant_role),
          KEY idx_attendance_supervisor_role (supervisor_role)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_approval_role_rule_steps (
          applicant_role VARCHAR(64) NOT NULL,
          step_order INT UNSIGNED NOT NULL,
          approver_role VARCHAR(64) NOT NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (applicant_role, step_order),
          UNIQUE KEY uniq_attendance_rule_approver (applicant_role, approver_role),
          KEY idx_attendance_rule_approver_role (approver_role)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await query(
        `CREATE TABLE IF NOT EXISTS attendance_legal_holidays (
          holiday_date DATE NOT NULL,
          holiday_name VARCHAR(100) NOT NULL,
          source VARCHAR(32) NOT NULL DEFAULT 'manual',
          is_active TINYINT(1) NOT NULL DEFAULT 1,
          day_type VARCHAR(32) NOT NULL DEFAULT 'legal_holiday',
          created_by BIGINT UNSIGNED NULL,
          created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
          updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
          PRIMARY KEY (holiday_date),
          KEY idx_attendance_legal_holidays_source (source),
          KEY idx_attendance_legal_holidays_active (is_active)
        ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
      )

      await ensureLegalHolidayDayTypeColumn()
      await ensureRequestsBatchIdColumn()
      await ensureRequestsReminderColumns()
      await ensureEmployeeSpecialRuleColumns()
      await ensureBalanceLedgerSettlementYearColumn()
      await ensureAttendanceEmailNotificationsTable()

      await seedBuiltinLegalHolidays()
      await refreshLegalHolidayCache()
      await ensureFilePurposeColumn()
      await ensureAttendanceRequestColumns()
      await ensureAnnualLeaveLedgerUnit()
      await removeNonApplicantApprovalRoleRules()
      await ensureDefaultSupervisorRoleRules()
      await ensureApprovalRoleRuleSteps()
      await ensureLeaveTypeSchema()
      await ensureAnnualLeaveTierSchema()
      await syncUserProfiles()
    })()
  }
  return schemaReadyPromise
}

// 同工单加班双段申请共享 batch_id：审批/驳回/撤回/作废按组联动（specs/003-attendance-overtime-batch）
async function ensureRequestsBatchIdColumn() {
  const rows = await query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_requests'
       AND COLUMN_NAME = 'batch_id'`,
  )
  if (!rows.length) {
    await query("ALTER TABLE attendance_requests ADD COLUMN batch_id VARCHAR(36) NULL AFTER source_snapshot")
    await query("ALTER TABLE attendance_requests ADD INDEX idx_attendance_requests_batch (batch_id)")
  }
}

// 催办留痕（spec 007）：手动催办/超时自动提醒各自节流 24h，时间戳落这两列
async function ensureRequestsReminderColumns() {
  const rows = await query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_requests'
       AND COLUMN_NAME IN ('last_reminded_at', 'last_auto_reminded_at')`,
  )
  const existing = new Set(rows.map((row) => row.columnName))
  if (!existing.has('last_reminded_at')) {
    await query("ALTER TABLE attendance_requests ADD COLUMN last_reminded_at DATETIME NULL AFTER batch_id")
  }
  if (!existing.has('last_auto_reminded_at')) {
    await query("ALTER TABLE attendance_requests ADD COLUMN last_auto_reminded_at DATETIME NULL AFTER last_reminded_at")
  }
}

// 员工级特休特殊规则（spec 023 需求 4）：特休权益（有/无）与年末结转方式（正常/清零），各带生效日期与备注
async function ensureEmployeeSpecialRuleColumns() {
  const rows = await query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_employee_profiles'
       AND COLUMN_NAME IN (
         'annual_leave_entitled',
         'annual_leave_entitled_effective_date',
         'annual_leave_entitled_note',
         'annual_leave_carryover_mode',
         'annual_leave_carryover_effective_date',
         'annual_leave_carryover_note'
       )`,
  )
  const existing = new Set(rows.map((row) => row.columnName || row.COLUMN_NAME))
  if (!existing.has('annual_leave_entitled')) {
    await query('ALTER TABLE attendance_employee_profiles ADD COLUMN annual_leave_entitled TINYINT(1) NOT NULL DEFAULT 1 AFTER annual_leave_rule')
  }
  if (!existing.has('annual_leave_entitled_effective_date')) {
    await query('ALTER TABLE attendance_employee_profiles ADD COLUMN annual_leave_entitled_effective_date DATE NULL AFTER annual_leave_entitled')
  }
  if (!existing.has('annual_leave_entitled_note')) {
    await query('ALTER TABLE attendance_employee_profiles ADD COLUMN annual_leave_entitled_note VARCHAR(255) NULL AFTER annual_leave_entitled_effective_date')
  }
  if (!existing.has('annual_leave_carryover_mode')) {
    await query("ALTER TABLE attendance_employee_profiles ADD COLUMN annual_leave_carryover_mode VARCHAR(32) NOT NULL DEFAULT 'normal' AFTER annual_leave_entitled_note")
  }
  if (!existing.has('annual_leave_carryover_effective_date')) {
    await query('ALTER TABLE attendance_employee_profiles ADD COLUMN annual_leave_carryover_effective_date DATE NULL AFTER annual_leave_carryover_mode')
  }
  if (!existing.has('annual_leave_carryover_note')) {
    await query('ALTER TABLE attendance_employee_profiles ADD COLUMN annual_leave_carryover_note VARCHAR(255) NULL AFTER annual_leave_carryover_effective_date')
  }
}

// 台账归属年份（spec 023）：用于特休年度自动发放、跨档补差、vintage 作废与年末折算的精确幂等与年度累计
async function ensureBalanceLedgerSettlementYearColumn() {
  const rows = await query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_balance_ledger'
       AND COLUMN_NAME = 'settlement_year'`,
  )
  if (!rows.length) {
    await query('ALTER TABLE attendance_balance_ledger ADD COLUMN settlement_year SMALLINT NULL AFTER action')
    await query('ALTER TABLE attendance_balance_ledger ADD INDEX idx_attendance_balance_settlement (balance_type, action, settlement_year)')
  }
}

async function ensureLegalHolidayDayTypeColumn() {
  const rows = await query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_legal_holidays'
       AND COLUMN_NAME = 'day_type'`,
  )
  if (!rows.length) {
    await query("ALTER TABLE attendance_legal_holidays ADD COLUMN day_type VARCHAR(32) NOT NULL DEFAULT 'legal_holiday' AFTER is_active")
  }
}

async function seedBuiltinLegalHolidays() {
  for (const item of BUILTIN_LEGAL_HOLIDAYS) {
    await query(
      `INSERT IGNORE INTO attendance_legal_holidays (holiday_date, holiday_name, day_type, source, is_active)
       VALUES (:date, :name, :dayType, 'builtin', 1)`,
      { date: item.date, name: item.name, dayType: item.dayType || 'legal_holiday' },
    )
  }
  // 纠偏：自动来源（auto）的行与官方内置数据冲突时，强制改回官方值。
  // manual 行视为人工有意调整，不动；is_active 也不动（尊重人工停用）。
  let corrected = 0
  for (const item of BUILTIN_LEGAL_HOLIDAYS) {
    const result = await query(
      `UPDATE attendance_legal_holidays
       SET holiday_name = :name, day_type = :dayType, source = 'builtin'
       WHERE holiday_date = :date
         AND source = 'auto'
         AND (holiday_name <> :name OR day_type <> :dayType)`,
      { date: item.date, name: item.name, dayType: item.dayType || 'legal_holiday' },
    )
    corrected += Number(result?.affectedRows || 0)
  }
  if (corrected) console.log(`[attendance] legal holidays: corrected ${corrected} auto row(s) to builtin official data`)
}

async function refreshLegalHolidayCache() {
  const rows = await query(
    `SELECT holiday_date, holiday_name, day_type
     FROM attendance_legal_holidays
     WHERE is_active = 1`,
  )
  legalHolidayCache.clear()
  makeupWorkdayCache.clear()
  for (const row of rows) {
    const date = normalizeHolidayDate(row.holiday_date)
    if (row.day_type === 'makeup_workday') makeupWorkdayCache.add(date)
    else legalHolidayCache.set(date, row.holiday_name)
  }
}

async function recalculateOvertimeRulesForDate(date) {
  const targetDate = normalizeHolidayDate(date)
  const rows = await query(
    `SELECT id, start_at, overtime_result
     FROM attendance_requests
     WHERE request_type = 'overtime'
       AND DATE(start_at) = :targetDate`,
    { targetDate },
  )
  for (const row of rows) {
    const dayType = overtimeDayType(row.start_at)
    await query(
      `UPDATE attendance_requests
       SET overtime_day_type = :dayType,
           overtime_pay_multiplier = :payMultiplier
       WHERE id = :id`,
      {
        id: row.id,
        dayType,
        payMultiplier: overtimePayMultiplier(dayType, row.overtime_result),
      },
    )
  }
}

async function ensureAnnualLeaveLedgerUnit() {
  const key = 'annual_leave_ledger_days_v1'
  const rows = await query(
    `SELECT migration_key
     FROM attendance_schema_migrations
     WHERE migration_key = :key
     LIMIT 1`,
    { key },
  )
  if (rows[0]) return
  await transaction(async (connection) => {
    const [inserted] = await connection.execute(
      `INSERT IGNORE INTO attendance_schema_migrations (migration_key)
       VALUES (:key)`,
      { key },
    )
    if (!inserted.affectedRows) return
    await connection.execute(
      `UPDATE attendance_balance_ledger
       SET delta_hours = ROUND(delta_hours / :workHoursPerDay, 2)
       WHERE balance_type = 'annual_leave'`,
      { workHoursPerDay: WORK_HOURS_PER_DAY },
    )
  })
}

async function ensureAttendanceRequestColumns() {
  const rows = await query(
    `SELECT COLUMN_NAME AS columnName
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_requests'
       AND COLUMN_NAME IN ('workflow_version', 'delegate_employee_id', 'working_days', 'supervisor_role', 'source_type', 'source_id', 'source_detail', 'source_snapshot', 'overtime_day_type', 'overtime_pay_multiplier', 'withdraw_reason', 'submit_count')`,
  )
  const existing = new Set(rows.map((row) => row.columnName))
  if (!existing.has('workflow_version')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN workflow_version INT UNSIGNED NOT NULL DEFAULT 1 AFTER id')
  }
  if (!existing.has('delegate_employee_id')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN delegate_employee_id BIGINT UNSIGNED NULL AFTER employee_id')
  }
  if (!existing.has('submit_count')) {
    // 重提轮次（spec 020）：通知 eventKey 幂等键带轮次，撤回/驳回后重提的邮件不再被唯一键吞掉
    await query('ALTER TABLE attendance_requests ADD COLUMN submit_count INT UNSIGNED NOT NULL DEFAULT 0 AFTER workflow_version')
  }
  if (!existing.has('withdraw_reason')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN withdraw_reason VARCHAR(500) NULL AFTER withdrawn_at')
  }
  if (!existing.has('overtime_day_type')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN overtime_day_type VARCHAR(32) NULL AFTER overtime_result')
  }
  if (!existing.has('overtime_pay_multiplier')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN overtime_pay_multiplier DECIMAL(4,2) NULL AFTER overtime_day_type')
  }
  if (!existing.has('supervisor_role')) {
    const afterColumn = existing.has('overtime_pay_multiplier') ? 'overtime_pay_multiplier' : 'overtime_result'
    await query(`ALTER TABLE attendance_requests ADD COLUMN supervisor_role VARCHAR(64) NULL AFTER ${afterColumn}`)
  }
  if (!existing.has('source_type')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN source_type VARCHAR(32) NULL AFTER supervisor_role')
  }
  if (!existing.has('source_id')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN source_id BIGINT UNSIGNED NULL AFTER source_type')
  }
  if (!existing.has('source_detail')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN source_detail VARCHAR(64) NULL AFTER source_id')
  }
  if (!existing.has('source_snapshot')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN source_snapshot JSON NULL AFTER source_detail')
  }
  if (!existing.has('working_days')) {
    await query('ALTER TABLE attendance_requests ADD COLUMN working_days DECIMAL(6,2) NULL AFTER hours')
  }
  const indexRows = await query(
    `SELECT INDEX_NAME AS indexName
     FROM information_schema.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'attendance_requests'
       AND INDEX_NAME = 'idx_attendance_requests_source'
     LIMIT 1`,
  )
  if (!indexRows[0]) {
    await query('ALTER TABLE attendance_requests ADD KEY idx_attendance_requests_source (source_type, source_id)')
  }
  await backfillOvertimeRuleColumns()
}

async function backfillOvertimeRuleColumns() {
  const rows = await query(
    `SELECT id, start_at, overtime_result
     FROM attendance_requests
     WHERE request_type = 'overtime'
       AND overtime_day_type IS NULL
     LIMIT 1000`,
  )
  for (const row of rows) {
    const dayType = overtimeDayType(row.start_at)
    await query(
      `UPDATE attendance_requests
       SET overtime_day_type = :dayType,
           overtime_pay_multiplier = :payMultiplier
       WHERE id = :id`,
      {
        id: row.id,
        dayType,
        payMultiplier: overtimePayMultiplier(dayType, row.overtime_result),
      },
    )
  }
}

async function ensureDefaultSupervisorRoleRules() {
  const values = Object.entries(defaultSupervisorRoleRules)
    .map(([applicantRole, supervisorRole]) => ({ applicantRole, supervisorRole }))
  for (const item of values) {
    await query(
      `INSERT IGNORE INTO attendance_supervisor_role_rules (applicant_role, supervisor_role)
       VALUES (:applicantRole, :supervisorRole)`,
      item,
    )
  }
}

async function removeNonApplicantApprovalRoleRules() {
  // 非申请角色清单为空时无需清理（当前模型：所有角色均可提交申请）
  if (!ATTENDANCE_NON_APPLICANT_ROLES.length) return
  const params = Object.fromEntries(
    ATTENDANCE_NON_APPLICANT_ROLES.map((role, index) => [`excludedRole${index}`, role]),
  )
  const placeholders = ATTENDANCE_NON_APPLICANT_ROLES
    .map((_, index) => `:excludedRole${index}`)
    .join(', ')
  await query(
    `DELETE FROM attendance_approval_role_rule_steps
     WHERE applicant_role IN (${placeholders})`,
    params,
  )
  await query(
    `DELETE FROM attendance_supervisor_role_rules
     WHERE applicant_role IN (${placeholders})`,
    params,
  )
}

async function ensureApprovalRoleRuleSteps() {
  await query(
    `INSERT IGNORE INTO attendance_approval_role_rule_steps (applicant_role, step_order, approver_role)
     SELECT applicant_role, 1, supervisor_role
     FROM attendance_supervisor_role_rules
     WHERE applicant_role IN (${ATTENDANCE_APPLICANT_ROLES.map((_, index) => `:applicantRole${index}`).join(', ')})`,
    Object.fromEntries(ATTENDANCE_APPLICANT_ROLES.map((role, index) => [`applicantRole${index}`, role])),
  )
}

async function syncUserProfiles() {
  await query(
    `INSERT INTO attendance_employee_profiles (user_id, employee_name)
     SELECT u.id, COALESCE(NULLIF(u.real_name, ''), u.username)
     FROM users u
     LEFT JOIN attendance_employee_profiles p ON p.user_id = u.id
     WHERE u.status = 'active'
       AND p.id IS NULL`,
  )
}

function profilePayload(row) {
  const annualLeaveBalanceDays = Number(row.annual_leave_balance_days ?? row.annual_leave_balance_hours ?? 0)
  const today = shanghaiDateKey()
  const yearEnd = `${shanghaiDateParts().year}-12-31`
  const annualLeaveEntitled = row.annual_leave_entitled === undefined || row.annual_leave_entitled === null
    ? true
    : Boolean(row.annual_leave_entitled)
  const annualLeaveCarryoverMode = String(row.annual_leave_carryover_mode || 'normal').trim() === 'zero' ? 'zero' : 'normal'
  return {
    id: row.id,
    userId: row.user_id,
    employeeName: row.employee_name,
    username: row.username,
    email: row.email || '',
    role: row.role,
    nationality: row.nationality,
    hireDate: row.hire_date,
    leaveDate: row.leave_date,
    supervisorEmployeeId: row.supervisor_employee_id,
    supervisorName: row.supervisor_name,
    attendanceEnabled: Boolean(row.attendance_enabled),
    annualLeaveRule: row.annual_leave_rule,
    annualLeaveEntitled,
    annualLeaveEntitledEffectiveDate: normalizeDateKey(row.annual_leave_entitled_effective_date),
    annualLeaveEntitledNote: row.annual_leave_entitled_note || '',
    annualLeaveEntitledActive: isAnnualLeaveEntitledOn(row, today),
    annualLeaveCarryoverMode,
    annualLeaveCarryoverEffectiveDate: normalizeDateKey(row.annual_leave_carryover_effective_date),
    annualLeaveCarryoverNote: row.annual_leave_carryover_note || '',
    annualLeaveCarryoverModeActive: effectiveCarryoverModeOn(row, yearEnd),
    annualLeaveBalanceDays,
    annualLeaveBalanceHours: roundBalance(annualLeaveBalanceDays * WORK_HOURS_PER_DAY),
    compTimeBalanceHours: Number(row.comp_time_balance_hours || 0),
    overtimeCompTimeOnly: isOvertimeCompTimeOnly(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

// 列表展示用：从申请快照（工单时间 + 自报往返）重算路上去程/回程两段；非路上申请或快照缺时间返回 null。
// 历史申请同样可算（快照一直含工单四段时间），但 legs 小时按当前口径重算，可能与旧截断存储的 hours 不同，故展示只取时间段。
function travelLegsFromSnapshot(row) {
  const snapshot = parseServiceOrderSnapshot(row.source_snapshot, row.source_id)
  if (!snapshot) return null
  const departureAt = snapshot.reportedDepartureAt || snapshot.departureAt
  const returnAt = snapshot.reportedReturnAt || snapshot.returnAt
  const legs = [
    { key: 'outbound', label: '去程', window: overtimeWindow(departureAt, snapshot.actualStartAt) },
    { key: 'return', label: '回程', window: overtimeWindow(snapshot.actualEndAt, returnAt) },
  ].filter((leg) => leg.window)
  if (!legs.length) return null
  return legs.map((leg) => ({
    key: leg.key,
    label: leg.label,
    startAt: toIsoMinute(leg.window.startAt),
    endAt: toIsoMinute(leg.window.endAt),
    hours: leg.window.hours,
  }))
}

function requestPayload(row) {
  return {
    id: row.id,
    workflowVersion: Number(row.workflow_version || 1),
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    userId: row.user_id,
    delegateEmployeeId: row.delegate_employee_id,
    delegateEmployeeName: row.delegate_employee_name,
    supervisorEmployeeId: row.supervisor_employee_id,
    supervisorName: row.supervisor_name,
    applicantRole: row.applicant_role,
    supervisorRole: row.supervisor_role,
    requestType: row.request_type,
    leaveType: row.leave_type,
    // 假别快照（spec 004）：历史单据口径以快照为准
    leaveTypeLabel: row.leave_type_label || null,
    leaveReferenceDays: row.leave_reference_days || null,
    leavePolicyNote: row.leave_policy_note || null,
    overtimeKind: row.overtime_kind,
    overtimeResult: row.overtime_result,
    overtimeDayType: row.overtime_day_type,
    overtimePayMultiplier: row.overtime_pay_multiplier === null || row.overtime_pay_multiplier === undefined ? null : Number(row.overtime_pay_multiplier),
    // 三倍工资日角标：付费加班且开始日期为三倍工资日时为 true（仅供审批/财务识别，不做折算）
    isTriplePay: row.overtime_result === 'pay' && isTriplePayDate(row.start_at),
    sourceType: row.source_type,
    sourceId: row.source_id,
    sourceDetail: row.source_detail,
    batchId: row.batch_id || null,
    travelLegs: row.request_type === 'overtime' && row.source_detail === 'travel' ? travelLegsFromSnapshot(row) : null,
    startAt: toIsoMinute(row.start_at),
    endAt: toIsoMinute(row.end_at),
    hours: Number(row.hours || 0),
    workingDays: row.working_days === null || row.working_days === undefined ? null : Number(row.working_days),
    reason: row.reason || '',
    status: row.status,
    lastRemindedAt: row.last_reminded_at || null,
    submittedBy: row.submitted_by,
    submittedAt: row.submitted_at,
    supervisorApprovedBy: row.supervisor_approved_by,
    supervisorApprovedAt: row.supervisor_approved_at,
    adminApprovedBy: row.admin_approved_by,
    adminApprovedAt: row.admin_approved_at,
    rejectedBy: row.rejected_by,
    rejectedAt: row.rejected_at,
    rejectedReason: row.rejected_reason,
    withdrawnBy: row.withdrawn_by,
    withdrawnAt: row.withdrawn_at,
    withdrawReason: row.withdraw_reason || null,
    submitCount: Number(row.submit_count || 0),
    voidedBy: row.voided_by,
    voidedAt: row.voided_at,
    voidReason: row.void_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function currentEmployee(userId) {
  await syncUserProfiles()
  const rows = await query(
    `SELECT p.*
     FROM attendance_employee_profiles p
     WHERE p.user_id = :userId
       AND p.attendance_enabled = 1
     LIMIT 1`,
    { userId },
  )
  return rows[0] || null
}

async function currentEmployeeForConnection(connection, userId) {
  const [rows] = await connection.execute(
    `SELECT p.*, u.role
     FROM attendance_employee_profiles p
     LEFT JOIN users u ON u.id = p.user_id
     WHERE p.user_id = :userId
       AND p.attendance_enabled = 1
     LIMIT 1`,
    { userId },
  )
  return rows[0] || null
}

async function enabledEmployeeById(employeeId) {
  const rows = await query(
    `SELECT p.id, p.user_id, p.employee_name, p.attendance_enabled,
            (SELECT u.role FROM users u WHERE u.id = p.user_id) AS user_role
     FROM attendance_employee_profiles p
     WHERE p.id = :employeeId
       AND p.attendance_enabled = 1
     LIMIT 1`,
    { employeeId },
  )
  return rows[0] || null
}

async function canViewAll(user) {
  return hasAnyPermission(user.role, [
    'attendance.view',
    'attendance.manage',
    'attendance.admin.approve',
    'attendance.hr.approve',
    'attendance.vp.approve',
  ])
}

function rolePayload(row) {
  return {
    role: row.role,
    label: ROLE_LABELS[row.role] || row.role,
  }
}

function assertAttendanceApplicantRole(role) {
  if (!attendanceApplicantRoleSet.has(text(role))) {
    throw forbidden('当前角色无需提交假勤申请')
  }
}

async function listSupervisorRoleRules(req, res) {
  await ensureSchema()
  const rows = await query(
    `SELECT applicant_role, supervisor_role
     FROM attendance_supervisor_role_rules
     ORDER BY FIELD(applicant_role, ${ALL_ROLES.map((_, index) => `:roleOrder${index}`).join(', ')})`,
    Object.fromEntries(ALL_ROLES.map((role, index) => [`roleOrder${index}`, role])),
  )
  const rules = new Map(rows.map((row) => [row.applicant_role, row.supervisor_role]))
  res.json({
    roles: ALL_ROLES.map((role) => rolePayload({ role })),
    items: ATTENDANCE_APPLICANT_ROLES.map((role) => ({
      applicantRole: role,
      applicantRoleLabel: ROLE_LABELS[role] || role,
      supervisorRole: rules.get(role) || defaultSupervisorRoleRules[role] || 'admin',
      supervisorRoleLabel: ROLE_LABELS[rules.get(role) || defaultSupervisorRoleRules[role] || 'admin'] || rules.get(role) || 'admin',
    })),
  })
}

async function updateSupervisorRoleRules(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.manage')) throw forbidden()
  const items = Array.isArray(req.body?.items) ? req.body.items : []
  await transaction(async (connection) => {
    for (const item of items) {
      const applicantRole = text(item?.applicantRole)
      const supervisorRole = text(item?.supervisorRole)
      if (!attendanceApplicantRoleSet.has(applicantRole) || !roleSet.has(supervisorRole)) {
        throw badRequest('角色规则不正确')
      }
      await connection.execute(
        `INSERT INTO attendance_supervisor_role_rules (applicant_role, supervisor_role)
         VALUES (:applicantRole, :supervisorRole)
         ON DUPLICATE KEY UPDATE supervisor_role = VALUES(supervisor_role)`,
        { applicantRole, supervisorRole },
      )
    }
  })
  return listSupervisorRoleRules(req, res)
}

function normalizeApprovalRoleRuleItems(items) {
  if (!Array.isArray(items) || !items.length) throw badRequest('审批角色规则不能为空')
  const applicantRoles = new Set()
  return items.map((item) => {
    const applicantRole = text(item?.applicantRole)
    if (!attendanceApplicantRoleSet.has(applicantRole) || applicantRoles.has(applicantRole)) throw badRequest('申请人角色规则不正确')
    applicantRoles.add(applicantRole)
    const rawSteps = Array.isArray(item?.steps) ? item.steps : []
    if (!rawSteps.length) throw badRequest(`${ROLE_LABELS[applicantRole] || applicantRole}的审批链不能为空`)
    const approverRoles = rawSteps.map((step) => text(step?.approverRole))
    if (approverRoles.some((role) => !roleSet.has(role))) throw badRequest('审批角色不正确')
    if (new Set(approverRoles).size !== approverRoles.length) {
      throw badRequest(`${ROLE_LABELS[applicantRole] || applicantRole}的审批角色不能重复`)
    }
    return { applicantRole, approverRoles }
  })
}

async function listApprovalRoleRules(req, res) {
  await ensureSchema()
  const rows = await query(
    `SELECT applicant_role, step_order, approver_role
     FROM attendance_approval_role_rule_steps
     ORDER BY FIELD(applicant_role, ${ALL_ROLES.map((_, index) => `:roleOrder${index}`).join(', ')}), step_order ASC`,
    Object.fromEntries(ALL_ROLES.map((role, index) => [`roleOrder${index}`, role])),
  )
  const rules = new Map()
  for (const row of rows) {
    const steps = rules.get(row.applicant_role) || []
    steps.push({
      stepOrder: Number(row.step_order),
      approverRole: row.approver_role,
      approverRoleLabel: ROLE_LABELS[row.approver_role] || row.approver_role,
    })
    rules.set(row.applicant_role, steps)
  }
  res.json({
    roles: ALL_ROLES.map((role) => rolePayload({ role })),
    items: ATTENDANCE_APPLICANT_ROLES.map((role) => ({
      applicantRole: role,
      applicantRoleLabel: ROLE_LABELS[role] || role,
      steps: rules.get(role) || [],
    })),
  })
}

async function updateApprovalRoleRules(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.manage')) throw forbidden()
  const items = normalizeApprovalRoleRuleItems(req.body?.items)
  await transaction(async (connection) => {
    for (const item of items) {
      await connection.execute(
        `DELETE FROM attendance_approval_role_rule_steps
         WHERE applicant_role = :applicantRole`,
        { applicantRole: item.applicantRole },
      )
      for (let index = 0; index < item.approverRoles.length; index += 1) {
        await connection.execute(
          `INSERT INTO attendance_approval_role_rule_steps (applicant_role, step_order, approver_role)
           VALUES (:applicantRole, :stepOrder, :approverRole)`,
          {
            applicantRole: item.applicantRole,
            stepOrder: index + 1,
            approverRole: item.approverRoles[index],
          },
        )
      }
      await connection.execute(
        `INSERT INTO attendance_supervisor_role_rules (applicant_role, supervisor_role)
         VALUES (:applicantRole, :supervisorRole)
         ON DUPLICATE KEY UPDATE supervisor_role = VALUES(supervisor_role)`,
        { applicantRole: item.applicantRole, supervisorRole: item.approverRoles[0] },
      )
    }
  })
  return listApprovalRoleRules(req, res)
}

function legalHolidayPayload(row) {
  return {
    date: normalizeHolidayDate(row.holiday_date),
    name: row.holiday_name,
    source: row.source,
    dayType: row.day_type === 'makeup_workday' ? 'makeup_workday' : 'legal_holiday',
    active: Boolean(row.is_active),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function listLegalHolidays(req, res) {
  await ensureSchema()
  const year = normalizeHolidayYear(req.query.year)
  const where = year ? 'WHERE holiday_date >= :startDate AND holiday_date < :endDate' : ''
  const params = year ? { startDate: `${year}-01-01`, endDate: `${Number(year) + 1}-01-01` } : {}
  const rows = await query(
    `SELECT holiday_date, holiday_name, day_type, source, is_active, created_by, created_at, updated_at
     FROM attendance_legal_holidays
     ${where}
     ORDER BY holiday_date ASC`,
    params,
  )
  res.json({ year: year || null, items: rows.map(legalHolidayPayload) })
}

async function upsertLegalHoliday(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.manage')) throw forbidden()
  const date = normalizeHolidayDate(req.params.date || req.body?.date)
  const name = text(req.body?.name)
  if (!name) throw badRequest('节假日名称不能为空')
  const requestedSource = text(req.body?.source) || 'manual'
  const source = holidaySources.has(requestedSource) ? requestedSource : 'manual'
  const requestedDayType = text(req.body?.dayType)
  const dayType = holidayDayTypes.has(requestedDayType) ? requestedDayType : 'legal_holiday'
  await query(
    `INSERT INTO attendance_legal_holidays (holiday_date, holiday_name, day_type, source, is_active, created_by)
     VALUES (:date, :name, :dayType, :source, 1, :createdBy)
     ON DUPLICATE KEY UPDATE
       holiday_name = VALUES(holiday_name),
       day_type = VALUES(day_type),
       source = CASE WHEN source = 'builtin' AND VALUES(source) = 'manual' THEN source ELSE VALUES(source) END,
       is_active = 1`,
    { date, name, dayType, source, createdBy: req.user.id },
  )
  await refreshLegalHolidayCache()
  await recalculateOvertimeRulesForDate(date)
  const rows = await query(
    `SELECT holiday_date, holiday_name, source, is_active, created_by, created_at, updated_at
     FROM attendance_legal_holidays
     WHERE holiday_date = :date
     LIMIT 1`,
    { date },
  )
  res.json({ item: legalHolidayPayload(rows[0]) })
}

async function deleteLegalHoliday(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.manage')) throw forbidden()
  const date = normalizeHolidayDate(req.params.date)
  const result = await query(
    `UPDATE attendance_legal_holidays
     SET is_active = 0
     WHERE holiday_date = :date`,
    { date },
  )
  if (!result.affectedRows) throw notFound('节假日不存在')
  await refreshLegalHolidayCache()
  await recalculateOvertimeRulesForDate(date)
  res.json({ ok: true })
}

// 同步官方节假日（多源拉取国务院公告镜像，多数决）：预览不写库；确认时后端重新拉取再写入，不信任前端回传。
async function syncLegalHolidaysPreview(req, res) {
  await ensureSchema()
  const result = await fetchYearHolidays(req.body?.year)
  if (!result.ok) throw badRequest(result.reason)
  res.json({ year: result.year, items: result.items, warnings: result.warnings, sources: result.sources })
}

// 多源多数决一致的节假日批量落库（source='auto'，后续启动时 builtin 官方数据仍可纠偏）
async function writeSyncedHolidays(items, createdBy = null) {
  for (const item of items) {
    await query(
      `INSERT INTO attendance_legal_holidays (holiday_date, holiday_name, day_type, source, is_active, created_by)
       VALUES (:date, :name, :dayType, 'auto', 1, :createdBy)
       ON DUPLICATE KEY UPDATE
         holiday_name = VALUES(holiday_name),
         day_type = VALUES(day_type),
         source = CASE WHEN source = 'builtin' AND VALUES(source) = 'manual' THEN source ELSE 'auto' END,
         is_active = 1`,
      { date: item.date, name: item.name, dayType: item.dayType, createdBy },
    )
    await recalculateOvertimeRulesForDate(item.date)
  }
  await refreshLegalHolidayCache()
}

async function syncLegalHolidaysConfirm(req, res) {
  await ensureSchema()
  const result = await fetchYearHolidays(req.body?.year)
  if (!result.ok) throw badRequest(result.reason)
  await writeSyncedHolidays(result.items, req.user.id)
  res.json({ ok: true, year: result.year, count: result.items.length, warnings: result.warnings, sources: result.sources })
}

// 定时任务用：每年 11~12 月检查来年节假日，缺失则自动多源同步（最严格模式：≥3 源一致才写入）。
// 返回结果由调用方（scheduler）决定邮件通知策略。
async function autoSyncNextYearHolidays() {
  await ensureSchema()
  const shanghaiNow = new Date(Date.now() + 8 * 60 * 60 * 1000)
  const month = shanghaiNow.getUTCMonth() + 1
  if (month < 11) return { skipped: true, reason: 'not_in_sync_window' }
  const targetYear = shanghaiNow.getUTCFullYear() + 1
  const rows = await query(
    `SELECT COUNT(*) AS cnt FROM attendance_legal_holidays
     WHERE holiday_date >= :startDate AND holiday_date < :endDate AND is_active = 1`,
    { startDate: `${targetYear}-01-01`, endDate: `${targetYear + 1}-01-01` },
  )
  const existing = Number(rows[0]?.cnt || 0)
  if (existing >= 20) return { skipped: true, reason: 'already_present', year: targetYear, count: existing }
  const result = await fetchYearHolidays(targetYear, { requireConsensus: true })
  if (!result.ok) return { skipped: false, synced: false, year: targetYear, reason: result.reason }
  await writeSyncedHolidays(result.items, null)
  return { skipped: false, synced: true, year: targetYear, count: result.items.length, warnings: result.warnings }
}

async function supervisorRoleForApplicantRoleConnection(connection, role) {
  const normalized = text(role)
  if (!attendanceApplicantRoleSet.has(normalized)) throw badRequest('申请人角色不正确')
  const [rows] = await connection.execute(
    `SELECT supervisor_role
     FROM attendance_supervisor_role_rules
     WHERE applicant_role = :applicantRole
     LIMIT 1`,
    { applicantRole: normalized },
  )
  return rows[0]?.supervisor_role || defaultSupervisorRoleRules[normalized] || 'admin'
}

async function approvalRolesForApplicantRoleConnection(connection, role) {
  const normalized = text(role)
  if (!attendanceApplicantRoleSet.has(normalized)) throw badRequest('申请人角色不正确')
  const [rows] = await connection.execute(
    `SELECT approver_role
     FROM attendance_approval_role_rule_steps
     WHERE applicant_role = :applicantRole
     ORDER BY step_order ASC`,
    { applicantRole: normalized },
  )
  if (rows.length) return rows.map((row) => row.approver_role)
  return [await supervisorRoleForApplicantRoleConnection(connection, normalized)]
}

async function assertApprovalRolesAvailable(connection, approvalRoles, submittedBy) {
  const roles = [...new Set(approvalRoles)]
  if (!roles.length) throw badRequest('审批流程不能为空')
  const params = { submittedBy }
  const placeholders = roles.map((role, index) => {
    params[`approverRole${index}`] = role
    return `:approverRole${index}`
  })
  const [rows] = await connection.execute(
    `SELECT role, COUNT(*) AS user_count
     FROM users
     WHERE status = 'active'
       AND id <> :submittedBy
       AND role IN (${placeholders.join(', ')})
     GROUP BY role`,
    params,
  )
  const counts = new Map(rows.map((row) => [row.role, Number(row.user_count || 0)]))
  const missing = roles.filter((role) => !counts.get(role))
  if (missing.length) {
    throw badRequest(`没有可用审批人：${missing.map((role) => ROLE_LABELS[role] || role).join('、')}`)
  }
}

function approvalRolesFromSteps(steps) {
  return steps
    .filter((step) => step.stepType === 'role' && step.assigneeRole)
    .map((step) => step.assigneeRole)
}

async function listEmployees(req, res) {
  await ensureSchema()
  await syncUserProfiles()
  const keyword = text(req.query.keyword)
  const rows = await query(
    `SELECT p.*, u.username, u.role, u.email, s.employee_name AS supervisor_name,
            COALESCE(SUM(CASE WHEN l.balance_type = 'annual_leave' THEN l.delta_hours ELSE 0 END), 0) AS annual_leave_balance_days,
            COALESCE(SUM(CASE WHEN l.balance_type = 'comp_time' THEN l.delta_hours ELSE 0 END), 0) AS comp_time_balance_hours
     FROM attendance_employee_profiles p
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN attendance_employee_profiles s ON s.id = p.supervisor_employee_id
     LEFT JOIN attendance_balance_ledger l ON l.employee_id = p.id
     WHERE (:keyword = ''
       OR p.employee_name LIKE :likeKeyword
       OR u.username LIKE :likeKeyword
       OR u.role LIKE :likeKeyword)
     GROUP BY p.id, u.username, u.role, u.email, s.employee_name
     ORDER BY p.attendance_enabled DESC, p.employee_name ASC, p.id ASC
     LIMIT 500`,
    { keyword, likeKeyword: `%${keyword}%` },
  )
  const currentYear = shanghaiDateParts().year
  const employeeIds = rows.map((row) => Number(row.id))
  const vintageMap = await annualLeaveVintageStatsMap(employeeIds, currentYear)
  const items = await decorateAnnualLeaveSuggestion(rows.map(profilePayload), { vintageMap })
  // 调休季末清零预览（spec 005 v3）：本季入账剩余与到期日
  const compPreview = await compExpiryPreviewMap(employeeIds)
  for (const item of items) item.compTimeExpiryPreview = compPreview.get(Number(item.id)) || null
  // 员工卡片完整性（jian 验收反馈）：每人附最近 5 笔特休台账，卡片内即可对账，不必翻到底部汇总卡
  const recentLogMap = await recentAnnualLeaveLogMap(employeeIds)
  for (const item of items) item.recentAnnualLeaveLogs = recentLogMap.get(Number(item.id)) || []
  res.json({ items })
}

async function listDelegates(req, res) {
  await ensureSchema()
  assertAttendanceApplicantRole(req.user.role)
  const employee = await currentEmployee(req.user.id)
  if (!employee) throw forbidden('当前账号没有启用的员工档案')
  const rawStartAt = text(req.query.startAt)
  const rawEndAt = text(req.query.endAt)
  if (Boolean(rawStartAt) !== Boolean(rawEndAt)) throw badRequest('请同时提供请假开始和结束时间')

  let startAt = null
  let endAt = null
  if (rawStartAt && rawEndAt) {
    startAt = leaveSlot(rawStartAt, 'start').value
    endAt = leaveSlot(rawEndAt, 'end').value
    assertTimeRange(startAt, endAt)
  }

  const unavailableSql = startAt && endAt
    ? [
      'EXISTS (',
      '  SELECT 1 FROM attendance_requests r',
      '  WHERE r.employee_id = p.id',
      '    AND ' + activeLeaveOverlapCondition('r'),
      ')',
    ].join('\n')
    : '0'
  const sql = [
    'SELECT p.id, p.user_id, p.employee_name,',
    '       ' + unavailableSql + ' AS unavailable',
    'FROM attendance_employee_profiles p',
    'JOIN users u ON u.id = p.user_id',
    'WHERE p.attendance_enabled = 1',
    "  AND u.status = 'active'",
    '  AND p.id <> :employeeId',
  ]
  const params = { employeeId: employee.id }
  // 工程师/销售的代理人仅限同岗位（2026-11-06 佬裁决）
  // 注意：mysql2 namedPlaceholders+execute 不会展开数组为多个占位符，IN (:arr) 会触发
  // ER_WRONG_ARGUMENTS（2026-11-12 生产事故）；scope 为后端写死常量，直接拼字面量。
  const scope = DELEGATE_ROLE_SCOPE[req.user.role]
  if (scope) {
    sql.push(`  AND u.role IN (${scope.map((role) => `'${role}'`).join(', ')})`)
  }
  sql.push('ORDER BY p.employee_name ASC, p.id ASC')
  const finalSql = sql.join('\n')
  if (startAt && endAt) Object.assign(params, { startAt, endAt })
  const rows = await query(
    finalSql,
    params,
  )
  res.json({ items: rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    employeeName: row.employee_name,
    unavailable: Boolean(row.unavailable),
    unavailableReason: row.unavailable ? '所选时段已有请假' : null,
  })) })
}

async function me(req, res) {
  await ensureSchema()
  await syncUserProfiles()
  const rows = await query(
    `SELECT p.*, u.username, u.role, s.employee_name AS supervisor_name,
            COALESCE(SUM(CASE WHEN l.balance_type = 'annual_leave' THEN l.delta_hours ELSE 0 END), 0) AS annual_leave_balance_days,
            COALESCE(SUM(CASE WHEN l.balance_type = 'comp_time' THEN l.delta_hours ELSE 0 END), 0) AS comp_time_balance_hours
     FROM attendance_employee_profiles p
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN attendance_employee_profiles s ON s.id = p.supervisor_employee_id
     LEFT JOIN attendance_balance_ledger l ON l.employee_id = p.id
     WHERE p.user_id = :userId
     GROUP BY p.id, u.username, u.role, s.employee_name
     LIMIT 1`,
    { userId: req.user.id },
  )
  const item = rows[0] ? profilePayload(rows[0]) : null
  if (item) {
    // 年度带薪假别额度（spec 004，当前为病假 3 天/超额扣 30%）：供申请抽屉实时提示
    const leaveTypeRows = await leaveTypeMap()
    const usage = await leaveQuotaUsageYtd([item.id], new Date().getFullYear(), leaveTypeRows)
    const quotas = {}
    for (const [key, value] of usage) quotas[String(key).split(':')[1]] = value
    item.leaveQuotas = quotas
    // 年末折算/季末清零预览（spec 005 v3 + spec 023）：按 vintage + 折算率 / 特殊规则展示
    const currentYear = shanghaiDateParts().year
    const yearEndKey = `${currentYear}-12-31`
    if (item.attendanceEnabled === false) {
      item.annualLeaveCarryoverPreview = null
    } else {
      const vintageMap = await annualLeaveVintageStatsMap([Number(item.id)], currentYear)
      const stats = vintageMap.get(Number(item.id)) || null
      item.annualLeaveCarryoverPreview = calculateVintageCarryover({
        totalBalance: stats ? stats.totalBalance : item.annualLeaveBalanceDays,
        priorBalance: stats ? stats.priorBalance : 0,
        leaveUsedInYear: stats ? stats.leaveUsedInYear : 0,
        leaveVoidInYear: stats ? stats.leaveVoidInYear : 0,
        otherDeductInYear: stats ? stats.otherDeductInYear : 0,
        schemeCode: item.annualLeaveRule,
        carryoverMode: effectiveCarryoverModeOn(item, yearEndKey),
        entitled: isAnnualLeaveEntitledOn(item, yearEndKey),
        settled: Boolean(stats?.settled),
      })
    }
    const compPreview = await compExpiryPreviewMap([item.id])
    item.compTimeExpiryPreview = compPreview.get(Number(item.id)) || null
  }
  res.json({ item })
}

async function updateEmployee(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  if (!id) throw badRequest('员工 ID 不正确')
  const rows = await query('SELECT id FROM attendance_employee_profiles WHERE id = :id LIMIT 1', { id })
  if (!rows[0]) throw notFound('员工档案不存在')

  const body = req.body || {}
  const hasOwn = (key) => Object.prototype.hasOwnProperty.call(body, key)
  const hasSupervisorEmployeeId = hasOwn('supervisorEmployeeId')
  const supervisorEmployeeId = hasSupervisorEmployeeId && body.supervisorEmployeeId ? Number(body.supervisorEmployeeId) : null
  if (hasSupervisorEmployeeId && supervisorEmployeeId === id) throw badRequest('直属主管不能是本人')
  if (hasSupervisorEmployeeId && supervisorEmployeeId) {
    const supervisors = await query('SELECT id FROM attendance_employee_profiles WHERE id = :id LIMIT 1', { id: supervisorEmployeeId })
    if (!supervisors[0]) throw badRequest('直属主管不存在')
  }

  const employeeName = text(body.employeeName)
  if (!employeeName) throw badRequest('员工姓名不能为空')
  const nationality = text(body.nationality) || 'mainland'
  const annualLeaveRule = text(body.annualLeaveRule) || nationality
  const attendanceEnabled = body.attendanceEnabled === false || body.attendanceEnabled === 0 ? 0 : 1

  const hasHireDate = hasOwn('hireDate')
  const hasLeaveDate = hasOwn('leaveDate')
  const hasEntitled = hasOwn('annualLeaveEntitled')
  const hasEntitledEff = hasOwn('annualLeaveEntitledEffectiveDate')
  const hasEntitledNote = hasOwn('annualLeaveEntitledNote')
  const hasCarryoverMode = hasOwn('annualLeaveCarryoverMode')
  const hasCarryoverEff = hasOwn('annualLeaveCarryoverEffectiveDate')
  const hasCarryoverNote = hasOwn('annualLeaveCarryoverNote')

  const annualLeaveEntitled = body.annualLeaveEntitled === false || body.annualLeaveEntitled === 0 ? 0 : 1
  const annualLeaveCarryoverMode = hasCarryoverMode ? text(body.annualLeaveCarryoverMode) || 'normal' : 'normal'
  if (hasCarryoverMode && !['normal', 'zero'].includes(annualLeaveCarryoverMode)) {
    throw badRequest('年末结转方式不正确（仅支持 normal / zero）')
  }

  await query(
    `UPDATE attendance_employee_profiles
     SET employee_name = :employeeName,
         nationality = :nationality,
         hire_date = CASE WHEN :hasHireDate = 1 THEN :hireDate ELSE hire_date END,
         leave_date = CASE WHEN :hasLeaveDate = 1 THEN :leaveDate ELSE leave_date END,
         supervisor_employee_id = CASE WHEN :hasSupervisorEmployeeId = 1 THEN :supervisorEmployeeId ELSE supervisor_employee_id END,
         attendance_enabled = :attendanceEnabled,
         annual_leave_rule = :annualLeaveRule,
         annual_leave_entitled = CASE WHEN :hasEntitled = 1 THEN :annualLeaveEntitled ELSE annual_leave_entitled END,
         annual_leave_entitled_effective_date = CASE WHEN :hasEntitledEff = 1 THEN :annualLeaveEntitledEffectiveDate ELSE annual_leave_entitled_effective_date END,
         annual_leave_entitled_note = CASE WHEN :hasEntitledNote = 1 THEN :annualLeaveEntitledNote ELSE annual_leave_entitled_note END,
         annual_leave_carryover_mode = CASE WHEN :hasCarryoverMode = 1 THEN :annualLeaveCarryoverMode ELSE annual_leave_carryover_mode END,
         annual_leave_carryover_effective_date = CASE WHEN :hasCarryoverEff = 1 THEN :annualLeaveCarryoverEffectiveDate ELSE annual_leave_carryover_effective_date END,
         annual_leave_carryover_note = CASE WHEN :hasCarryoverNote = 1 THEN :annualLeaveCarryoverNote ELSE annual_leave_carryover_note END
     WHERE id = :id`,
    {
      id,
      employeeName,
      nationality,
      hasHireDate: hasHireDate ? 1 : 0,
      hireDate: optionalDate(body.hireDate),
      hasLeaveDate: hasLeaveDate ? 1 : 0,
      leaveDate: optionalDate(body.leaveDate),
      hasSupervisorEmployeeId: hasSupervisorEmployeeId ? 1 : 0,
      supervisorEmployeeId,
      attendanceEnabled,
      annualLeaveRule,
      hasEntitled: hasEntitled ? 1 : 0,
      annualLeaveEntitled,
      hasEntitledEff: hasEntitledEff ? 1 : 0,
      annualLeaveEntitledEffectiveDate: optionalDate(body.annualLeaveEntitledEffectiveDate),
      hasEntitledNote: hasEntitledNote ? 1 : 0,
      annualLeaveEntitledNote: nullableText(body.annualLeaveEntitledNote)?.slice(0, 255) || null,
      hasCarryoverMode: hasCarryoverMode ? 1 : 0,
      annualLeaveCarryoverMode,
      hasCarryoverEff: hasCarryoverEff ? 1 : 0,
      annualLeaveCarryoverEffectiveDate: optionalDate(body.annualLeaveCarryoverEffectiveDate),
      hasCarryoverNote: hasCarryoverNote ? 1 : 0,
      annualLeaveCarryoverNote: nullableText(body.annualLeaveCarryoverNote)?.slice(0, 255) || null,
    },
  )

  // 若该员工当年已有自动发放记录且此次改了入职日期/级别/特休权益导致档位提升，自动补足差额（spec 023 需求 2）
  if (attendanceEnabled === 1 && (hasHireDate || hasEntitled || hasOwn('annualLeaveRule'))) {
    await runAnnualLeaveTierUpgradeCheck(shanghaiDateParts().year, {
      employeeIds: [id],
      operatorUserId: req.user?.id || null,
    })
  }

  res.json({ ok: true })
}

function normalizeRequestInput(body) {
  const requestType = text(body?.requestType)
  if (!requestTypes.has(requestType)) throw badRequest('申请类型不正确')

  let leaveType = null
  if (requestType === 'leave') {
    // 假别合法性由 createRequest 查 attendance_leave_types 表校验（表驱动，spec 004）
    leaveType = text(body?.leaveType)
    if (!leaveType) throw badRequest('请选择假别')
  }

  let hours = positiveNumber(body?.hours, '申请小时数')
  // 调休最小单位 1 小时（产品裁决 2026-09-02，取代 2026-08-28 的 0.5 小时步进），与其他类型统一整小时校验
  assertWholeHour(hours, requestType === 'comp_time' ? '调休时长' : '申请小时数')
  let startAt = text(body?.startAt).replace('T', ' ')
  let endAt = text(body?.endAt).replace('T', ' ')
  if (!startAt || !endAt) throw badRequest('开始和结束时间不能为空')
  if (requestType === 'leave') {
    startAt = leaveSlot(startAt, 'start').value
    endAt = leaveSlot(endAt, 'end').value
  }
  assertTimeRange(startAt, endAt)
  const durationHours = (Date.parse(endAt.replace(' ', 'T')) - Date.parse(startAt.replace(' ', 'T'))) / 3600000
  if (!['leave', 'comp_time'].includes(requestType) && Math.abs(durationHours - hours) > 0.0001) {
    throw badRequest('申请小时数必须与开始、结束时间一致')
  }

  const payload = {
    requestType,
    leaveType,
    overtimeKind: null,
    overtimeResult: null,
    overtimeDayType: null,
    overtimePayMultiplier: null,
    startAt,
    endAt,
    hours,
    reason: nullableText(body?.reason),
  }

  if (requestType === 'comp_time') {
    // 调休结束时间由后端按「扣除 12:00-13:00 午休」口径权威重算（不采信传入的 endAt）
    payload.endAt = compTimeEndAt(startAt, hours)
  }

  if (requestType === 'leave') {
    if (payload.hours % 4 !== 0) throw badRequest('请假时长必须以半天为单位')
  }

  if (requestType === 'overtime') {
    payload.overtimeKind = text(body?.overtimeKind)
    payload.overtimeResult = text(body?.overtimeResult)
    if (!overtimeKinds.has(payload.overtimeKind)) throw badRequest('加班类型不正确')
    if (!overtimeResults.has(payload.overtimeResult)) throw badRequest('加班处理结果不正确')
    if (payload.overtimeKind === 'travel' && payload.overtimeResult !== 'comp_time') {
      throw badRequest('来回路上实际时间只能转调休')
    }
    payload.overtimeDayType = overtimeDayType(payload.startAt)
    payload.overtimePayMultiplier = overtimePayMultiplier(payload.overtimeDayType, payload.overtimeResult)
  }

  return payload
}

async function createRequest(req, res) {
  await ensureSchema()
  assertAttendanceApplicantRole(req.user.role)
  const employee = await currentEmployee(req.user.id)
  if (!employee) throw forbidden('当前账号没有启用的员工档案')
  const input = normalizeRequestInput(req.body)
  // 类型门禁（产品裁决 2026-08-28）：调休与加班均为仅工程师与司机；主管及其他角色无这两种申请
  if (input.requestType === 'comp_time' && !['engineer', 'driver'].includes(req.user.role)) throw forbidden('仅工程师与司机可以申请调休')
  if (input.requestType === 'overtime' && !['engineer', 'driver'].includes(req.user.role)) throw forbidden('仅工程师与司机可以申请加班')
  if (input.requestType === 'overtime') assertOvertimeResultAllowedForUser(req.user, input.overtimeResult)

  // 假别表驱动校验（spec 004）：存在且启用才允许发起；停用假别不再可新申请
  let leaveTypeRow = null
  if (input.requestType === 'leave') {
    const map = await leaveTypeMap()
    leaveTypeRow = map.get(input.leaveType) || null
    if (!leaveTypeRow || !leaveTypeRow.enabled) throw badRequest('假别不正确或已停用')
  }

  let delegateEmployeeId = null
  let workingDays = null
  if (input.requestType === 'leave' || input.requestType === 'comp_time') {
    if (DELEGATE_EXEMPT_ROLES.has(req.user.role)) {
      // 司机不需要代理人（2026-11-06 佬裁决），直接进审批链
      delegateEmployeeId = null
    } else {
      delegateEmployeeId = Number(req.body?.delegateEmployeeId)
      if (!delegateEmployeeId) throw badRequest('请选择代理人')
      if (delegateEmployeeId === Number(employee.id)) throw badRequest('代理人不能是本人')
      const delegate = await enabledEmployeeById(delegateEmployeeId)
      if (!delegate) throw badRequest('代理人不存在或未启用假勤')
      const scope = DELEGATE_ROLE_SCOPE[req.user.role]
      if (scope && !scope.includes(delegate.user_role)) {
        throw badRequest(req.user.role === 'engineer' ? '代理人只能选工程师或工程主管' : '代理人只能选销售或销售主管')
      }
    }

    if (input.requestType === 'leave') {
      try {
        const range = calculateWorkingLeaveRange({
          startAt: input.startAt,
          endAt: input.endAt,
          holidays: new Set(legalHolidayCache.keys()),
          makeupWorkdays: new Set(makeupWorkdayCache),
          // 是否含六日与法定假由假别表 include_non_working_days 决定（spec 004；原写死：婚丧假含六日）
          includeNonWorkingDays: Boolean(leaveTypeRow?.include_non_working_days),
        })
        input.startAt = range.startAt
        input.endAt = range.endAt
        input.hours = range.hours
        workingDays = range.workingDays
      } catch (error) {
        throw badRequest(error.message)
      }
    } else {
      // 调休按整小时申请（最小 1 小时，产品裁决 2026-09-02）：天数按 8h/天折算，不再走半天槽与六日掐算
      workingDays = Number((Number(input.hours) / 8).toFixed(2))
    }

    // 代理期间禁止休假（产品裁决 2026-08-28）：申请人若在所选时段已被他人指定为代理人，禁止提交
    const agencyConflict = await query(
      `SELECT r.id FROM attendance_requests r
       WHERE r.delegate_employee_id = :employeeId
         AND r.status IN ('pending_delegate', 'pending_approval', 'pending_supervisor', 'pending_hr', 'pending_vp', 'pending_admin', 'approved')
         AND NOT (r.end_at < :startAt OR r.start_at > :endAt)
       LIMIT 1`,
      { employeeId: employee.id, startAt: input.startAt, endAt: input.endAt },
    )
    if (agencyConflict.length) throw badRequest('您在所选时段已被指定为代理人，代理期间不能申请休假')

    if (input.requestType === 'leave') {
      const conflict = await findConflictingLeave(
        (sql, params) => query(sql, params),
        {
          employeeId: delegateEmployeeId,
          startAt: input.startAt,
          endAt: input.endAt,
        },
      )
      if (conflict) throw badRequest('所选代理人在申请时段已有请假，请选择其他代理人')
    }
  }

  // 余额前置校验：申请提交即拦截，避免审批流走完才发现余额不足（终审仍会复核）
  if (input.requestType === 'comp_time') {
    const balance = await queryBalanceHours(employee.id, 'comp_time')
    if (balance < Number(input.hours)) {
      throw badRequest(`调休余额不足（当前可用 ${balance} 小时）`)
    }
  }
  if (input.requestType === 'leave' && input.leaveType === 'annual') {
    const todayKey = shanghaiDateKey()
    const startDateKey = normalizeDateKey(input.startAt) || todayKey
    if (!isAnnualLeaveEntitledOn(employee, todayKey) || !isAnnualLeaveEntitledOn(employee, startDateKey)) {
      throw badRequest('当前员工档案已设为无特休权益，不可申请特休')
    }
    const balanceDays = await queryBalanceHours(employee.id, 'annual_leave')
    if (balanceDays < Number(workingDays || 0)) {
      throw badRequest(`特休余额不足（当前可用 ${balanceDays} 天）`)
    }
  }

  const result = await query(
    `INSERT INTO attendance_requests
       (workflow_version, employee_id, delegate_employee_id, request_type, leave_type, leave_type_label, leave_reference_days, leave_policy_note, overtime_kind, overtime_result, overtime_day_type, overtime_pay_multiplier, supervisor_role, start_at, end_at, hours, working_days, reason, status, submitted_by)
     VALUES
       (:workflowVersion, :employeeId, :delegateEmployeeId, :requestType, :leaveType, :leaveTypeLabel, :leaveReferenceDays, :leavePolicyNote, :overtimeKind, :overtimeResult, :overtimeDayType, :overtimePayMultiplier, :supervisorRole, :startAt, :endAt, :hours, :workingDays, :reason, 'draft', :submittedBy)`,
    {
      workflowVersion: 4,
      employeeId: employee.id,
      delegateEmployeeId,
      submittedBy: req.user.id,
      supervisorRole: null,
      workingDays,
      // 假别快照（spec 004）：政策文案日后调整不影响历史单据口径
      leaveTypeLabel: leaveTypeRow ? leaveTypeRow.label : null,
      leaveReferenceDays: leaveTypeRow ? leaveTypeRow.reference_days : null,
      leavePolicyNote: leaveTypeRow ? leaveTypeRow.policy_note : null,
      ...input,
    },
  )

  res.status(201).json({ id: result.insertId, status: 'draft', hours: input.hours, workingDays })
}

// spec 020：草稿/已撤回/已驳回申请的原条修改（对齐 MR「撤回回草稿→原单改→重提」模式）。
// 保存后统一回到 draft，走既有 submit 重提；审批步骤/代理人确认/通知随重提重新生成。
async function updateRequest(req, res) {
  await ensureSchema()
  assertAttendanceApplicantRole(req.user.role)
  const employee = await currentEmployee(req.user.id)
  if (!employee) throw forbidden('当前账号没有启用的员工档案')
  const id = Number(req.params.id)
  if (!id) throw badRequest('申请 ID 不正确')
  const rows = await query('SELECT * FROM attendance_requests WHERE id = :id LIMIT 1', { id })
  const request = rows[0]
  if (!request) throw notFound('申请不存在')
  if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以修改')
  if (!['draft', 'withdrawn', 'rejected'].includes(request.status)) throw badRequest('当前状态不能修改')
  if (request.request_type === 'overtime') throw badRequest('加班申请由工单时段带入，不支持修改，请撤回后重新申请')

  const input = normalizeRequestInput(req.body)
  if (input.requestType !== request.request_type) throw badRequest('申请类型不能变更')

  // 假别表驱动校验（同 create）
  let leaveTypeRow = null
  if (input.requestType === 'leave') {
    const map = await leaveTypeMap()
    leaveTypeRow = map.get(input.leaveType) || null
    if (!leaveTypeRow || !leaveTypeRow.enabled) throw badRequest('假别不正确或已停用')
  }

  // 代理人解析与校验（同 create：司机豁免；工程师/销售限同岗位）
  let delegateEmployeeId = null
  let workingDays = null
  if (DELEGATE_EXEMPT_ROLES.has(req.user.role)) {
    delegateEmployeeId = null
  } else {
    delegateEmployeeId = Number(req.body?.delegateEmployeeId)
    if (!delegateEmployeeId) throw badRequest('请选择代理人')
    if (delegateEmployeeId === Number(employee.id)) throw badRequest('代理人不能是本人')
    const delegate = await enabledEmployeeById(delegateEmployeeId)
    if (!delegate) throw badRequest('代理人不存在或未启用假勤')
    const scope = DELEGATE_ROLE_SCOPE[req.user.role]
    if (scope && !scope.includes(delegate.user_role)) {
      throw badRequest(req.user.role === 'engineer' ? '代理人只能选工程师或工程主管' : '代理人只能选销售或销售主管')
    }
  }

  if (input.requestType === 'leave') {
    try {
      const range = calculateWorkingLeaveRange({
        startAt: input.startAt,
        endAt: input.endAt,
        holidays: new Set(legalHolidayCache.keys()),
        makeupWorkdays: new Set(makeupWorkdayCache),
        includeNonWorkingDays: Boolean(leaveTypeRow?.include_non_working_days),
      })
      input.startAt = range.startAt
      input.endAt = range.endAt
      input.hours = range.hours
      workingDays = range.workingDays
    } catch (error) {
      throw badRequest(error.message)
    }
  } else {
    workingDays = Number((Number(input.hours) / 8).toFixed(2))
  }

  // 代理期间禁止休假复核（同 create）
  const agencyConflict = await query(
    `SELECT r.id FROM attendance_requests r
     WHERE r.delegate_employee_id = :employeeId
       AND r.status IN ('pending_delegate', 'pending_approval', 'pending_supervisor', 'pending_hr', 'pending_vp', 'pending_admin', 'approved')
       AND NOT (r.end_at < :startAt OR r.start_at > :endAt)
     LIMIT 1`,
    { employeeId: employee.id, startAt: input.startAt, endAt: input.endAt },
  )
  if (agencyConflict.length) throw badRequest('您在所选时段已被指定为代理人，代理期间不能申请休假')

  // 代理人冲突复核（同 create：查的是代理人自己的请假，与本申请无交叠）
  if (input.requestType === 'leave' && delegateEmployeeId) {
    const conflict = await findConflictingLeave(
      (sql, params) => query(sql, params),
      { employeeId: delegateEmployeeId, startAt: input.startAt, endAt: input.endAt },
    )
    if (conflict) throw badRequest('所选代理人在申请时段已有请假，请选择其他代理人')
  }

  // 余额前置校验（同 create）
  if (input.requestType === 'comp_time') {
    const balance = await queryBalanceHours(employee.id, 'comp_time')
    if (balance < Number(input.hours)) {
      throw badRequest(`调休余额不足（当前可用 ${balance} 小时）`)
    }
  }
  if (input.requestType === 'leave' && input.leaveType === 'annual') {
    const todayKey = shanghaiDateKey()
    const startDateKey = normalizeDateKey(input.startAt) || todayKey
    if (!isAnnualLeaveEntitledOn(employee, todayKey) || !isAnnualLeaveEntitledOn(employee, startDateKey)) {
      throw badRequest('当前员工档案已设为无特休权益，不可申请特休')
    }
    const balanceDays = await queryBalanceHours(employee.id, 'annual_leave')
    if (balanceDays < Number(workingDays || 0)) {
      throw badRequest(`特休余额不足（当前可用 ${balanceDays} 天）`)
    }
  }

  await query(
    `UPDATE attendance_requests
     SET delegate_employee_id = :delegateEmployeeId,
         leave_type = :leaveType,
         leave_type_label = :leaveTypeLabel,
         leave_reference_days = :leaveReferenceDays,
         leave_policy_note = :leavePolicyNote,
         start_at = :startAt,
         end_at = :endAt,
         hours = :hours,
         working_days = :workingDays,
         reason = :reason,
         status = 'draft'
     WHERE id = :id`,
    {
      id,
      delegateEmployeeId,
      leaveType: input.requestType === 'leave' ? input.leaveType : null,
      leaveTypeLabel: leaveTypeRow ? leaveTypeRow.label : null,
      leaveReferenceDays: leaveTypeRow ? leaveTypeRow.reference_days : null,
      leavePolicyNote: leaveTypeRow ? leaveTypeRow.policy_note : null,
      startAt: input.startAt,
      endAt: input.endAt,
      hours: input.hours,
      workingDays,
      reason: input.reason || null,
    },
  )
  res.json({ ok: true, id, status: 'draft', hours: input.hours, workingDays })
}

function toDate(value) {
  if (value instanceof Date) return Number.isFinite(value.getTime()) ? value : null
  const date = new Date(String(value || '').replace(' ', 'T'))
  return Number.isFinite(date.getTime()) ? date : null
}

// 有效加班分钟数（佬 2026-08-25 定稿）：法定节假日/休息日全天计；
// 工作日只计 18:00 下班后（上午 9 点前不计；工作时间内的部分不算加班）。跨天时边界取起始日（与历史行为一致）。

function ceilToHour(date) {
  const rounded = new Date(date)
  if (rounded.getMinutes() || rounded.getSeconds() || rounded.getMilliseconds()) {
    rounded.setHours(rounded.getHours() + 1, 0, 0, 0)
  } else {
    rounded.setMinutes(0, 0, 0)
  }
  return rounded
}

function floorToHour(date) {
  const rounded = new Date(date)
  rounded.setMinutes(0, 0, 0)
  return rounded
}

// 加班时长核算：工作日计 09:00 前 + 18:00 后两段（2026-08-28 产品裁决：早到加班也要算），
// 节假日/休息日全天；每段开始向上取整点、结束向下取整点，不足整点但确有发生时按 0.5h 保底。
// 前端 attendance-shared.ts 的 previewOvertimeHours 镜像这套口径做即时预览，改动规则时需同步那里。
// 跨天时边界取起始日（与历史行为一致）。参见 docs/adr/0002。
// 按佬 2026-12-07 口径：每段按分钟数分档取整——不满 30 分钟不计、30-59 分钟计 0.5 小时、60-89 分钟计 1.0 小时，以此类推（每 30 分钟一档）。
// 废弃 2026-08-28 的整点掐算+0.5h 保底（会把 01:45-07:30 的 5h45m 掐成 5h，丢 45 分钟）。
function minutesToHalfHourSteps(minutes) {
  if (minutes < 30) return 0
  return Math.floor(minutes / 30) / 2
}

function overtimeWindow(startAt, endAt) {
  const start = toDate(startAt)
  const end = toDate(endAt)
  if (!start || !end || end <= start) return null
  const dayType = overtimeDayType(start)
  const fullDayOvertime = dayType === 'legal_holiday' || dayType === 'rest_day'
  // 拆有效时段：节假日/休息日为整段；工作日为 09:00 前 + 18:00 后两段
  const parts = []
  if (fullDayOvertime) {
    parts.push([start, end])
  } else {
    const day = new Date(start.getFullYear(), start.getMonth(), start.getDate())
    const nine = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 9, 0, 0)
    const eighteen = new Date(day.getFullYear(), day.getMonth(), day.getDate(), 18, 0, 0)
    if (start < nine) parts.push([start, end < nine ? end : nine])
    if (end > eighteen) parts.push([start > eighteen ? start : eighteen, end])
  }
  if (!parts.length) return null
  let totalHours = 0
  let minStartTs = null
  let maxEndTs = null
  for (const [pStart, pEnd] of parts) {
    if (pEnd <= pStart) continue
    const minutes = Math.round((pEnd.getTime() - pStart.getTime()) / 60000)
    const partHours = minutesToHalfHourSteps(minutes)
    if (partHours <= 0) continue
    totalHours += partHours
    // 展示时段保留原始时间（不再掐整点）
    if (minStartTs === null || pStart.getTime() < minStartTs) minStartTs = pStart.getTime()
    if (maxEndTs === null || pEnd.getTime() > maxEndTs) maxEndTs = pEnd.getTime()
  }
  if (totalHours <= 0 || minStartTs === null || maxEndTs === null) return null
  return {
    startAt: formatMysqlDateTime(new Date(minStartTs)),
    endAt: formatMysqlDateTime(new Date(maxEndTs)),
    hours: totalHours,
    dayType,
  }
}

function formatMysqlDateTime(value) {
  const date = value instanceof Date ? value : new Date(value)
  const pad = (number) => String(number).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

// 校验工程师自报的去程出发、回程返回时间：只防倒挂（出发 <= 工单到达、返回 >= 工单完工），
// 时间本身须合法。未提供、或与工单值相同的，不写入 overrides——这样合并计算沿用工单值，
// 快照也只在确有差异时留痕。参见 docs/adr/0002。
function normalizeTravelOverrides(order, body) {
  const overrides = {}
  const departureInput = text(body?.departureAt)
  if (departureInput) {
    const departure = toDate(departureInput)
    if (!departure) throw badRequest('去程出发时间格式不正确')
    const arrival = toDate(order.actual_start_at)
    if (arrival && departure > arrival) throw badRequest('去程出发时间不能晚于工单到达时间')
    const value = formatMysqlDateTime(departure)
    const orderDeparture = toDate(order.departure_at)
    if (!orderDeparture || value !== formatMysqlDateTime(orderDeparture)) overrides.departureAt = value
  }
  const returnInput = text(body?.returnAt)
  if (returnInput) {
    const back = toDate(returnInput)
    if (!back) throw badRequest('回程返回时间格式不正确')
    const finish = toDate(order.actual_end_at)
    if (finish && back < finish) throw badRequest('回程返回时间不能早于工单完成时间')
    const value = formatMysqlDateTime(back)
    const orderReturn = toDate(order.return_at)
    if (!orderReturn || value !== formatMysqlDateTime(orderReturn)) overrides.returnAt = value
  }
  return overrides
}

// 把工程师自报的原始去程出发、回程返回时间留痕进快照，供审批人对照“自报 vs 工单”。
// 仅在路上时间且确有覆盖时写入，避免污染无差异的快照。参见 docs/adr/0002。
function snapshotWithReportedTravel(snapshot, segmentKey, overrides = {}) {
  const next = { ...snapshot }
  if (segmentKey === 'travel_out' && overrides.departureAt) next.reportedDepartureAt = toIsoMinute(overrides.departureAt)
  if (segmentKey === 'travel_back' && overrides.returnAt) next.reportedReturnAt = toIsoMinute(overrides.returnAt)
  return next
}

// 路上时间合并成一条“来回路上实际时间”。去程出发、回程返回可由工程师自报覆盖
// （overrides），到达/完工两个锚点始终取工单值。每一程各自过 overtimeWindow
// （掐平日 18:00、整点取整），再把有效的时长相加。参见 docs/adr/0002。
// 路上时段 = 去程（出发→到达）＋ 回程（完工→返回）两段组成，每段有效时长按 0.5h 粒度四舍五入后相加
// （佬 2026-08-25 定稿，取代分段截断与 span−work 两种旧口径）。legs 明细随段返回供前端两段展示。
// overrides 仅允许去程出发/回程返回（多工程师工单），到达/完工两个锚点始终取工单值。参见 docs/adr/0002。
function travelOvertimeSegments(row, overrides = {}) {
  const departureAt = overrides.departureAt || row.departure_at
  const returnAt = overrides.returnAt || row.return_at
  const legs = [
    { key: 'travel_out', label: '去程路上时间', window: overtimeWindow(departureAt, row.actual_start_at) },
    { key: 'travel_back', label: '回程路上时间', window: overtimeWindow(row.actual_end_at, returnAt) },
  ]
  return legs
    .filter((leg) => leg.window)
    .map((leg) => ({
      key: leg.key,
      kind: 'travel',
      label: leg.label,
      startAt: toIsoMinute(leg.window.startAt),
      endAt: toIsoMinute(leg.window.endAt),
      hours: leg.window.hours,
      dayType: leg.window.dayType,
      payMultiplier: null,
      allowedResults: ['comp_time'],
    }))
}

function workOvertimeSegment(row) {
  const window = overtimeWindow(row.actual_start_at, row.actual_end_at)
  if (!window) return null
  return {
    key: 'work',
    kind: 'work',
    label: '实际工作时间',
    startAt: toIsoMinute(window.startAt),
    endAt: toIsoMinute(window.endAt),
    hours: window.hours,
    dayType: window.dayType,
    triplePayDates: triplePayDatesInRange(window.startAt, window.endAt),
    payMultiplier: overtimePayMultiplier(window.dayType, 'pay') || DEFAULT_PAY_MULTIPLIER,
    allowedResults: ['comp_time', 'pay'],
  }
}

function overtimeSegments(row, usedSegments = new Set()) {
  const segments = []
  for (const travel of travelOvertimeSegments(row)) {
    if (!usedSegments.has(travel.key)) segments.push(travel)
  }
  if (!usedSegments.has('work')) {
    const work = workOvertimeSegment(row)
    if (work) segments.push(work)
  }
  return segments
}

function serviceOrderSnapshot(row) {
  if (!row) return null
  const id = Number(row.id || 0)
  if (!id) return null
  return {
    id,
    orderNo: nullableText(row.order_no),
    customerName: nullableText(row.customer_name),
    contactName: nullableText(row.contact_name),
    contactPhone: nullableText(row.contact_phone),
    deviceName: nullableText(row.device_name),
    serviceMode: nullableText(row.service_mode),
    serviceType: nullableText(row.service_type),
    issueDescription: nullableText(row.issue_description),
    serviceAt: toIsoMinute(row.service_at),
    departureAt: toIsoMinute(row.departure_at),
    actualStartAt: toIsoMinute(row.actual_start_at),
    actualEndAt: toIsoMinute(row.actual_end_at),
    returnAt: toIsoMinute(row.return_at),
  }
}

function parseServiceOrderSnapshot(value, expectedSourceId) {
  if (!value) return null
  try {
    const parsed = typeof value === 'string' ? JSON.parse(value) : value
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null
    const id = Number(parsed.id)
    const expectedId = Number(expectedSourceId)
    if (!Number.isFinite(id) || id <= 0 || !Number.isFinite(expectedId) || expectedId <= 0 || id !== expectedId) return null
    const stringFields = [
      'orderNo', 'customerName', 'contactName', 'contactPhone', 'deviceName', 'serviceMode', 'serviceType',
      'issueDescription', 'serviceAt', 'departureAt', 'actualStartAt', 'actualEndAt', 'returnAt',
      'reportedDepartureAt', 'reportedReturnAt',
    ]
    if (stringFields.some((field) => parsed[field] != null && typeof parsed[field] !== 'string')) return null
    const result = {
      id,
      orderNo: nullableText(parsed.orderNo),
      customerName: nullableText(parsed.customerName),
      contactName: nullableText(parsed.contactName),
      contactPhone: nullableText(parsed.contactPhone),
      deviceName: nullableText(parsed.deviceName),
      serviceMode: nullableText(parsed.serviceMode),
      serviceType: nullableText(parsed.serviceType),
      issueDescription: nullableText(parsed.issueDescription),
      serviceAt: toIsoMinute(parsed.serviceAt),
      departureAt: toIsoMinute(parsed.departureAt),
      actualStartAt: toIsoMinute(parsed.actualStartAt),
      actualEndAt: toIsoMinute(parsed.actualEndAt),
      returnAt: toIsoMinute(parsed.returnAt),
    }
    // 工程师自报的路上时间只在覆盖时才写入，读回时同样按需附带，无覆盖则不出现。
    if (parsed.reportedDepartureAt != null) result.reportedDepartureAt = toIsoMinute(parsed.reportedDepartureAt)
    if (parsed.reportedReturnAt != null) result.reportedReturnAt = toIsoMinute(parsed.reportedReturnAt)
    return result
  } catch {
    return null
  }
}

async function serviceOrderOvertimeRows(userId, serviceOrderId = null, connection = null) {
  const sql = `SELECT so.id, so.order_no, so.status, c.name AS customer_name,
                      COALESCE(NULLIF(so.contact_name, ''), c.contact_name) AS contact_name,
                      COALESCE(NULLIF(so.contact_phone, ''), c.contact_phone) AS contact_phone,
                      so.service_mode, so.service_type, so.issue_description,
                      COALESCE(NULLIF(CONCAT_WS(' / ', NULLIF(d.model, ''), NULLIF(d.serial_no, '')), ''), NULLIF(d.name, ''), '-') AS device_name,
                      sr.departure_at, sr.actual_start_at, sr.actual_end_at, sr.return_at,
                      COALESCE(ec.engineer_count, 0) AS engineer_count,
                      COALESCE(sr.actual_start_at, so.submitted_at, so.created_at) AS service_at
               FROM service_orders so
               JOIN customers c ON c.id = so.customer_id
               LEFT JOIN devices d ON d.id = so.device_id
               JOIN service_reports sr ON sr.service_order_id = so.id
               LEFT JOIN (
                 SELECT order_id, COUNT(DISTINCT engineer_id) AS engineer_count
                 FROM (
                   SELECT id AS order_id, assigned_engineer_id AS engineer_id FROM service_orders
                   UNION ALL
                   SELECT service_order_id, engineer_id FROM service_order_engineers
                 ) all_engineers
                 GROUP BY order_id
               ) ec ON ec.order_id = so.id
               WHERE (:serviceOrderId IS NULL OR so.id = :serviceOrderId)
                 AND so.status NOT IN ('draft', 'cancelled')
                 AND (
                   so.assigned_engineer_id = :userId
                   OR EXISTS (
                     SELECT 1
                     FROM service_order_engineers soe
                     WHERE soe.service_order_id = so.id AND soe.engineer_id = :userId
                   )
                 )
               ORDER BY service_at DESC, so.id DESC
               LIMIT 100`
  const params = { userId, serviceOrderId }
  if (connection) {
    const [rows] = await connection.execute(sql, params)
    return rows
  }
  return query(sql, params)
}

async function serviceOrderSnapshotsById(orderIds) {
  const ids = [...new Set(orderIds
    .map((id) => Number(id))
    .filter((id) => Number.isFinite(id) && id > 0))]
  if (!ids.length) return new Map()
  const params = Object.fromEntries(ids.map((id, index) => [`orderId${index}`, id]))
  const rows = await query(
    `SELECT so.id, so.order_no, c.name AS customer_name,
            COALESCE(NULLIF(so.contact_name, ''), c.contact_name) AS contact_name,
            COALESCE(NULLIF(so.contact_phone, ''), c.contact_phone) AS contact_phone,
            so.service_mode, so.service_type, so.issue_description,
            COALESCE(NULLIF(CONCAT_WS(' / ', NULLIF(d.model, ''), NULLIF(d.serial_no, '')), ''), NULLIF(d.name, ''), '-') AS device_name,
            sr.departure_at, sr.actual_start_at, sr.actual_end_at, sr.return_at,
            COALESCE(sr.actual_start_at, so.submitted_at, so.created_at) AS service_at
     FROM service_orders so
     LEFT JOIN customers c ON c.id = so.customer_id
     LEFT JOIN devices d ON d.id = so.device_id
     LEFT JOIN service_reports sr ON sr.service_order_id = so.id
     WHERE so.id IN (${ids.map((_, index) => `:orderId${index}`).join(', ')})`,
    params,
  )
  return new Map(rows.map((row) => [Number(row.id), serviceOrderSnapshot(row)]))
}

async function usedOvertimeSegments(orderIds, userId) {
  const ids = orderIds.map((id) => Number(id)).filter(Boolean)
  if (!ids.length) return new Map()
  const params = Object.fromEntries(ids.map((id, index) => [`orderId${index}`, id]))
  const rows = await query(
    `SELECT source_id, source_detail
     FROM attendance_requests
     WHERE source_type = 'service_order'
       AND source_id IN (${ids.map((_, index) => `:orderId${index}`).join(',')})
       AND submitted_by = :userId
       AND status NOT IN ('rejected', 'withdrawn', 'voided')`,
    { ...params, userId },
  )
  // 时段只剩 work / travel 两类。列表端 overtimeSegments 的 travel 段 key 是 travel_out/travel_back，
  // 因此 used 集必须保留原始 detail，否则提交过 travel 的工单会带着剩余 travel 段继续出现在
  // 下拉里（2026-12-07 佬实测踩坑：归一化成 'travel' 后 has('travel_out') 恒为 false）。
  return rows.reduce((map, row) => {
    const key = Number(row.source_id)
    if (!map.has(key)) map.set(key, new Set())
    map.get(key).add(row.source_detail || 'work')
    return map
  }, new Map())
}

async function listOvertimeServiceOrders(req, res) {
  await ensureSchema()
  assertAttendanceApplicantRole(req.user.role)
  const employee = await currentEmployee(req.user.id)
  if (!employee) throw forbidden('当前账号没有启用的员工档案')
  const rows = await serviceOrderOvertimeRows(req.user.id)
  // 窗口过滤（2026-11-12 佬裁决）：仅显示近 5 个工作日内的工单
  const windowRows = rows.filter((row) => overtimeServiceAtInWindow(row.service_at))
  const usedMap = await usedOvertimeSegments(windowRows.map((row) => row.id), req.user.id)
  const items = windowRows
    .map((row) => {
      const used = usedMap.get(Number(row.id)) || new Set()
      return {
        ...serviceOrderSnapshot(row),
        status: row.status,
        segments: overtimeSegments(row, used),
        // 被本人进行中申请占用的时段（work/travel），前端据此显示占用占位提示
        usedSegments: [...used],
        // 工单工程师数（主责+协作去重）：>1 时前端才放开路上时间编辑
        engineerCount: Number(row.engineer_count || 0),
      }
    })
    .filter((item) => item.segments.length)
  res.json({ items })
}

// 校验并归一化一个时段的加班结果。路上固定转调休，工作段按 body 的 overtimeResult。
function resolveSegmentResult(segmentKey, body) {
  if (segmentKey === 'travel_out' || segmentKey === 'travel_back') return 'comp_time'
  const overtimeResult = text(body?.overtimeResult)
  if (!overtimeResults.has(overtimeResult)) throw badRequest('加班处理结果不正确')
  return overtimeResult
}

// 在同一事务里插入一条工单加班申请（含审批链）。已占用或无有效加班时长则跳过（返回 null）。
// 一个工单、一个工程师，每种时段（travel / work）只允许一条未作废申请；历史遗留的
// travel_out/travel_back 申请仍按 travel 占用对待。参见 docs/adr/0002。
async function insertServiceOrderOvertimeSegment(connection, {
  employee, order, orderSnapshot, serviceOrderId, segmentKey, overtimeResult, travelOverrides, userId, batchId = null,
}) {
  const segment = segmentKey === 'work'
    ? workOvertimeSegment(order)
    : travelOvertimeSegments(order, travelOverrides).find((item) => item.key === segmentKey)
  if (!segment) return null
  if (segment.kind === 'travel' && overtimeResult !== 'comp_time') throw badRequest('路上时间只能转调休')
  if (!segment.allowedResults.includes(overtimeResult)) throw badRequest('处理方式不适用于该时段')
  const dayType = segment.dayType || overtimeDayType(segment.startAt)
  const payMultiplier = overtimePayMultiplier(dayType, overtimeResult)

  const [existingRows] = await connection.execute(
    `SELECT id
     FROM attendance_requests
     WHERE source_type = 'service_order'
       AND source_id = :serviceOrderId
       AND (
         source_detail = :segmentKey
         OR (:segmentKey = 'work' AND source_detail IS NULL)
         OR (:segmentKey IN ('travel_out', 'travel_back') AND source_detail = 'travel')
       )
       AND submitted_by = :userId
       AND status NOT IN ('rejected', 'withdrawn', 'voided')
     LIMIT 1
     FOR UPDATE`,
    { serviceOrderId, segmentKey, userId },
  )
  if (existingRows[0]) return null

  const supervisorRole = await supervisorRoleForApplicantRoleConnection(connection, employee.role)
  const approvalSteps = buildApprovalSteps({
    applicantRole: employee.role,
    requestType: 'overtime',
    workingDays: 0,
    supervisorRole,
    workflowVersion: 4,
  })
  await assertApprovalRolesAvailable(connection, approvalRolesFromSteps(approvalSteps), userId)
  const status = requestStatusForStep(approvalSteps[0]?.stepType)
  if (!status) throw badRequest('审批流程不能为空')
  const [inserted] = await connection.execute(
    `INSERT INTO attendance_requests
       (workflow_version, employee_id, request_type, leave_type, overtime_kind, overtime_result, overtime_day_type, overtime_pay_multiplier, supervisor_role, source_type, source_id, source_detail, source_snapshot, batch_id, start_at, end_at, hours, working_days, reason, status, submitted_by)
     VALUES
       (4, :employeeId, 'overtime', NULL, :overtimeKind, :overtimeResult, :overtimeDayType, :overtimePayMultiplier, :supervisorRole, 'service_order', :serviceOrderId, :sourceDetail, :sourceSnapshot, :batchId, :startAt, :endAt, :hours, NULL, :reason, :status, :submittedBy)`,
    {
      batchId,
      supervisorRole,
      employeeId: employee.id,
      overtimeKind: segment.kind,
      overtimeResult,
      overtimeDayType: dayType,
      overtimePayMultiplier: payMultiplier,
      serviceOrderId,
      sourceDetail: segment.key,
      sourceSnapshot: JSON.stringify(snapshotWithReportedTravel(orderSnapshot, segmentKey, travelOverrides)),
      startAt: segment.startAt.replace('T', ' '),
      endAt: segment.endAt.replace('T', ' '),
      hours: segment.hours,
      reason: `工单申请：${order.order_no || serviceOrderId} / ${segment.label}`,
      status,
      submittedBy: userId,
    },
  )
  await insertApprovalSteps(connection, inserted.insertId, approvalSteps)
  return { id: inserted.insertId, status, segmentKey: segment.key, hours: segment.hours }
}

// 一个工单一把申请：路上 + 工作两段一起提交，后端各生成一条申请。
// 已占用或无有效加班时长的时段自动跳过；两段都没生成才报错。
// 兼容旧的单时段 body（只带一个 segmentKey）。参见 docs/adr/0002。
async function createServiceOrderOvertimeRequest(req, res) {
  await ensureSchema()
  assertAttendanceApplicantRole(req.user.role)
  const serviceOrderId = Number(req.params.id)
  if (!serviceOrderId) throw badRequest('工单 ID 不正确')

  // 请求的时段集合：显式传单个 segmentKey 时只处理该段；旧客户端按 'travel' 申请时
  // 展开为去程+回程两段（向后兼容）；默认三段都报。
  const requestedKey = text(req.body?.segmentKey)
  if (requestedKey && !['travel', 'travel_out', 'travel_back', 'work'].includes(requestedKey)) throw badRequest('工单时段不正确')
  const segmentKeys = requestedKey
    ? (requestedKey === 'travel' ? ['travel_out', 'travel_back'] : [requestedKey])
    : ['travel_out', 'travel_back', 'work']

  const result = await transaction(async (connection) => {
    const employee = await currentEmployeeForConnection(connection, req.user.id)
    if (!employee) throw forbidden('当前账号没有启用的员工档案')
    const rows = await serviceOrderOvertimeRows(req.user.id, serviceOrderId, connection)
    const order = rows[0]
    if (!order) throw notFound('没有可申请的工单')
    const orderSnapshot = serviceOrderSnapshot(order)
    if (!orderSnapshot) throw notFound('没有可申请的工单')
    // 窗口硬校验（2026-11-12 佬裁决）：超出近 5 个工作日的加班不可再申请
    if (!overtimeServiceAtInWindow(order.service_at)) throw badRequest('仅可申请近 5 个工作日内的加班')

    // 路上时间允许工程师自报去程出发、回程返回时间（默认带工单值），只落在本条申请上，
    // 工单侧不改。工作段锁死按工单，不接受覆盖。参见 docs/adr/0002。
    // 路上时间仅多工程师工单开放自报（各地往返天然不同，ADR-0002）；单人工单锁死按工单时间核算，忽略任何覆盖
    const travelOverrides = segmentKeys.some((key) => key === 'travel_out' || key === 'travel_back') && Number(order.engineer_count || 0) > 1
      ? normalizeTravelOverrides(order, req.body)
      : {}

    // 双段同批：同一次提交的路+工作盖同一 batch_id，审批/驳回/撤回/作废按组联动（specs/003）；显式单段提交不打标
    const batchId = requestedKey ? null : randomUUID()

    const created = []
    for (const segmentKey of segmentKeys) {
      const overtimeResult = resolveSegmentResult(segmentKey, req.body)
      assertOvertimeResultAllowedForUser(req.user, overtimeResult)
      const inserted = await insertServiceOrderOvertimeSegment(connection, {
        employee,
        order,
        orderSnapshot,
        serviceOrderId,
        segmentKey,
        overtimeResult,
        travelOverrides,
        userId: req.user.id,
        batchId,
      })
      if (inserted) created.push(inserted)
    }

    if (!created.length) throw badRequest('该工单没有可申请的加班时段（可能已申请或无有效加班时长）')
    // 上线初期旁观通知（工单加班直提不走 submitRequest，单独抄送；按行重取完整字段）
    const createdIds = created.map((item) => Number(item.id))
    const idParams = {}
    const idPlaceholders = createdIds.map((createdId, index) => {
      idParams[`created${index}`] = createdId
      return `:created${index}`
    })
    const [createdRowsRaw] = await connection.execute(
      `SELECT r.*, p.employee_name FROM attendance_requests r
       JOIN attendance_employee_profiles p ON p.id = r.employee_id
       WHERE r.id IN (${idPlaceholders.join(', ')})`,
      idParams,
    )
    const createdRows = Array.isArray(createdRowsRaw) ? createdRowsRaw : []
    for (const createdRow of createdRows) {
      await queueObserverNotification(connection, createdRow)
    }
    return { created, id: created[0].id, status: created[0].status }
  })

  res.status(201).json(result)
}

function listScopeSql(scope, user, employee) {
  if (scope === 'mine') {
    return {
      sql: 'r.employee_id = :employeeId',
      params: { employeeId: employee?.id || 0 },
    }
  }
  if (scope === 'supervisor') {
    return {
      sql: `(
        (COALESCE(r.workflow_version, 1) = 1
          AND r.status = 'pending_supervisor'
          AND (
            r.supervisor_role = :currentRole
            OR (r.supervisor_role IS NULL AND p.supervisor_employee_id = :supervisorEmployeeId)
          ))
        OR
        (COALESCE(r.workflow_version, 1) = 2
          AND EXISTS (
            SELECT 1
            FROM attendance_request_approvals a
            LEFT JOIN attendance_employee_profiles ap ON ap.id = a.assignee_employee_id
            WHERE a.request_id = r.id
              AND a.status = 'pending'
              AND (
                ap.user_id = :currentUserId
                OR a.assignee_role = :currentRole
                OR (:isAdmin = 1 AND a.step_type IN ('hr', 'vp'))
              )
          ))
        OR
        (COALESCE(r.workflow_version, 1) >= 3
          AND EXISTS (
            SELECT 1
            FROM attendance_request_approvals a
            LEFT JOIN attendance_employee_profiles ap ON ap.id = a.assignee_employee_id
            WHERE a.request_id = r.id
              AND a.status = 'pending'
              AND (
                (a.step_type = 'delegate' AND ap.user_id = :currentUserId)
                OR (
                  a.step_type = 'role'
                  AND a.assignee_role = :currentRole
                  AND r.submitted_by <> :currentUserId
                )
              )
          ))
      )`,
      params: {
        currentRole: user.role,
        currentUserId: user.id,
        isAdmin: user.role === 'admin' ? 1 : 0,
        supervisorEmployeeId: employee?.id || 0,
      },
    }
  }
  if (scope === 'related') {
    // 审批链相关可见（产品裁决 2026-08-24）：任一审批环节指派给本人或本人角色即可见，
    // 不论该环节当前状态（含历史已审/待审）；v1 旧流程没有步骤表，
    // 退回用申请行上的 supervisor_role / 档案直属主管匹配
    return {
      sql: `(
        (COALESCE(r.workflow_version, 1) = 1
          AND (
            r.supervisor_role = :currentRole
            OR (r.supervisor_role IS NULL AND p.supervisor_employee_id = :relatedEmployeeId)
          ))
        OR
        (COALESCE(r.workflow_version, 1) >= 2
          AND EXISTS (
            SELECT 1
            FROM attendance_request_approvals a
            LEFT JOIN attendance_employee_profiles ap ON ap.id = a.assignee_employee_id
            WHERE a.request_id = r.id
              AND (
                ap.user_id = :currentUserId
                OR a.assignee_role = :currentRole
              )
          ))
      )`,
      params: {
        currentRole: user.role,
        currentUserId: user.id,
        relatedEmployeeId: employee?.id || 0,
      },
    }
  }
  // 查档（2026-12-25 佬裁决）：只看已提交（待审批及以后）；draft 草稿与 withdrawn 已撤回属申请人私域，旁观不可见
  if (scope === 'all') return { sql: "r.status NOT IN ('draft', 'withdrawn')", params: {} }
  throw badRequest('查询范围不正确')
}

async function listRequests(req, res) {
  await ensureSchema()
  const employee = await currentEmployee(req.user.id)
  const scope = text(req.query.scope) || 'mine'
  if (!['mine', 'supervisor', 'related', 'all'].includes(scope)) throw badRequest('查询范围不正确')
  const status = text(req.query.status)
  const requestType = text(req.query.requestType)
  // 可选日期范围（作用于申请开始时间），配合前端查档筛选；空串表示不过滤
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(text(req.query.startDate)) ? text(req.query.startDate) : ''
  const endDate = /^\d{4}-\d{2}-\d{2}$/.test(text(req.query.endDate)) ? text(req.query.endDate) : ''
  const allAllowed = await canViewAll(req.user)
  if (scope === 'all' && !allAllowed) throw forbidden()
  if (scope === 'supervisor' && !employee && !req.user.role) throw forbidden('当前账号没有员工档案')
  if (scope === 'mine' && !employee) return res.json({ items: [] })

  const scoped = listScopeSql(scope, req.user, employee)
  const rows = await query(
    `SELECT r.*, p.employee_name, p.user_id, u.role AS applicant_role, p.supervisor_employee_id,
            s.employee_name AS supervisor_name, d.employee_name AS delegate_employee_name,
            (SELECT COUNT(*) FROM files f
             WHERE f.owner_type = 'attendance_request'
               AND f.owner_id = r.id
               AND f.purpose = 'leave_proof') AS proof_file_count
     FROM attendance_requests r
     JOIN attendance_employee_profiles p ON p.id = r.employee_id
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN attendance_employee_profiles s ON s.id = p.supervisor_employee_id
     LEFT JOIN attendance_employee_profiles d ON d.id = r.delegate_employee_id
     WHERE ${scoped.sql}
       AND (:status = '' OR r.status = :status)
       AND (:requestType = '' OR r.request_type = :requestType)
       AND (:startDate = '' OR DATE(r.start_at) >= :startDate)
       AND (:endDate = '' OR DATE(r.start_at) <= :endDate)
     ORDER BY r.start_at DESC, r.id DESC
     LIMIT 300`,
    { ...scoped.params, status, requestType, startDate, endDate },
  )
  const requestServiceOrderMap = new Map()
  const fallbackOrderIds = []
  for (const row of rows) {
    const sourceId = Number(row.source_id)
    if (row.source_type !== 'service_order' || !Number.isFinite(sourceId) || sourceId <= 0) continue
    const snapshot = parseServiceOrderSnapshot(row.source_snapshot, sourceId)
    if (snapshot) requestServiceOrderMap.set(Number(row.id), snapshot)
    else fallbackOrderIds.push(sourceId)
  }
  const currentServiceOrderMap = await serviceOrderSnapshotsById(fallbackOrderIds)
  const approvalMap = new Map()
  const proofFileMap = new Map()
  if (rows.length) {
    const params = {}
    const placeholders = rows.map((row, index) => {
      params[`requestId${index}`] = row.id
      return `:requestId${index}`
    })
    const approvalRows = await query(
      `SELECT a.*, ep.employee_name AS assignee_employee_name,
              COALESCE(au.real_name, au.username) AS approved_by_name,
              COALESCE(ru.real_name, ru.username) AS rejected_by_name
       FROM attendance_request_approvals a
       LEFT JOIN attendance_employee_profiles ep ON ep.id = a.assignee_employee_id
       LEFT JOIN users au ON au.id = a.approved_by
       LEFT JOIN users ru ON ru.id = a.rejected_by
       WHERE a.request_id IN (${placeholders.join(', ')})
       ORDER BY a.request_id ASC, a.step_order ASC`,
      params,
    )
    for (const row of approvalRows) {
      const items = approvalMap.get(Number(row.request_id)) || []
      items.push({
        id: row.id,
        stepType: row.step_type,
        stepOrder: Number(row.step_order),
        assigneeEmployeeId: row.assignee_employee_id,
        assigneeEmployeeName: row.assignee_employee_name,
        assigneeRole: row.assignee_role,
        status: row.status,
        approvedBy: row.approved_by,
        approvedByName: row.approved_by_name,
        approvedAt: row.approved_at,
        rejectedBy: row.rejected_by,
        rejectedByName: row.rejected_by_name,
        rejectedAt: row.rejected_at,
        rejectedReason: row.rejected_reason,
      })
      approvalMap.set(Number(row.request_id), items)
    }
    const proofRows = await query(
      `SELECT id, owner_id, original_name, mime_type, size, created_at
       FROM files
       WHERE owner_type = 'attendance_request'
         AND purpose = 'leave_proof'
         AND owner_id IN (${placeholders.join(', ')})
       ORDER BY owner_id ASC, id ASC`,
      params,
    )
    for (const row of proofRows) {
      const items = proofFileMap.get(Number(row.owner_id)) || []
      items.push({
        id: row.id,
        originalName: row.original_name,
        mimeType: row.mime_type,
        size: Number(row.size || 0),
        createdAt: row.created_at,
      })
      proofFileMap.set(Number(row.owner_id), items)
    }
  }
  // 年度带薪假别额度（spec 004）：按单据年份批量计算，审批人在列表即可看到申请人额度使用情况
  const leaveTypeRowsForQuota = await leaveTypeMap()
  const leaveQuotaMap = new Map()
  const leaveYearGroups = new Map()
  for (const row of rows) {
    if (row.request_type !== 'leave' || !row.leave_type) continue
    const year = new Date(row.start_at).getFullYear()
    if (!leaveYearGroups.has(year)) leaveYearGroups.set(year, new Set())
    leaveYearGroups.get(year).add(Number(row.employee_id))
  }
  for (const [year, ids] of leaveYearGroups) {
    const usage = await leaveQuotaUsageYtd([...ids], year, leaveTypeRowsForQuota)
    for (const [key, value] of usage) leaveQuotaMap.set(`${year}:${key}`, value)
  }
  res.json({ items: rows.map((row) => ({
    ...requestPayload(row),
    leaveQuota: row.request_type === 'leave' && row.leave_type
      ? leaveQuotaMap.get(`${new Date(row.start_at).getFullYear()}:${Number(row.employee_id)}:${row.leave_type}`) || null
      : null,
    serviceOrder: (() => {
      const sourceId = Number(row.source_id)
      if (row.source_type !== 'service_order' || !Number.isFinite(sourceId) || sourceId <= 0) return null
      return requestServiceOrderMap.get(Number(row.id))
        || currentServiceOrderMap.get(sourceId)
        || { id: sourceId, unavailable: true }
    })(),
    proofFileCount: Number(row.proof_file_count || 0),
    proofFiles: proofFileMap.get(Number(row.id)) || [],
    approvals: approvalMap.get(Number(row.id)) || [],
  })) })
}

// 我的待审批申请行：供导航栏徽标（数量）与待办中心（明细）共用。
// 口径与考勤页 approvalTodos 一致——supervisor scope 的待办（已排除本人提交）+ 行政终审 pending_admin，两者按申请 ID 去重。
async function pendingApprovalRequestRows(user) {
  const employee = await currentEmployee(user.id)
  const requests = new Map()

  const pendingStepSelect = [
    '(SELECT a.step_type FROM attendance_request_approvals a',
    "  WHERE a.request_id = r.id AND a.status = 'pending' ORDER BY a.step_order ASC LIMIT 1) AS pending_step_type,",
    '(SELECT a.assignee_role FROM attendance_request_approvals a',
    "  WHERE a.request_id = r.id AND a.status = 'pending' ORDER BY a.step_order ASC LIMIT 1) AS pending_step_role",
  ].join('\n')

  // supervisor 待办：与列表页 scope=supervisor + 前端 supervisorPending 状态过滤一致
  const supervisorPendingStatuses = ['pending_delegate', 'pending_approval', 'pending_supervisor', 'pending_hr', 'pending_vp']
  const supervisorScoped = listScopeSql('supervisor', user, employee)
  const supervisorRows = await query(
    `SELECT r.*, p.employee_name,\n${pendingStepSelect}
     FROM attendance_requests r
     JOIN attendance_employee_profiles p ON p.id = r.employee_id
     WHERE ${supervisorScoped.sql}
       AND r.status IN (${supervisorPendingStatuses.map((status) => `'${status}'`).join(', ')})
     ORDER BY r.updated_at DESC, r.id DESC
     LIMIT 500`,
    supervisorScoped.params,
  )
  for (const row of supervisorRows) requests.set(Number(row.id), row)

  // 行政终审：仅 attendance.admin.approve 可见 pending_admin
  if (await hasPermission(user.role, 'attendance.admin.approve')) {
    const adminRows = await query(
      `SELECT r.*, p.employee_name, NULL AS pending_step_type, NULL AS pending_step_role
       FROM attendance_requests r
       JOIN attendance_employee_profiles p ON p.id = r.employee_id
       WHERE r.status = 'pending_admin'
       ORDER BY r.updated_at DESC, r.id DESC
       LIMIT 500`,
    )
    for (const row of adminRows) {
      if (!requests.has(Number(row.id))) requests.set(Number(row.id), row)
    }
  }

  return [...requests.values()]
}

async function pendingApprovalCountValue(user) {
  await ensureSchema()
  const rows = await pendingApprovalRequestRows(user)
  return rows.length
}

async function pendingApprovalCount(req, res) {
  res.json({ count: await pendingApprovalCountValue(req.user) })
}

// 待办中心三视图计数（考勤侧）：pending 与导航徽标同口径；
// initiated=本人提交的全部申请；completed 与 listApprovalTaskItems 的 completed 视图同 WHERE。
async function approvalTaskCountsValue(user) {
  await ensureSchema()
  const pending = await pendingApprovalCountValue(user)
  const initiatedRows = await query(
    'SELECT COUNT(*) AS count FROM attendance_requests WHERE submitted_by = :userId',
    { userId: user.id },
  )
  const completedRows = await query(
    `SELECT COUNT(*) AS count
     FROM attendance_requests r
     WHERE EXISTS (
             SELECT 1 FROM attendance_request_approvals a
             WHERE a.request_id = r.id
               AND (a.approved_by = :userId OR a.rejected_by = :userId)
           )
        OR r.supervisor_approved_by = :userId
        OR r.admin_approved_by = :userId
        OR r.rejected_by = :userId
        OR r.voided_by = :userId`,
    { userId: user.id },
  )
  return {
    pending,
    initiated: Number(initiatedRows[0]?.count || 0),
    completed: Number(completedRows[0]?.count || 0),
  }
}

// ---- 待办中心（/api/v1/approval-tasks）考勤侧数据源 ----
// 考勤审批不走 MR 的 approval_tasks 表，这里把 attendance_requests/attendance_request_approvals
// 映射成与 MR ApprovalTask 同构的结构，由 approval-tasks 控制器合并返回。
// 任务标题假别 label 兜底：历史单据无快照列时回退（新单据以 leave_type_label 快照为准，spec 004）
const ATTENDANCE_TASK_LEAVE_LABELS = Object.freeze({
  annual: '特休', sick: '病假', personal: '事假', marriage: '婚假', bereavement: '丧假',
})
const ATTENDANCE_TASK_OVERTIME_KIND_LABELS = Object.freeze({ travel: '来回路上实际', work: '实际工作时间' })

function approvalTaskTitle(row) {
  const name = row.employee_name || '员工'
  if (row.request_type === 'leave') {
    const days = row.working_days === null || row.working_days === undefined
      ? annualLeaveDaysFromHours(row.hours)
      : Number(row.working_days)
    return `${name} · ${row.leave_type_label || ATTENDANCE_TASK_LEAVE_LABELS[row.leave_type] || '请假'} ${days} 天`
  }
  if (row.request_type === 'overtime') {
    return `${name} · ${ATTENDANCE_TASK_OVERTIME_KIND_LABELS[row.overtime_kind] || '加班'} ${Number(row.hours || 0)} 小时`
  }
  const days = row.working_days === null || row.working_days === undefined
    ? annualLeaveDaysFromHours(row.hours)
    : Number(row.working_days)
  return `${name} · 调休 ${days} 天`
}

function approvalTaskStepLabel(row) {
  if (row.status === 'pending_admin') return '行政终审'
  const stepType = row.pending_step_type
  if (!stepType) return row.status === 'pending_supervisor' ? '主管审批' : '审批'
  if (stepType === 'delegate') return '代理确认'
  if (stepType === 'supervisor') return '主管审批'
  if (stepType === 'hr') return '人事审批'
  if (stepType === 'vp') return '副总审批'
  if (stepType === 'role') return `${ROLE_LABELS[row.pending_step_role] || row.pending_step_role || '角色'}审批`
  return '审批'
}

// 步骤链（待办中心状态悬浮卡用）：attendance_request_approvals → 与 MR 签核链同构的 approvalSteps
function attendanceStepChainLabel(stepType, role) {
  if (stepType === 'delegate') return '代理确认'
  if (stepType === 'supervisor') return '主管审批'
  if (stepType === 'hr') return '人事审批'
  if (stepType === 'vp') return '副总审批'
  if (stepType === 'role') return `${ROLE_LABELS[role] || role || '角色'}审批`
  return '审批'
}

async function attachTaskApprovalSteps(items) {
  const ids = [...new Set(items.map((item) => Number(item.businessId)).filter(Boolean))]
  if (!ids.length) return items
  const params = {}
  const placeholders = ids.map((id, index) => {
    params[`req${index}`] = id
    return `:req${index}`
  })
  const rows = await query(
    `SELECT a.request_id, a.step_type, a.step_order, a.assignee_role, a.status,
            a.approved_at, a.rejected_at, p.employee_name AS assignee_name
     FROM attendance_request_approvals a
     LEFT JOIN attendance_employee_profiles p ON p.id = a.assignee_employee_id
     WHERE a.request_id IN (${placeholders.join(', ')})
     ORDER BY a.request_id, a.step_order, a.id`,
    params,
  )
  const byRequest = {}
  for (const row of rows) {
    if (!byRequest[row.request_id]) byRequest[row.request_id] = []
    byRequest[row.request_id].push({
      seq: row.step_order,
      stepKey: row.step_type,
      stepLabel: attendanceStepChainLabel(row.step_type, row.assignee_role),
      approverName: row.assignee_name || null,
      action: row.approved_at ? 'approve' : row.rejected_at ? 'reject' : null,
      decidedAt: row.approved_at || row.rejected_at || null,
    })
  }
  return items.map((item) => ({ ...item, approvalSteps: byRequest[Number(item.businessId)] || [] }))
}

function approvalTaskStatus(row, view) {
  if (view === 'pending') return 'pending'
  const status = text(row.status)
  if (status === 'voided') return 'cancelled'
  if (status.startsWith('pending_')) return 'pending'
  return status || 'pending'
}

function approvalTaskPayload(row, view) {
  const actedAt = row.acted_at || row.rejected_at || row.admin_approved_at || row.supervisor_approved_at || row.voided_at || null
  return {
    // 与 MR approval_tasks 的数值主键区分，避免前端列表 key 冲突
    id: `attendance-${row.id}`,
    businessType: 'attendance',
    businessId: Number(row.id),
    title: approvalTaskTitle(row),
    assigneeName: null,
    initiatorName: row.employee_name || null,
    status: approvalTaskStatus(row, view),
    businessStatus: row.status,
    currentStepLabel: view === 'pending' ? approvalTaskStepLabel(row) : null,
    customerName: null,
    ctrlNo: null,
    timeLabel: `${toIsoMinute(row.start_at)} ~ ${toIsoMinute(row.end_at)}`,
    detailPath: '/attendance?tab=approve',
    createdAt: row.submitted_at || row.created_at,
    completedAt: view === 'pending' ? null : actedAt || row.updated_at,
  }
}

async function listApprovalTaskItems(user, view = 'pending') {
  await ensureSchema()
  if (view === 'initiated') {
    const rows = await query(
      `SELECT r.*, p.employee_name
       FROM attendance_requests r
       JOIN attendance_employee_profiles p ON p.id = r.employee_id
       WHERE r.submitted_by = :userId
       ORDER BY r.updated_at DESC, r.id DESC
       LIMIT 200`,
      { userId: user.id },
    )
    return attachTaskApprovalSteps(rows.map((row) => approvalTaskPayload(row, view)))
  }
  if (view === 'completed') {
    // 我已处理：我签核/驳回过的审批步骤 + 旧流程的主管/行政/作废动作
    const rows = await query(
      `SELECT r.*, p.employee_name,
              (SELECT MAX(COALESCE(a.approved_at, a.rejected_at))
               FROM attendance_request_approvals a
               WHERE a.request_id = r.id
                 AND (a.approved_by = :userId OR a.rejected_by = :userId)) AS acted_at
       FROM attendance_requests r
       JOIN attendance_employee_profiles p ON p.id = r.employee_id
       WHERE EXISTS (
               SELECT 1 FROM attendance_request_approvals a
               WHERE a.request_id = r.id
                 AND (a.approved_by = :userId OR a.rejected_by = :userId)
             )
          OR r.supervisor_approved_by = :userId
          OR r.admin_approved_by = :userId
          OR r.rejected_by = :userId
          OR r.voided_by = :userId
       ORDER BY r.updated_at DESC, r.id DESC
       LIMIT 200`,
      { userId: user.id },
    )
    return attachTaskApprovalSteps(rows.map((row) => approvalTaskPayload(row, view)))
  }
  const rows = await pendingApprovalRequestRows(user)
  return attachTaskApprovalSteps(rows.map((row) => approvalTaskPayload(row, view)))
}

async function requestForUpdate(connection, id) {
  const [rows] = await connection.execute(
    `SELECT r.*, p.employee_name, p.user_id, u.email AS applicant_email,
            u.role AS applicant_role, p.supervisor_employee_id, p.nationality AS applicant_nationality,
            p.annual_leave_entitled, p.annual_leave_entitled_effective_date
     FROM attendance_requests r
     JOIN attendance_employee_profiles p ON p.id = r.employee_id
     LEFT JOIN users u ON u.id = p.user_id
     WHERE r.id = :id
     LIMIT 1
     FOR UPDATE`,
    { id },
  )
  return rows[0] || null
}

// 相连工作日累计（产品裁决 2026-08-28）：当前请假/调休与本人其他有效申请
// （待审或已批准的请假/调休，跨假别也算）日期相连时合并累计，
// 相连总工作日 ≥ 3 天同样触发运营负责人终审。
function datesConnect(prevEnd, nextStart) {
  const prevDate = String(prevEnd || '').slice(0, 10)
  const nextDate = String(nextStart || '').slice(0, 10)
  if (!prevDate || !nextDate) return false
  if (nextDate <= prevDate) return true
  const start = new Date(`${prevDate}T00:00:00Z`).getTime()
  const end = new Date(`${nextDate}T00:00:00Z`).getTime()
  for (let t = start + 86400000; t < end; t += 86400000) {
    const cursor = new Date(t)
    const key = cursor.toISOString().slice(0, 10)
    const day = cursor.getUTCDay()
    const isWorkingDay = !(day === 0 || day === 6 || legalHolidayCache.has(key)) || makeupWorkdayCache.has(key)
    if (isWorkingDay) return false
  }
  return true
}

async function connectedLeaveWorkingDays(connection, request) {
  if (!['leave', 'comp_time'].includes(request.request_type)) return 0
  const [rows] = await connection.execute(
    `SELECT id, start_at, end_at, working_days FROM attendance_requests
     WHERE employee_id = :employeeId AND id <> :id
       AND request_type IN ('leave', 'comp_time')
       AND status IN ('pending_delegate', 'pending_approval', 'pending_supervisor', 'pending_hr', 'pending_vp', 'pending_admin', 'approved')
     ORDER BY start_at`,
    { employeeId: request.employee_id, id: request.id },
  )
  const all = [...rows, { id: Number(request.id), start_at: request.start_at, end_at: request.end_at, working_days: request.working_days }]
    .sort((a, b) => String(a.start_at).localeCompare(String(b.start_at)))
  const chains = []
  for (const item of all) {
    const last = chains[chains.length - 1]
    if (last && datesConnect(last[last.length - 1].end_at, item.start_at)) {
      last.push(item)
    } else {
      chains.push([item])
    }
  }
  const ownChain = chains.find((chain) => chain.some((item) => Number(item.id) === Number(request.id))) || []
  return ownChain.reduce((sum, item) => sum + Number(item.working_days || 0), 0)
}

// 组联动加载：带 batch_id 的申请（同工单加班的路+工作，specs/003）在审批/驳回/撤回/作废上视为一体，
// 任一条目的动作都扩展到整组（同事务内逐条处理，终态条目由调用点跳过）。无 batch_id 返回单例。
async function batchRequestsForUpdate(connection, request) {
  if (!request.batch_id) return [request]
  const [rows] = await connection.execute(
    `SELECT r.*, p.employee_name, p.user_id, u.email AS applicant_email,
            u.role AS applicant_role, p.supervisor_employee_id
     FROM attendance_requests r
     JOIN attendance_employee_profiles p ON p.id = r.employee_id
     LEFT JOIN users u ON u.id = p.user_id
     WHERE r.batch_id = :batchId
     ORDER BY r.id
     FOR UPDATE`,
    { batchId: request.batch_id },
  )
  return rows.length ? rows : [request]
}

async function insertApprovalSteps(connection, requestId, steps) {
  for (let index = 0; index < steps.length; index += 1) {
    const step = steps[index]
    await connection.execute(
      `INSERT INTO attendance_request_approvals
         (request_id, step_type, step_order, assignee_employee_id, assignee_role, status)
       VALUES
         (:requestId, :stepType, :stepOrder, :assigneeEmployeeId, :assigneeRole, :status)`,
      {
        requestId,
        stepType: step.stepType,
        stepOrder: index + 1,
        assigneeEmployeeId: step.assigneeEmployeeId,
        assigneeRole: step.assigneeRole,
        status: index === 0 ? 'pending' : 'waiting',
      },
    )
  }
}

async function submitRequest(req, res) {
  await ensureSchema()
  assertAttendanceApplicantRole(req.user.role)
  const id = Number(req.params.id)
  if (!id) throw badRequest('申请 ID 不正确')
  const result = await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    const workflowVersion = Number(request.workflow_version || 1)
    if (![2, 3, 4].includes(workflowVersion) || request.status !== 'draft') throw badRequest('当前申请不能提交')
    if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以提交草稿')

    // 草稿提交时允许顺带更新事由/申请说明：继续提交场景在抽屉中补写或修改的事由随提交落库
    if (req.body && Object.prototype.hasOwnProperty.call(req.body, 'reason')) {
      await connection.execute('UPDATE attendance_requests SET reason = :reason WHERE id = :id', { id, reason: nullableText(req.body.reason) })
    }

    // 司机豁免代理人（2026-11-06 佬裁决；2026-11-12 补上 submit 环节的豁免，此前只在 create 豁免导致司机卡提交）
    if (request.request_type !== 'overtime' && !request.delegate_employee_id && !DELEGATE_EXEMPT_ROLES.has(req.user.role)) throw badRequest('请选择代理人')
    if (['leave', 'comp_time'].includes(request.request_type)) {
      // 代理期间禁止休假：提交草稿时复核（草稿可能创建于规则生效前）
      const [agencyRows] = await connection.execute(
        `SELECT r.id FROM attendance_requests r
         WHERE r.delegate_employee_id = :employeeId AND r.id <> :id
           AND r.status IN ('pending_delegate', 'pending_approval', 'pending_supervisor', 'pending_hr', 'pending_vp', 'pending_admin', 'approved')
           AND NOT (r.end_at < :startAt OR r.start_at > :endAt)
         LIMIT 1`,
        { employeeId: request.employee_id, id: request.id, startAt: request.start_at, endAt: request.end_at },
      )
      if (agencyRows.length) throw badRequest('您在所选时段已被指定为代理人，代理期间不能申请休假')
    }
    if (request.request_type === 'leave') {
      const conflict = await findConflictingLeave(
        async (sql, params) => {
          const [rows] = await connection.execute(sql, params)
          return rows
        },
        {
          employeeId: request.delegate_employee_id,
          startAt: request.start_at,
          endAt: request.end_at,
        },
      )
      if (conflict) throw badRequest('所选代理人在申请时段已有请假，请选择其他代理人')
    }
    if (request.request_type === 'leave') {
      if (request.leave_type === 'annual') {
        const todayKey = shanghaiDateKey()
        const startDateKey = normalizeDateKey(request.start_at) || todayKey
        if (!isAnnualLeaveEntitledOn(request, todayKey) || !isAnnualLeaveEntitledOn(request, startDateKey)) {
          throw badRequest('当前员工档案已设为无特休权益，不可提交特休申请')
        }
      }
      // 假别表驱动（spec 004）：提交草稿时刷新快照（假别文案可能在草稿期间被管理员调整），并按表字段校验证明要求
      const leaveTypeRows = await leaveTypeMap()
      const leaveTypeRow = leaveTypeRows.get(request.leave_type) || null
      await connection.execute(
        'UPDATE attendance_requests SET leave_type_label = :label, leave_reference_days = :referenceDays, leave_policy_note = :policyNote WHERE id = :id',
        {
          id: request.id,
          label: leaveTypeRow ? leaveTypeRow.label : request.leave_type_label || null,
          referenceDays: leaveTypeRow ? leaveTypeRow.reference_days : request.leave_reference_days || null,
          policyNote: leaveTypeRow ? leaveTypeRow.policy_note : request.leave_policy_note || null,
        },
      )
      if (leaveTypeRow && leaveTypeRow.requires_proof) {
        const [proofRows] = await connection.execute(
          `SELECT COUNT(*) AS proof_count
           FROM files
           WHERE owner_type = 'attendance_request'
             AND owner_id = :requestId
             AND purpose = 'leave_proof'`,
          { requestId: request.id },
        )
        if (!Number(proofRows[0]?.proof_count || 0)) throw badRequest(`${leaveTypeRow.label}必须上传证明`)
      }
    }

    let steps
    if (workflowVersion >= 4) {
      // v4：提交时按当前直属主管映射实时推导审批链（配置变更对未提交草稿即时生效）
      const supervisorRole = await supervisorRoleForApplicantRoleConnection(connection, request.applicant_role)
      const connectedDays = await connectedLeaveWorkingDays(connection, request)
      steps = buildApprovalSteps({
        applicantRole: request.applicant_role,
        requestType: request.request_type,
        workingDays: Number(request.working_days || 0),
        supervisorRole,
        workflowVersion,
        delegateEmployeeId: request.delegate_employee_id,
        applicantNationality: request.applicant_nationality,
        connectedLongLeave: connectedDays >= 3,
      })
      await assertApprovalRolesAvailable(connection, approvalRolesFromSteps(steps), request.submitted_by)
    } else if (workflowVersion >= 3) {
      const approvalRoles = await approvalRolesForApplicantRoleConnection(connection, request.applicant_role)
      steps = buildApprovalSteps({
        requestType: request.request_type,
        workingDays: Number(request.working_days || 0),
        delegateEmployeeId: request.delegate_employee_id,
        approvalRoles,
        workflowVersion,
      })
      await assertApprovalRolesAvailable(connection, approvalRolesFromSteps(steps), request.submitted_by)
    } else {
      steps = buildApprovalSteps({
        requestType: request.request_type,
        workingDays: Number(request.working_days || 0),
        delegateEmployeeId: request.delegate_employee_id,
        supervisorRole: request.supervisor_role,
      })
    }
    if (!steps.length) throw badRequest('审批流程不能为空')
    await insertApprovalSteps(connection, request.id, steps)
    const status = requestStatusForStep(steps[0].stepType)
    // 重提轮次累加（spec 020）：通知 eventKey 幂等键按轮次区分，撤回/驳回后重提的邮件不被唯一键吞掉
    const nextCycle = Number(request.submit_count || 0) + 1
    await connection.execute(
      `UPDATE attendance_requests
       SET status = :status,
           submit_count = :cycle
       WHERE id = :id`,
      { id: request.id, status, cycle: nextCycle },
    )
    if (request.request_type === 'leave') {
      await queueSubmittedLeaveNotifications(connection, { ...request, submit_count: nextCycle }, steps)
    }
    // 上线初期旁观通知（全类型：请假/调休/加班提交即抄送 Cindy，见 attendance-notifications.js）
    await queueObserverNotification(connection, { ...request, submit_count: nextCycle })
    return { status }
  })
  res.json({ ok: true, status: result.status })
}

async function insertLedger(connection, request, deltaHours, balanceType, action, note, userId) {
  await connection.execute(
    `INSERT INTO attendance_balance_ledger
       (employee_id, request_id, balance_type, delta_hours, action, note, created_by)
     VALUES
       (:employeeId, :requestId, :balanceType, :deltaHours, :action, :note, :createdBy)`,
    {
      employeeId: request.employee_id,
      requestId: request.id,
      balanceType,
      deltaHours,
      action,
      note,
      createdBy: userId,
    },
  )
}

async function balanceHours(connection, employeeId, balanceType) {
  const [rows] = await connection.execute(
    `SELECT COALESCE(SUM(delta_hours), 0) AS balance_hours
     FROM attendance_balance_ledger
     WHERE employee_id = :employeeId
       AND balance_type = :balanceType`,
    { employeeId, balanceType },
  )
  return Number(rows[0]?.balance_hours || 0)
}

// 非事务场景（如创建申请前置校验）使用的余额查询，口径与 balanceHours 一致
async function queryBalanceHours(employeeId, balanceType) {
  const rows = await query(
    `SELECT COALESCE(SUM(delta_hours), 0) AS balance_hours
     FROM attendance_balance_ledger
     WHERE employee_id = :employeeId
       AND balance_type = :balanceType`,
    { employeeId, balanceType },
  )
  return Number(rows[0]?.balance_hours || 0)
}

async function lockEmployeeBalance(connection, employeeId) {
  const [rows] = await connection.execute(
    `SELECT id
     FROM attendance_employee_profiles
     WHERE id = :employeeId
     LIMIT 1
     FOR UPDATE`,
    { employeeId },
  )
  if (!rows[0]) throw notFound('员工档案不存在')
}

async function applyApprovalLedger(connection, request, userId) {
  const changesBalance = (
    (request.request_type === 'overtime' && request.overtime_result === 'comp_time')
    || request.request_type === 'comp_time'
    || (request.request_type === 'leave' && request.leave_type === 'annual')
  )
  if (changesBalance) await lockEmployeeBalance(connection, request.employee_id)
  if (request.request_type === 'overtime' && request.overtime_result === 'comp_time') {
    await insertLedger(connection, request, Number(request.hours), 'comp_time', 'earn', '加班转调休入账', userId)
  }
  if (request.request_type === 'comp_time') {
    const currentBalance = await balanceHours(connection, request.employee_id, 'comp_time')
    if (currentBalance < Number(request.hours)) throw badRequest('调休余额不足，不能通过终审')
    await insertLedger(connection, request, -Number(request.hours), 'comp_time', 'use', '调休使用', userId)
  }
  if (request.request_type === 'leave' && request.leave_type === 'annual') {
    const annualLeaveDays = annualLeaveDaysFromHours(request.hours)
    const currentBalance = await balanceHours(connection, request.employee_id, 'annual_leave')
    if (currentBalance < annualLeaveDays) throw badRequest('特休余额不足，不能通过终审')
    await insertLedger(connection, request, -annualLeaveDays, 'annual_leave', 'use', '特休使用', userId)
  }
}

async function reverseApprovalLedger(connection, request, userId) {
  await lockEmployeeBalance(connection, request.employee_id)
  const [rows] = await connection.execute(
    `SELECT balance_type, COALESCE(SUM(delta_hours), 0) AS delta_hours
     FROM attendance_balance_ledger
     WHERE request_id = :requestId
       AND action <> 'void'
     GROUP BY balance_type`,
    { requestId: request.id },
  )
  for (const row of rows) {
    const delta = -Number(row.delta_hours || 0)
    if (delta) {
      await insertLedger(connection, request, delta, row.balance_type, 'void', '申请作废冲回', userId)
    }
  }
}

async function pendingApprovalStep(connection, requestId) {
  const [rows] = await connection.execute(
    `SELECT a.*, ep.user_id AS assignee_user_id
     FROM attendance_request_approvals a
     LEFT JOIN attendance_employee_profiles ep ON ep.id = a.assignee_employee_id
     WHERE a.request_id = :requestId
       AND a.status = 'pending'
     ORDER BY a.step_order ASC
     LIMIT 1
     FOR UPDATE`,
    { requestId },
  )
  return rows[0] || null
}

async function nextWaitingApprovalStep(connection, requestId) {
  const [rows] = await connection.execute(
    `SELECT *
     FROM attendance_request_approvals
     WHERE request_id = :requestId
       AND status = 'waiting'
     ORDER BY step_order ASC
     LIMIT 1
     FOR UPDATE`,
    { requestId },
  )
  return rows[0] || null
}

function assertWorkflowStepApprover(step, user, request) {
  // 管理员与行政主管拥有全部考勤权限，可审批任意环节（防止审批链配置的角色无审批权限时申请卡死）；
  // 但申请人不能审批自己的申请
  if (['admin', 'administrative_supervisor'].includes(user.role)) {
    if (Number(request?.submitted_by) === Number(user.id)) throw forbidden('申请人不能审批自己的申请')
    return
  }
  if (step.step_type === 'delegate') {
    if (Number(step.assignee_user_id) !== Number(user.id)) throw forbidden('只有指定代理人可以审批')
    return
  }
  if (Number(request?.workflow_version || 1) >= 3) {
    if (step.step_type !== 'role' || step.assignee_role !== user.role) throw forbidden('当前用户不是此步骤审批人')
    if (Number(request.submitted_by) === Number(user.id)) throw forbidden('申请人不能审批自己的申请')
    return
  }
  if (user.role === 'admin' && ['hr', 'vp'].includes(step.step_type)) return
  if (step.assignee_role !== user.role) throw forbidden('当前用户不是此步骤审批人')
}

async function approveLockedWorkflowStep(connection, request, expectedStepType, user) {
  const step = await pendingApprovalStep(connection, request.id)
  if (!step || step.step_type !== expectedStepType) throw badRequest('当前状态不能执行此审批')
  assertWorkflowStepApprover(step, user, request)
  await connection.execute(
    `UPDATE attendance_request_approvals
     SET status = 'approved',
         approved_by = :userId,
         approved_at = NOW()
     WHERE id = :id`,
    { id: step.id, userId: user.id },
  )

  const next = await nextWaitingApprovalStep(connection, request.id)
  if (next) {
    await connection.execute(
      `UPDATE attendance_request_approvals
       SET status = 'pending'
       WHERE id = :id`,
      { id: next.id },
    )
    const status = requestStatusForStep(next.step_type)
    await connection.execute(
      `UPDATE attendance_requests
       SET status = :status
       WHERE id = :id`,
      { id: request.id, status },
    )
    if (request.request_type === 'leave') {
      await queueNextApprovalNotification(connection, request, next)
    }
    return status
  }

  await applyApprovalLedger(connection, request, user.id)
  await connection.execute(
    `UPDATE attendance_requests
     SET status = 'approved'
     WHERE id = :id`,
    { id: request.id },
  )
  await queueCompletedLeaveNotification(connection, request)
  return 'approved'
}

async function approveWorkflowStep(req, res, expectedStepType, workflowVersions = [2]) {
  await ensureSchema()
  const id = Number(req.params.id)
  const status = await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (!workflowVersions.includes(Number(request.workflow_version || 1))) throw badRequest('申请不属于当前审批流程')
    // 组联动：同批申请一并推进一步审批链（终态跳过），每行各自结算/通知
    const group = await batchRequestsForUpdate(connection, request)
    const actionable = group.filter((item) => !finalStatuses.has(item.status))
    if (!actionable.length) throw badRequest('当前状态不能执行此审批')
    let nextStatus = null
    for (const item of actionable) {
      nextStatus = await approveLockedWorkflowStep(connection, item, expectedStepType, req.user)
    }
    return nextStatus
  })
  res.json({ ok: true, status })
}

async function approveDelegate(req, res) {
  // v4 恢复代理人确认环节（2026-08-28）：delegate 步骤与 v2/v3 同入口
  return approveWorkflowStep(req, res, 'delegate', [2, 3, 4])
}

async function approveHr(req, res) {
  return approveWorkflowStep(req, res, 'hr')
}

async function approveVp(req, res) {
  return approveWorkflowStep(req, res, 'vp')
}

async function approveRole(req, res) {
  // v4 审批链全为 role 步骤（deriveApprovalRoles 自动推导），必须一并放行，
  // 否则 v4 申请在「当前审批步骤已通过」入口报「申请不属于当前审批流程」全员卡死（2026-08-24 事故）
  return approveWorkflowStep(req, res, 'role', [3, 4])
}

async function approveSupervisor(req, res) {
  await ensureSchema()
  const employee = await currentEmployee(req.user.id)
  const id = Number(req.params.id)
  const status = await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (Number(request.workflow_version || 1) === 2) {
      return approveLockedWorkflowStep(connection, request, 'supervisor', req.user)
    }
    if (request.status !== 'pending_supervisor') throw badRequest('当前状态不能主管审批')
    const isRoleSupervisor = request.supervisor_role && request.supervisor_role === req.user.role
    const isLegacySupervisor = !request.supervisor_role && employee && Number(request.supervisor_employee_id) === Number(employee.id)
    if (!isRoleSupervisor && !isLegacySupervisor) throw forbidden('只有对应审批角色可以审批')
    await connection.execute(
      `UPDATE attendance_requests
       SET status = 'pending_admin',
           supervisor_approved_by = :userId,
           supervisor_approved_at = NOW()
       WHERE id = :id`,
      { id, userId: req.user.id },
    )
    return 'pending_admin'
  })
  res.json({ ok: true, status })
}

async function approveAdmin(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.admin.approve')) throw forbidden()
  const id = Number(req.params.id)
  await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (Number(request.workflow_version || 1) === 2) throw badRequest('新版申请请使用人事或副总审批')
    if (request.status !== 'pending_admin') throw badRequest('当前状态不能行政审批')
    await applyApprovalLedger(connection, request, req.user.id)
    await connection.execute(
      `UPDATE attendance_requests
       SET status = 'approved',
           admin_approved_by = :userId,
           admin_approved_at = NOW()
       WHERE id = :id`,
      { id, userId: req.user.id },
    )
    await queueCompletedLeaveNotification(connection, request)
  })
  res.json({ ok: true })
}

async function rejectRequest(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  const reason = nullableText(req.body?.reason)
  const employee = await currentEmployee(req.user.id)
  await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (finalStatuses.has(request.status)) throw badRequest('当前状态不能驳回')
    // v4 与 v2/v3 同样走步骤表驳回，不能落到下方 v1 老路径（会因状态不匹配误报 403）
    if ([2, 3, 4].includes(Number(request.workflow_version || 1))) {
      const step = await pendingApprovalStep(connection, request.id)
      if (!step) throw badRequest('当前申请没有待审批步骤')
      assertWorkflowStepApprover(step, req.user, request)
      // 组联动：同批申请以同一原因一并驳回（终态或无待审步骤的跳过），各自发驳回通知
      const group = await batchRequestsForUpdate(connection, request)
      for (const item of group) {
        if (finalStatuses.has(item.status)) continue
        const itemStep = item.id === request.id ? step : await pendingApprovalStep(connection, item.id)
        if (!itemStep) continue
        await connection.execute(
          `UPDATE attendance_request_approvals
           SET status = 'rejected',
               rejected_by = :userId,
               rejected_at = NOW(),
               rejected_reason = :reason
           WHERE id = :id`,
          { id: itemStep.id, userId: req.user.id, reason },
        )
        // 其余待审步骤标 skipped（spec 020：驳回回草稿可修改重提，轨迹保留）
        await connection.execute(
          `UPDATE attendance_request_approvals
           SET status = 'skipped', rejected_reason = '审批驳回'
           WHERE request_id = :id AND status IN ('pending', 'waiting')`,
          { id: item.id },
        )
        // spec 020：驳回不再终态，回到草稿由申请人修改后原条重新提交；驳回人/原因保留展示。
        // 例外（2026-12-25 佬实测）：加班由工单时段带入不支持编辑，回草稿只会占住时段
        //（usedOvertimeSegments 不豁免 draft）且无法修改——直接终态 rejected 释放时段
        await connection.execute(
          `UPDATE attendance_requests
           SET status = :targetStatus,
               rejected_by = :userId,
               rejected_at = NOW(),
               rejected_reason = :reason
           WHERE id = :id`,
          { id: item.id, userId: req.user.id, reason, targetStatus: item.request_type === 'overtime' ? 'rejected' : 'draft' },
        )
        await queueRejectedLeaveNotification(connection, item, req.user, reason)
      }
      return
    }
    const isRoleSupervisor = request.status === 'pending_supervisor' && request.supervisor_role && request.supervisor_role === req.user.role
    const isLegacySupervisor = request.status === 'pending_supervisor' && !request.supervisor_role && employee && Number(request.supervisor_employee_id) === Number(employee.id)
    const isSupervisor = isRoleSupervisor || isLegacySupervisor
    const isAdmin = request.status === 'pending_admin' && await hasPermission(req.user.role, 'attendance.admin.approve')
    if (!isSupervisor && !isAdmin) throw forbidden()
    // spec 020：v1 老路径同样驳回回草稿
    await connection.execute(
      `UPDATE attendance_requests
       SET status = 'draft',
           rejected_by = :userId,
           rejected_at = NOW(),
           rejected_reason = :reason
       WHERE id = :id`,
      { id, userId: req.user.id, reason },
    )
    await queueRejectedLeaveNotification(connection, request, req.user, reason)
  })
  res.json({ ok: true })
}

async function withdrawRequest(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  // 撤回原因选填（2026-11-12 佬裁决：自查自纠场景不强制，给了就留痕）
  const reason = nullableText(req.body?.reason)
  await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    // spec 020：审批中撤回回到草稿（可修改后原条重新提交），不再终态
    const withdrawable = ['pending_delegate', 'pending_approval', 'pending_supervisor', 'pending_hr', 'pending_vp', 'pending_admin']
    // 草稿丢弃（2026-11-12 补充）：draft 无待审步骤，撤回即终态 withdrawn，不通知任何人；
    // 覆盖加班草稿场景——加班由工单带入不支持编辑，撤回/驳回回草稿后只能重提或丢弃
    if (request.status === 'draft') {
      if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以撤回')
      const draftGroup = await batchRequestsForUpdate(connection, request)
      for (const item of draftGroup) {
        if (item.status !== 'draft') continue
        await connection.execute(
          `UPDATE attendance_requests
           SET status = 'withdrawn',
               withdrawn_by = :userId,
               withdrawn_at = NOW(),
               withdraw_reason = :reason
           WHERE id = :id`,
          { id: item.id, userId: req.user.id, reason },
        )
      }
      return
    }
    if (!withdrawable.includes(request.status)) {
      throw badRequest('当前状态不能撤回')
    }
    if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以撤回')
    // 组联动：同批申请中可撤回的条目一并撤回（终态/不可撤回状态跳过）
    const group = await batchRequestsForUpdate(connection, request)
    for (const item of group) {
      if (!withdrawable.includes(item.status)) continue
      // 通知当前环节处理人（标 skipped 前取出 pending 步骤）
      const currentStep = await pendingApprovalStep(connection, item.id)
      await connection.execute(
        `UPDATE attendance_request_approvals
         SET status = 'skipped', rejected_reason = :skipReason
         WHERE request_id = :id AND status IN ('pending', 'waiting')`,
        { id: item.id, skipReason: reason ? `申请人撤回：${reason}` : '申请人撤回' },
      )
      // spec 020：审批中撤回回到草稿（可修改后原条重新提交）。
      // 例外（2026-12-25 佬实测）：加班由工单时段带入不支持编辑，回草稿只会占住时段
      //（usedOvertimeSegments 不豁免 draft）且无法修改——直接终态 withdrawn 释放时段
      await connection.execute(
        `UPDATE attendance_requests
         SET status = :targetStatus,
             withdrawn_by = :userId,
             withdrawn_at = NOW(),
             withdraw_reason = :reason
         WHERE id = :id`,
        { id: item.id, userId: req.user.id, reason, targetStatus: item.request_type === 'overtime' ? 'withdrawn' : 'draft' },
      )
      await queueWithdrawnLeaveNotification(connection, item, currentStep, reason)
    }
  })
  res.json({ ok: true })
}

async function voidRequest(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.admin.approve')) throw forbidden()
  const id = Number(req.params.id)
  const reason = nullableText(req.body?.reason)
  // 作废会回滚余额台账，必须留原因备查（此前前端不传导致 void_reason 恒为 NULL）
  if (!reason) throw badRequest('请填写作废原因')
  await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (request.status !== 'approved') throw badRequest('只有已通过申请可以作废')
    // 组联动：同批已批准条目逐一回滚台账并作废（未批准条目跳过）
    const group = await batchRequestsForUpdate(connection, request)
    for (const item of group) {
      if (item.status !== 'approved') continue
      await reverseApprovalLedger(connection, item, req.user.id)
      await connection.execute(
        `UPDATE attendance_requests
         SET status = 'voided',
             voided_by = :userId,
             voided_at = NOW(),
             void_reason = :reason
         WHERE id = :id`,
        { id: item.id, userId: req.user.id, reason },
      )
    }
  })
  res.json({ ok: true })
}

// 调休仅工程师/司机有（产品口径 2026-09-04）：其他角色拒绝调休余额调整
async function assertCompTimeRole(connection, employeeId, balanceType) {
  if (balanceType !== 'comp_time') return
  const [rows] = await connection.execute(
    `SELECT u.role
     FROM attendance_employee_profiles p
     LEFT JOIN users u ON u.id = p.user_id
     WHERE p.id = :employeeId`,
    { employeeId },
  )
  const role = String(rows[0]?.role || '')
  if (!['engineer', 'driver'].includes(role)) throw badRequest('该员工无调休余额（仅工程师/司机有调休）')
}

async function adjustBalance(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.manage')) throw forbidden()
  const employeeId = Number(req.params.id)
  const balanceType = text(req.body?.balanceType)
  if (!['annual_leave', 'comp_time'].includes(balanceType)) throw badRequest('余额类型不正确')
  const body = req.body || {}
  const note = nullableText(body.note)
  const unit = balanceType === 'annual_leave' ? '天' : '小时'
  const targetKey = balanceType === 'annual_leave' ? 'targetDays' : 'targetHours'

  // 目标值模式（2026-09-04 佬裁决：直接“设定为”目标余额，不再让行政做加减心算）：
  // 服务端在余额锁内读台账算差额入账，杜绝并发下按旧余额算错差额
  if (Object.prototype.hasOwnProperty.call(body, targetKey)) {
    const target = Number(body[targetKey])
    if (!Number.isFinite(target) || target < 0) throw badRequest('目标余额不正确（不能为负数）')
    assertHalfUnit(target, balanceType === 'annual_leave' ? '特休余额' : '调休余额')
    const result = { ok: true, unchanged: false, delta: 0 }
    await transaction(async (connection) => {
      await lockEmployeeBalance(connection, employeeId)
      await assertCompTimeRole(connection, employeeId, balanceType)
      const [rows] = await connection.execute(
        `SELECT COALESCE(SUM(delta_hours), 0) AS balance
         FROM attendance_balance_ledger
         WHERE employee_id = :employeeId AND balance_type = :balanceType`,
        { employeeId, balanceType },
      )
      const current = Number(rows[0]?.balance || 0)
      const delta = roundBalance(target - current)
      if (delta === 0) {
        result.unchanged = true
        return
      }
      result.delta = delta
      await connection.execute(
        `INSERT INTO attendance_balance_ledger
           (employee_id, request_id, balance_type, delta_hours, action, note, created_by)
         VALUES
           (:employeeId, NULL, :balanceType, :delta, 'adjust', :note, :createdBy)`,
        { employeeId, balanceType, delta, note: `${note || '余额设定'}（设定为 ${target} ${unit}，原 ${roundBalance(current)} ${unit}）`, createdBy: req.user.id },
      )
    })
    res.json(result)
    return
  }

  // 差额模式（历史兼容，新前端已不再使用）
  const hasDeltaDays = Object.prototype.hasOwnProperty.call(body, 'deltaDays')
  const deltaAmount = balanceType === 'annual_leave'
    ? Number(hasDeltaDays ? body.deltaDays : Number(body.deltaHours) / WORK_HOURS_PER_DAY)
    : Number(body.deltaHours)
  if (!Number.isFinite(deltaAmount) || deltaAmount === 0) {
    throw badRequest(balanceType === 'annual_leave' ? '调整天数不能为 0' : '调整小时数不能为 0')
  }
  if (balanceType === 'annual_leave') {
    assertHalfUnit(deltaAmount, '年假调整')
  } else {
    assertHalfUnit(deltaAmount, '调休调整')
  }
  await transaction(async (connection) => {
    await lockEmployeeBalance(connection, employeeId)
    await assertCompTimeRole(connection, employeeId, balanceType)
    await connection.execute(
      `INSERT INTO attendance_balance_ledger
         (employee_id, request_id, balance_type, delta_hours, action, note, created_by)
       VALUES
         (:employeeId, NULL, :balanceType, :deltaHours, 'adjust', :note, :createdBy)`,
      { employeeId, balanceType, deltaHours: roundBalance(deltaAmount), note, createdBy: req.user.id },
    )
  })
  res.json({ ok: true })
}

// 批量初始化余额：把选中员工的特休/调休余额设定为绝对值，差额以 adjust 流水入账（保持台账可追溯）
async function batchInitBalance(req, res) {
  await ensureSchema()
  if (!await hasPermission(req.user.role, 'attendance.manage')) throw forbidden()
  const balanceType = text(req.body?.balanceType)
  if (!['annual_leave', 'comp_time'].includes(balanceType)) throw badRequest('余额类型不正确')
  const target = Number(req.body?.target)
  if (!Number.isFinite(target) || target < 0) throw badRequest('目标余额不正确（不能为负数）')
  assertHalfUnit(target, balanceType === 'annual_leave' ? '特休余额' : '调休余额')
  const employeeIds = Array.isArray(req.body?.employeeIds)
    ? [...new Set(req.body.employeeIds.map(Number).filter(Number.isFinite))]
    : []
  if (!employeeIds.length) throw badRequest('请先选择员工')
  if (employeeIds.length > 200) throw badRequest('单次最多批量设置 200 人')
  const note = nullableText(req.body?.note)
  const unit = balanceType === 'annual_leave' ? '天' : '小时'
  let initialized = 0
  let skipped = 0
  for (const employeeId of employeeIds) {
    await transaction(async (connection) => {
      await lockEmployeeBalance(connection, employeeId)
      const [rows] = await connection.execute(
        `SELECT COALESCE(SUM(delta_hours), 0) AS balance
         FROM attendance_balance_ledger
         WHERE employee_id = :employeeId AND balance_type = :balanceType`,
        { employeeId, balanceType },
      )
      const current = Number(rows[0]?.balance || 0)
      const delta = roundBalance(target - current)
      if (delta === 0) { skipped += 1; return }
      await connection.execute(
        `INSERT INTO attendance_balance_ledger
           (employee_id, request_id, balance_type, delta_hours, action, note, created_by)
         VALUES
           (:employeeId, NULL, :balanceType, :delta, 'adjust', :note, :createdBy)`,
        { employeeId, balanceType, delta, note: `${note || '批量初始化'}（设定为 ${target} ${unit}，原 ${roundBalance(current)} ${unit}）`, createdBy: req.user.id },
      )
      initialized += 1
    })
  }
  res.json({ ok: true, initialized, skipped })
}

async function monthlyReport(req, res) {
  await ensureSchema()
  const month = /^\d{4}-\d{2}$/.test(text(req.query.month)) ? text(req.query.month) : new Date().toISOString().slice(0, 7)
  const rows = await query(
    `SELECT p.id AS employee_id, p.employee_name,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'leave' AND r.leave_type = 'annual' THEN r.hours ELSE 0 END), 0) AS annual_leave_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'leave' AND r.leave_type = 'sick' THEN r.hours ELSE 0 END), 0) AS sick_leave_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'leave' AND r.leave_type = 'personal' THEN r.hours ELSE 0 END), 0) AS personal_leave_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'leave' AND r.leave_type = 'marriage' THEN r.hours ELSE 0 END), 0) AS marriage_leave_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'leave' AND r.leave_type = 'bereavement' THEN r.hours ELSE 0 END), 0) AS bereavement_leave_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'overtime' THEN r.hours ELSE 0 END), 0) AS overtime_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'overtime' AND r.overtime_result = 'comp_time' THEN r.hours ELSE 0 END), 0) AS overtime_to_comp_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'overtime' AND r.overtime_result = 'pay' THEN r.hours ELSE 0 END), 0) AS overtime_to_pay_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'overtime' AND r.overtime_result = 'pay' AND r.overtime_day_type = 'legal_holiday' THEN r.hours ELSE 0 END), 0) AS legal_holiday_overtime_pay_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'overtime' AND r.overtime_result = 'pay' THEN r.hours * COALESCE(r.overtime_pay_multiplier, 1) ELSE 0 END), 0) AS overtime_pay_weighted_hours,
            COALESCE(SUM(CASE WHEN r.status = 'approved' AND r.request_type = 'comp_time' THEN r.hours ELSE 0 END), 0) AS comp_time_used_hours,
            COALESCE((SELECT SUM(l.delta_hours) FROM attendance_balance_ledger l WHERE l.employee_id = p.id AND l.balance_type = 'annual_leave'), 0) AS annual_leave_balance_days,
            COALESCE((SELECT SUM(l.delta_hours) FROM attendance_balance_ledger l WHERE l.employee_id = p.id AND l.balance_type = 'comp_time'), 0) AS comp_time_balance_hours
     FROM attendance_employee_profiles p
     LEFT JOIN attendance_requests r ON r.employee_id = p.id AND DATE_FORMAT(r.start_at, '%Y-%m') = :month
     WHERE p.attendance_enabled = 1
     GROUP BY p.id, p.employee_name
     ORDER BY p.employee_name ASC, p.id ASC`,
    { month },
  )
  // 假别动态聚合（spec 004）：自定义/新假别无需改 SQL 即可出列，前端按 leaveTypes meta 动态渲染
  const leaveTypeRows = await leaveTypeMap()
  const leaveHoursRows = await query(
    `SELECT employee_id, leave_type, COALESCE(SUM(hours), 0) AS leave_hours
     FROM attendance_requests
     WHERE status = 'approved' AND request_type = 'leave' AND leave_type IS NOT NULL
       AND DATE_FORMAT(start_at, '%Y-%m') = :month
     GROUP BY employee_id, leave_type`,
    { month },
  )
  const leaveHoursMap = new Map()
  for (const row of leaveHoursRows) {
    const bucket = leaveHoursMap.get(Number(row.employee_id)) || {}
    bucket[row.leave_type] = Number(row.leave_hours || 0)
    leaveHoursMap.set(Number(row.employee_id), bucket)
  }
  const quotaUsage = await leaveQuotaUsageYtd(rows.map((row) => Number(row.employee_id)), Number(month.slice(0, 4)), leaveTypeRows)
  res.json({ month, leaveTypes: [...leaveTypeRows.values()].map(leaveTypePayload), items: rows.map((row) => ({
    employeeId: row.employee_id,
    employeeName: row.employee_name,
    annualLeaveDays: annualLeaveDaysFromHours(row.annual_leave_hours),
    annualLeaveHours: Number(row.annual_leave_hours || 0),
    sickLeaveHours: Number(row.sick_leave_hours || 0),
    sickLeaveYtd: quotaUsage.get(`${Number(row.employee_id)}:sick`) || null,
    leaveTypeHours: leaveHoursMap.get(Number(row.employee_id)) || {},
    personalLeaveHours: Number(row.personal_leave_hours || 0),
    marriageLeaveHours: Number(row.marriage_leave_hours || 0),
    bereavementLeaveHours: Number(row.bereavement_leave_hours || 0),
    overtimeHours: Number(row.overtime_hours || 0),
    overtimeToCompHours: Number(row.overtime_to_comp_hours || 0),
    overtimeToPayHours: Number(row.overtime_to_pay_hours || 0),
    legalHolidayOvertimePayHours: Number(row.legal_holiday_overtime_pay_hours || 0),
    overtimePayWeightedHours: Number(row.overtime_pay_weighted_hours || 0),
    compTimeUsedHours: Number(row.comp_time_used_hours || 0),
    annualLeaveBalanceDays: Number(row.annual_leave_balance_days || 0),
    annualLeaveBalanceHours: roundBalance(Number(row.annual_leave_balance_days || 0) * WORK_HOURS_PER_DAY),
    compTimeBalanceHours: Number(row.comp_time_balance_hours || 0),
  })) })
}

async function myBalanceLedger(req, res) {
  await ensureSchema()
  await syncUserProfiles()
  const profiles = await query(
    'SELECT id FROM attendance_employee_profiles WHERE user_id = :userId LIMIT 1',
    { userId: req.user.id },
  )
  const profile = profiles[0]
  if (!profile) return res.json({ items: [] })
  const rows = await query(
    `SELECT l.id, l.request_id, l.balance_type, l.delta_hours, l.action, l.note, l.created_at,
            r.request_type, r.leave_type, r.overtime_result, r.hours AS request_hours, r.start_at, r.end_at, r.status AS request_status,
            cp.employee_name AS created_by_name, cu.username AS created_by_username
     FROM attendance_balance_ledger l
     LEFT JOIN attendance_requests r ON r.id = l.request_id
     LEFT JOIN users cu ON cu.id = l.created_by
     LEFT JOIN attendance_employee_profiles cp ON cp.user_id = l.created_by
     WHERE l.employee_id = :employeeId
     ORDER BY l.created_at ASC, l.id ASC`,
    { employeeId: profile.id },
  )
  const running = {}
  const items = rows.map((row) => {
    const balanceType = String(row.balance_type || '')
    const delta = roundBalance(Number(row.delta_hours || 0))
    running[balanceType] = roundBalance(Number(running[balanceType] || 0) + delta)
    return {
      id: row.id,
      balanceType,
      action: String(row.action || ''),
      delta,
      balanceAfter: running[balanceType],
      note: row.note || '',
      createdAt: row.created_at,
      createdByName: row.created_by_name || row.created_by_username || '',
      request: row.request_id ? {
        id: row.request_id,
        requestType: row.request_type,
        leaveType: row.leave_type,
        overtimeResult: row.overtime_result,
        hours: Number(row.request_hours || 0),
        startAt: row.start_at,
        endAt: row.end_at,
        status: row.request_status,
      } : null,
    }
  })
  items.reverse()
  res.json({ items })
}

// 催办（spec 007）：手动催办与超时自动提醒各自节流 24 小时
const REMINDER_INTERVAL_HOURS = 24
const STALE_APPROVAL_HOURS = 24

function hoursSince(value) {
  if (!value) return Infinity
  const time = value instanceof Date
    ? value.getTime()
    : new Date(String(value).replace(' ', 'T')).getTime()
  if (!Number.isFinite(time)) return Infinity
  return (Date.now() - time) / 3600000
}

// 当前待审环节（status='pending' 的最小 step_order）
async function currentPendingStepConnection(connection, requestId) {
  const [rows] = await connection.execute(
    `SELECT step_type, step_order, assignee_role, assignee_employee_id
     FROM attendance_request_approvals
     WHERE request_id = :requestId AND status = 'pending'
     ORDER BY step_order ASC, id ASC
     LIMIT 1`,
    { requestId },
  )
  return rows[0] || null
}

// 当前环节进入待审的时间：前一环节的审批时间，首环节回退到提交时间
async function stepPendingSinceConnection(connection, requestId, stepOrder) {
  const [rows] = await connection.execute(
    `SELECT MAX(approved_at) AS last_approved_at
     FROM attendance_request_approvals
     WHERE request_id = :requestId AND step_order < :stepOrder AND status = 'approved'`,
    { requestId, stepOrder: Number(stepOrder || 0) },
  )
  return rows[0]?.last_approved_at || null
}

// 员工手动催办：仅申请人本人、仅审批中状态、24h 节流
async function remindRequest(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  let remindedAt = null
  await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以催办')
    if (!String(request.status).startsWith('pending_')) throw badRequest('当前状态不在审批中，无需催办')
    if (request.last_reminded_at && hoursSince(request.last_reminded_at) < REMINDER_INTERVAL_HOURS) {
      throw badRequest('24 小时内已催过，请稍后再试')
    }
    const step = await currentPendingStepConnection(connection, id)
    if (!step) throw badRequest('当前状态不在审批中，无需催办')
    const since = await stepPendingSinceConnection(connection, id, step.step_order) || request.submitted_at || request.created_at
    await queueReminderNotification(connection, request, step, { kind: 'manual', waitingHours: hoursSince(since) })
    await connection.execute(
      'UPDATE attendance_requests SET last_reminded_at = NOW() WHERE id = :id',
      { id },
    )
    remindedAt = new Date().toISOString()
  })
  res.json({ ok: true, remindedAt })
}

// 超时自动提醒（调度器每小时调用）：当前环节停留超 24h 且 24h 内未自动提醒过
async function processStaleApprovalReminders(limit = 50) {
  await ensureSchema()
  const rows = await query(
    `SELECT r.*, a.step_type, a.step_order, a.assignee_role, a.assignee_employee_id,
            (SELECT MAX(a2.approved_at) FROM attendance_request_approvals a2
             WHERE a2.request_id = r.id AND a2.step_order < a.step_order AND a2.status = 'approved') AS prev_approved_at
     FROM attendance_requests r
     JOIN attendance_request_approvals a ON a.request_id = r.id AND a.status = 'pending'
     WHERE r.status LIKE 'pending\_%'
       AND a.step_order = (SELECT MIN(a3.step_order) FROM attendance_request_approvals a3
                           WHERE a3.request_id = r.id AND a3.status = 'pending')
       AND (r.last_auto_reminded_at IS NULL OR r.last_auto_reminded_at < NOW() - INTERVAL ${REMINDER_INTERVAL_HOURS} HOUR)
     ORDER BY r.submitted_at ASC
     LIMIT ${Math.max(1, Number(limit) || 50)}`
  )
  let reminded = 0
  for (const row of rows) {
    const since = row.prev_approved_at || row.submitted_at || row.created_at
    const waitingHours = hoursSince(since)
    if (waitingHours < STALE_APPROVAL_HOURS) continue
    await transaction(async (connection) => {
      await queueReminderNotification(connection, row, row, { kind: 'auto', waitingHours })
      await connection.execute(
        'UPDATE attendance_requests SET last_auto_reminded_at = NOW() WHERE id = :id',
        { id: row.id },
      )
    })
    reminded += 1
  }
  return { scanned: rows.length, reminded }
}

// 团队请假日历（spec 006-C）：当月已批准的请假/调休条目，全员考勤用户可见（内部透明，佬 2026-09-03 裁决）
async function teamCalendar(req, res) {
  await ensureSchema()
  const month = text(req.query.month)
  if (!/^\d{4}-\d{2}$/.test(month)) throw badRequest('月份格式不正确（YYYY-MM）')
  const [year, mon] = month.split('-').map(Number)
  if (mon < 1 || mon > 12) throw badRequest('月份格式不正确（YYYY-MM）')
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate()
  const rows = await query(
    `SELECT r.id, r.employee_id, p.employee_name, r.request_type, r.leave_type,
            r.start_at, r.end_at, r.hours, r.working_days
     FROM attendance_requests r
     JOIN attendance_employee_profiles p ON p.id = r.employee_id
     WHERE r.status = 'approved'
       AND r.request_type IN ('leave', 'comp_time')
       AND r.start_at <= :monthEnd
       AND r.end_at >= :monthStart
     ORDER BY p.employee_name ASC, r.start_at ASC`,
    { monthStart: `${month}-01 00:00:00`, monthEnd: `${month}-${String(lastDay).padStart(2, '0')} 23:59:59` },
  )
  res.json({
    month,
    items: rows.map((row) => ({
      id: row.id,
      employeeId: row.employee_id,
      employeeName: row.employee_name,
      requestType: row.request_type,
      leaveType: row.leave_type,
      startAt: toIsoMinute(row.start_at),
      endAt: toIsoMinute(row.end_at),
      hours: Number(row.hours || 0),
      workingDays: row.working_days === null || row.working_days === undefined ? null : Number(row.working_days),
    })),
  })
}


// ===== 年末/季末结算（spec 005 v3，佬 2026-09-03） =====

// 调休季末清零预览：当季入账在下一季末到期；FIFO 口径剩余 = max(0, 当季入账 − max(0, 当季起使用 − 季初结余))
// 口径 2026-09-04 佬裁决：入账/消耗按正负号判定（不再只看 earn/use），
// 行政手动设定（adjust）同样按创建日所在季度归属、次季末清零
async function compExpiryMapForQuarter(employeeIds, year, quarter) {
  const result = new Map()
  if (!employeeIds.length) return result
  const range = quarterRange(year, quarter)
  const params = { start: range.start, end: range.end }
  const idList = employeeIds.map((id, index) => {
    params[`emp${index}`] = Number(id)
    return `:emp${index}`
  })
  const rows = await query(
    `SELECT employee_id,
            COALESCE(SUM(CASE WHEN delta_hours > 0 AND created_at >= :start AND created_at <= :end THEN delta_hours ELSE 0 END), 0) AS earned_quarter,
            COALESCE(SUM(CASE WHEN delta_hours < 0 AND created_at >= :start THEN delta_hours ELSE 0 END), 0) AS used_since_quarter,
            COALESCE(SUM(CASE WHEN created_at < :start THEN delta_hours ELSE 0 END), 0) AS pool_before
     FROM attendance_balance_ledger
     WHERE balance_type = 'comp_time' AND employee_id IN (${idList.join(', ')})
     GROUP BY employee_id`,
    params,
  )
  for (const row of rows) {
    const earned = Number(row.earned_quarter || 0)
    const consumption = -Number(row.used_since_quarter || 0)
    const poolBefore = Number(row.pool_before || 0)
    const remaining = roundBalance(Math.max(0, earned - Math.max(0, consumption - poolBefore)))
    result.set(Number(row.employee_id), {
      quarterLabel: `${year} ${range.label}`,
      remainingHours: remaining,
      expiresAt: compExpiryOf(year, quarter),
    })
  }
  return result
}

async function compExpiryPreviewMap(employeeIds) {
  const { year, month } = shanghaiDateParts()
  return compExpiryMapForQuarter(employeeIds, year, quarterOfMonth(month))
}

// 特休年度 vintage 统计（spec 023 需求 1）：
// 统计进入 settlementYear 前的历史结存（priorBalance）、当年净使用（use - void）与其他扣减，
// 用于 FIFO 拆出「上年及以前发放且到今年底未用完」的作废部分，并检测是否已执行过该年年末结算。
async function annualLeaveVintageStatsMap(employeeIds, year, connection = null) {
  const result = new Map()
  if (!employeeIds.length) return result
  const targetYear = Number(year)
  const yearStart = `${targetYear}-01-01 00:00:00`
  const yearEnd = `${targetYear}-12-31 23:59:59`
  const params = {
    year: targetYear,
    yearStart,
    yearEnd,
    yearMarker: `${targetYear} 年末%`,
  }
  const idList = employeeIds.map((id, index) => {
    params[`emp${index}`] = Number(id)
    return `:emp${index}`
  })
  const sql = `SELECT employee_id,
            COALESCE(SUM(CASE WHEN created_at <= :yearEnd AND NOT (action IN ('year_end_carryover', 'vintage_expire') AND (settlement_year = :year OR (settlement_year IS NULL AND note LIKE :yearMarker))) THEN delta_hours ELSE 0 END), 0) AS total_balance,
            COALESCE(SUM(CASE WHEN created_at <= :yearEnd THEN delta_hours ELSE 0 END), 0) AS current_balance,
            COALESCE(SUM(CASE WHEN created_at < :yearStart THEN delta_hours ELSE 0 END), 0) AS prior_balance,
            COALESCE(SUM(CASE WHEN created_at >= :yearStart AND created_at <= :yearEnd AND action = 'use' AND delta_hours < 0 THEN -delta_hours ELSE 0 END), 0) AS leave_used_in_year,
            COALESCE(SUM(CASE WHEN created_at >= :yearStart AND created_at <= :yearEnd AND action = 'void' AND delta_hours > 0 THEN delta_hours ELSE 0 END), 0) AS leave_void_in_year,
            COALESCE(SUM(CASE WHEN created_at >= :yearStart AND created_at <= :yearEnd AND action NOT IN ('use', 'year_end_carryover', 'vintage_expire') AND delta_hours < 0 THEN -delta_hours ELSE 0 END), 0) AS other_deduct_in_year,
            COALESCE(SUM(CASE WHEN action IN ('year_end_carryover', 'vintage_expire') AND (settlement_year = :year OR (settlement_year IS NULL AND note LIKE :yearMarker)) THEN 1 ELSE 0 END), 0) AS settled_count
     FROM attendance_balance_ledger
     WHERE balance_type = 'annual_leave'
       AND employee_id IN (${idList.join(', ')})
     GROUP BY employee_id`
  let rows
  if (connection) {
    ;[rows] = await connection.execute(sql, params)
  } else {
    rows = await query(sql, params)
  }
  for (const row of rows) {
    const settled = Number(row.settled_count || 0) > 0
    result.set(Number(row.employee_id), {
      totalBalance: roundBalance(Number(settled ? row.current_balance : row.total_balance) || 0),
      preSettlementBalance: roundBalance(Number(row.total_balance || 0)),
      priorBalance: roundBalance(Number(row.prior_balance || 0)),
      leaveUsedInYear: roundBalance(Number(row.leave_used_in_year || 0)),
      leaveVoidInYear: roundBalance(Number(row.leave_void_in_year || 0)),
      otherDeductInYear: roundBalance(Number(row.other_deduct_in_year || 0)),
      settled,
    })
  }
  return result
}

// 员工卡片用的最近特休台账（jian 验收反馈）：每人取最近 5 笔 annual_leave 变动，窗口函数一次查询避免 N+1
async function recentAnnualLeaveLogMap(employeeIds, connection = null) {
  const result = new Map()
  if (!employeeIds.length) return result
  const params = {}
  const idList = employeeIds.map((id, index) => {
    params[`re${index}`] = Number(id)
    return `:re${index}`
  })
  const sql = `SELECT employee_id, id, action, delta_hours, note, created_at, created_by_name
     FROM (
       SELECT l.employee_id, l.id, l.action, l.delta_hours, l.note, l.created_at,
              COALESCE(cp.employee_name, cu.username, '') AS created_by_name,
              ROW_NUMBER() OVER (PARTITION BY l.employee_id ORDER BY l.created_at DESC, l.id DESC) AS rn
       FROM attendance_balance_ledger l
       LEFT JOIN users cu ON cu.id = l.created_by
       LEFT JOIN attendance_employee_profiles cp ON cp.user_id = l.created_by
       WHERE l.balance_type = 'annual_leave'
         AND l.employee_id IN (${idList.join(', ')})
     ) ranked
     WHERE rn <= 5
     ORDER BY employee_id ASC, created_at DESC, id DESC`
  let rows
  if (connection) {
    ;[rows] = await connection.execute(sql, params)
  } else {
    rows = await query(sql, params)
  }
  for (const row of rows) {
    const empId = Number(row.employee_id)
    if (!result.has(empId)) result.set(empId, [])
    result.get(empId).push({
      id: row.id,
      action: String(row.action || ''),
      delta: roundBalance(Number(row.delta_hours || 0)),
      note: row.note || '',
      createdAt: row.created_at,
      createdByName: row.created_by_name || '',
    })
  }
  return result
}

// 特休年末结算（spec 023 需求 1 + 需求 4，12-31 晚自动执行，幂等）：
// - attendance_enabled = 0 或特休权益为无（已生效）的员工跳过
// - 结转方式为「清零」（已生效）：整笔余额归零（action='year_end_carryover'）
// - 正常模式：先将上年及以前发放未用完部分整笔作废（action='vintage_expire'），
//   陆籍 min(当年剩余, 年额一半)、台籍 当年剩余×0.6，向下取整 0.5 天结转次年（action='year_end_carryover'）
async function runAnnualLeaveCarryover(year, operatorUserId = null, options = {}) {
  await ensureSchema()
  const targetYear = Number(year)
  const tiers = await listTierRows()
  const yearEndKey = `${targetYear}-12-31`
  const filterIds = Array.isArray(options?.employeeIds) && options.employeeIds.length
    ? options.employeeIds.map((id) => Number(id)).filter((id) => id > 0)
    : null
  return transaction(async (connection) => {
    if (!filterIds) {
      const [existing] = await connection.execute(
        `SELECT COUNT(*) AS n
         FROM attendance_balance_ledger
         WHERE balance_type = 'annual_leave'
           AND action IN ('year_end_carryover', 'vintage_expire')
           AND (settlement_year = :year OR (settlement_year IS NULL AND note LIKE :marker))`,
        { year: targetYear, marker: `${targetYear} 年末%` },
      )
      if (Number(existing[0]?.n || 0) > 0) {
        return { skipped: true, count: 0, expiredCount: 0, carryoverCount: 0, zeroedCount: 0, details: [] }
      }
    }

    const empParams = {}
    let empWhere = 'p.attendance_enabled = 1'
    if (filterIds) {
      const placeholders = filterIds.map((id, idx) => {
        empParams[`fid${idx}`] = id
        return `:fid${idx}`
      })
      empWhere += ` AND p.id IN (${placeholders.join(', ')})`
    }
    const [employees] = await connection.execute(
      `SELECT p.id AS employee_id, p.employee_name, p.hire_date, p.annual_leave_rule,
              p.annual_leave_entitled, p.annual_leave_entitled_effective_date, p.annual_leave_entitled_note,
              p.annual_leave_carryover_mode, p.annual_leave_carryover_effective_date, p.annual_leave_carryover_note
       FROM attendance_employee_profiles p
       WHERE ${empWhere}
       ORDER BY p.id ASC`,
      empParams,
    )
    if (!employees.length) {
      return { skipped: false, count: 0, expiredCount: 0, carryoverCount: 0, zeroedCount: 0, details: [] }
    }

    const vintageMap = await annualLeaveVintageStatsMap(employees.map((row) => Number(row.employee_id)), targetYear, connection)
    let count = 0
    let expiredCount = 0
    let carryoverCount = 0
    let zeroedCount = 0
    const details = []

    for (const row of employees) {
      const empId = Number(row.employee_id)
      if (!isAnnualLeaveEntitledOn(row, yearEndKey)) continue
      const stats = vintageMap.get(empId)
      if (!stats || stats.settled) continue
      const balance = roundBalance(stats.preSettlementBalance)
      if (balance <= 0) continue

      const carryoverMode = effectiveCarryoverModeOn(row, yearEndKey)
      const preview = calculateVintageCarryover({
        totalBalance: balance,
        priorBalance: stats.priorBalance,
        leaveUsedInYear: stats.leaveUsedInYear,
        leaveVoidInYear: stats.leaveVoidInYear,
        otherDeductInYear: stats.otherDeductInYear,
        schemeCode: row.annual_leave_rule,
        carryoverMode,
        entitled: true,
        settled: false,
        entitledDays: annualEntitledDaysOf(row.hire_date, targetYear, tiers, row.annual_leave_rule),
      })

      let wrote = false
      if (preview.mode === 'zero') {
        const delta = roundBalance(-preview.balanceDays)
        if (delta !== 0) {
          const reasonSuffix = text(row.annual_leave_carryover_note) ? `（${text(row.annual_leave_carryover_note)}）` : ''
          await connection.execute(
            `INSERT INTO attendance_balance_ledger
               (employee_id, request_id, balance_type, delta_hours, action, settlement_year, note, created_by)
             VALUES (:employeeId, NULL, 'annual_leave', :delta, 'year_end_carryover', :settlementYear, :note, :createdBy)`,
            {
              employeeId: empId,
              delta,
              settlementYear: targetYear,
              note: `${targetYear} 年末清零：按员工特殊规则清零 ${preview.balanceDays} 天 → 0 天${reasonSuffix}`,
              createdBy: operatorUserId,
            },
          )
          zeroedCount += 1
          wrote = true
        }
      } else {
        if (preview.priorExpiredDays > 0) {
          await connection.execute(
            `INSERT INTO attendance_balance_ledger
               (employee_id, request_id, balance_type, delta_hours, action, settlement_year, note, created_by)
             VALUES (:employeeId, NULL, 'annual_leave', :delta, 'vintage_expire', :settlementYear, :note, :createdBy)`,
            {
              employeeId: empId,
              delta: roundBalance(-preview.priorExpiredDays),
              settlementYear: targetYear,
              note: `${targetYear} 年末作废：${targetYear - 1} 年及以前发放未用完特休 ${preview.priorExpiredDays} 天作废`,
              createdBy: operatorUserId,
            },
          )
          expiredCount += 1
          wrote = true
        }
        const carryoverDelta = roundBalance(preview.resultDays - preview.remainingDays)
        if (carryoverDelta !== 0) {
          await connection.execute(
            `INSERT INTO attendance_balance_ledger
               (employee_id, request_id, balance_type, delta_hours, action, settlement_year, note, created_by)
             VALUES (:employeeId, NULL, 'annual_leave', :delta, 'year_end_carryover', :settlementYear, :note, :createdBy)`,
            {
              employeeId: empId,
              delta: carryoverDelta,
              settlementYear: targetYear,
              note: preview.carryoverCapDays !== null
                ? `${targetYear} 年末折算：min(当年剩余 ${preview.remainingDays}, 年额一半 ${preview.carryoverCapDays}) → ${preview.resultDays} 天（结转次年）`
                : `${targetYear} 年末折算：当年剩余 ${preview.remainingDays} 天 × ${preview.rate} → ${preview.resultDays} 天（结转次年）`,
              createdBy: operatorUserId,
            },
          )
          carryoverCount += 1
          wrote = true
        }
      }

      if (wrote) {
        count += 1
        details.push({
          employeeId: empId,
          employeeName: row.employee_name,
          mode: preview.mode,
          balanceDays: preview.balanceDays,
          priorExpiredDays: preview.priorExpiredDays,
          remainingDays: preview.remainingDays,
          rate: preview.rate,
          resultDays: preview.resultDays,
        })
      }
    }
    console.log(`[attendance] ${targetYear} 年末特休结算完成：${count} 人入账（作废 ${expiredCount} / 折算 ${carryoverCount} / 清零 ${zeroedCount}）`)
    return { skipped: false, count, expiredCount, carryoverCount, zeroedCount, details }
  })
}

// 年度特休自动发放与跨档补差（spec 023 需求 2）：
// - mode='grant'（年初自动发放）：未发过当年额度的员工按档位表全额发放（action='annual_grant'）；
//   若已有当年发放记录且新档位更高，则自动补足差额（action='tier_upgrade'）。
// - mode='upgrade_only'（年内日常跨档补差）：仅对当年已收到 annual_grant 的员工检查档位是否提升并补差，
//   避免在非发放窗口（如 12 月）对未走自动发放的历史年份误发全额。
async function runAnnualLeaveGrantInternal(year, operatorUserId = null, options = {}) {
  await ensureSchema()
  const targetYear = Number(year)
  const upgradeOnly = Boolean(options?.upgradeOnly)
  const refDateKey = options?.refDate || (upgradeOnly ? shanghaiDateKey() : `${targetYear}-01-01`)
  const filterIds = Array.isArray(options?.employeeIds) && options.employeeIds.length
    ? options.employeeIds.map((id) => Number(id)).filter((id) => id > 0)
    : null
  const tiers = await listTierRows()

  return transaction(async (connection) => {
    const empParams = {}
    let empWhere = 'p.attendance_enabled = 1 AND p.hire_date IS NOT NULL'
    if (filterIds) {
      const placeholders = filterIds.map((id, idx) => {
        empParams[`gid${idx}`] = id
        return `:gid${idx}`
      })
      empWhere += ` AND p.id IN (${placeholders.join(', ')})`
    }
    const [employees] = await connection.execute(
      `SELECT p.id AS employee_id, p.employee_name, p.hire_date, p.leave_date, p.annual_leave_rule,
              p.annual_leave_entitled, p.annual_leave_entitled_effective_date
       FROM attendance_employee_profiles p
       WHERE ${empWhere}
       ORDER BY p.id ASC`,
      empParams,
    )
    if (!employees.length) {
      return { year: targetYear, grantedCount: 0, upgradedCount: 0, skippedCount: 0, details: [] }
    }

    const grantParams = { year: targetYear }
    const empIdPlaceholders = employees.map((row, idx) => {
      grantParams[`ge${idx}`] = Number(row.employee_id)
      return `:ge${idx}`
    })
    const [existingRows] = await connection.execute(
      `SELECT employee_id,
              COALESCE(SUM(delta_hours), 0) AS granted_days,
              COALESCE(SUM(CASE WHEN action = 'annual_grant' THEN 1 ELSE 0 END), 0) AS annual_grant_count
       FROM attendance_balance_ledger
       WHERE balance_type = 'annual_leave'
         AND action IN ('annual_grant', 'tier_upgrade')
         AND settlement_year = :year
         AND employee_id IN (${empIdPlaceholders.join(', ')})
       GROUP BY employee_id`,
      grantParams,
    )
    const grantedMap = new Map(existingRows.map((row) => [
      Number(row.employee_id),
      {
        grantedDays: roundBalance(Number(row.granted_days || 0)),
        hasAnnualGrant: Number(row.annual_grant_count || 0) > 0,
      },
    ]))

    let grantedCount = 0
    let upgradedCount = 0
    let skippedCount = 0
    const details = []

    for (const row of employees) {
      const empId = Number(row.employee_id)
      const leaveKey = normalizeDateKey(row.leave_date)
      if (leaveKey && leaveKey <= refDateKey) {
        skippedCount += 1
        continue
      }
      if (!isAnnualLeaveEntitledOn(row, refDateKey)) {
        skippedCount += 1
        continue
      }

      const schemeCode = schemeOf(row.annual_leave_rule)
      const schemeLabel = schemeLabelOf(schemeCode)
      const tierYears = tierYearsOf(row.hire_date, new Date(targetYear, 0, 1))
      const entitledDays = suggestedDaysOf(tierYears, tiers, schemeCode) ?? 0
      const prevTierYears = tierYearsOf(row.hire_date, new Date(targetYear - 1, 0, 1))
      const prevEntitledDays = suggestedDaysOf(prevTierYears, tiers, schemeCode) ?? 0
      const existing = grantedMap.get(empId) || { grantedDays: 0, hasAnnualGrant: false }

      if (upgradeOnly && !existing.hasAnnualGrant) {
        skippedCount += 1
        continue
      }

      if (!existing.hasAnnualGrant) {
        if (entitledDays <= 0) {
          skippedCount += 1
          continue
        }
        const tierDiff = roundBalance(entitledDays - prevEntitledDays)
        const note = tierDiff > 0
          ? `${targetYear} 年度特休自动发放（跨档升级）：满 ${tierYears} 年档（${schemeLabel}），由 ${prevEntitledDays} 天升级至 ${entitledDays} 天（+${tierDiff} 天），发放 ${entitledDays} 天`
          : `${targetYear} 年度特休自动发放：满 ${tierYears} 年档（${schemeLabel}），发放 ${entitledDays} 天`
        await connection.execute(
          `INSERT INTO attendance_balance_ledger
             (employee_id, request_id, balance_type, delta_hours, action, settlement_year, note, created_by)
           VALUES (:employeeId, NULL, 'annual_leave', :delta, 'annual_grant', :settlementYear, :note, :createdBy)`,
          {
            employeeId: empId,
            delta: entitledDays,
            settlementYear: targetYear,
            note,
            createdBy: operatorUserId,
          },
        )
        grantedCount += 1
        details.push({
          employeeId: empId,
          employeeName: row.employee_name,
          action: 'annual_grant',
          tierYears,
          prevDays: prevEntitledDays,
          entitledDays,
          delta: entitledDays,
          upgraded: tierDiff > 0,
        })
      } else if (entitledDays > existing.grantedDays) {
        const diff = roundBalance(entitledDays - existing.grantedDays)
        if (diff <= 0) {
          skippedCount += 1
          continue
        }
        const note = `${targetYear} 年跨档自动补差：满 ${tierYears} 年档（${schemeLabel}），由 ${existing.grantedDays} 天升级至 ${entitledDays} 天（补差 +${diff} 天）`
        await connection.execute(
          `INSERT INTO attendance_balance_ledger
             (employee_id, request_id, balance_type, delta_hours, action, settlement_year, note, created_by)
           VALUES (:employeeId, NULL, 'annual_leave', :delta, 'tier_upgrade', :settlementYear, :note, :createdBy)`,
          {
            employeeId: empId,
            delta: diff,
            settlementYear: targetYear,
            note,
            createdBy: operatorUserId,
          },
        )
        upgradedCount += 1
        details.push({
          employeeId: empId,
          employeeName: row.employee_name,
          action: 'tier_upgrade',
          tierYears,
          prevDays: existing.grantedDays,
          entitledDays,
          delta: diff,
          upgraded: true,
        })
      } else {
        skippedCount += 1
      }
    }

    if (grantedCount || upgradedCount) {
      console.log(`[attendance] ${targetYear} 特休自动发放/补差完成：新发 ${grantedCount} 人，跨档补差 ${upgradedCount} 人`)
    }
    return { year: targetYear, grantedCount, upgradedCount, skippedCount, details }
  })
}

async function runAnnualLeaveGrant(year, operatorUserId = null, options = {}) {
  return runAnnualLeaveGrantInternal(year, operatorUserId, { ...options, upgradeOnly: false })
}

async function runAnnualLeaveTierUpgradeCheck(year, options = {}) {
  return runAnnualLeaveGrantInternal(year, options?.operatorUserId || null, { ...options, upgradeOnly: true })
}

// 每日 00:10（Asia/Shanghai）调度入口：
// - 每年 1 月 1–3 日执行新年度特休自动发放（幂等，含防重启补跑窗口）
// - 每日检查当年已获自动发放的员工是否有跨档补差（入职日期/级别/档位表变更）
async function annualLeaveGrantTick(now = new Date()) {
  const { year, month, day } = shanghaiDateParts(now)
  if (month === 1 && day >= 1 && day <= 3) {
    await runAnnualLeaveGrant(year)
  } else {
    await runAnnualLeaveTierUpgradeCheck(year)
  }
}

// 调休季末清零（季末最后一天晚自动执行）：当季入账未在次季末前用完的部分清零；幂等
async function runCompTimeExpiry(year, quarter, operatorUserId = null) {
  await ensureSchema()
  const range = quarterRange(year, quarter)
  const marker = `${year} ${range.label} 调休到期清零`
  return transaction(async (connection) => {
    const [existing] = await connection.execute(
      `SELECT COUNT(*) AS n FROM attendance_balance_ledger WHERE action = 'comp_expire' AND note LIKE :marker`,
      { marker: `${marker}%` },
    )
    if (Number(existing[0]?.n || 0) > 0) return { skipped: true, count: 0 }
    const [rows] = await connection.execute(
      `SELECT employee_id,
              COALESCE(SUM(CASE WHEN delta_hours > 0 AND created_at >= :start AND created_at <= :end THEN delta_hours ELSE 0 END), 0) AS earned_quarter,
              COALESCE(SUM(CASE WHEN delta_hours < 0 AND created_at >= :start THEN delta_hours ELSE 0 END), 0) AS used_since_quarter,
              COALESCE(SUM(CASE WHEN created_at < :start THEN delta_hours ELSE 0 END), 0) AS pool_before
       FROM attendance_balance_ledger
       WHERE balance_type = 'comp_time'
       GROUP BY employee_id`,
      { start: range.start, end: range.end },
    )
    let count = 0
    for (const row of rows) {
      const earned = Number(row.earned_quarter || 0)
      if (earned <= 0) continue
      const consumption = -Number(row.used_since_quarter || 0)
      const poolBefore = Number(row.pool_before || 0)
      const remaining = roundBalance(Math.max(0, earned - Math.max(0, consumption - poolBefore)))
      if (remaining <= 0) continue
      await connection.execute(
        `INSERT INTO attendance_balance_ledger
           (employee_id, request_id, balance_type, delta_hours, action, note, created_by)
         VALUES (:employeeId, NULL, 'comp_time', :delta, 'comp_expire', :note, :createdBy)`,
        {
          employeeId: row.employee_id,
          delta: -remaining,
          note: `${marker}：当季入账剩余 ${remaining} 小时未在次季末前用完`,
          createdBy: operatorUserId,
        },
      )
      count += 1
    }
    console.log(`[attendance] ${marker}完成：${count} 人清零`)
    return { skipped: false, count }
  })
}

// 调度入口（每日 23:50 Asia/Shanghai）：12-31 跑特休年末折算；季末最后一天跑调休清零（两个任务自身幂等）
// 调休口径：当季入账次季末清零——季末最后一天到期的是【上一季度】的入账（compExpiryOf 同口径），
// 修复 2026-09-04 前误在当季末清当季（提前一个季度清零）
async function annualLeaveSettlementTick(now = new Date()) {
  const { year, month, day } = shanghaiDateParts(now)
  if (month === 12 && day === 31) await runAnnualLeaveCarryover(year)
  const quarter = quarterOfMonth(month)
  const range = quarterRange(year, quarter)
  const today = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  if (range.end.slice(0, 10) === today) {
    const prevQuarter = quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: quarter - 1 }
    await runCompTimeExpiry(prevQuarter.year, prevQuarter.quarter)
  }
}

// 即将过期提醒（每日 23:50 随结算 tick 执行，事件键幂等去重不会重发）：
// 调休——上一季度入账将在本季末清零，本季第 1 天与季末前 7 天各提醒一次；
// 特休——12-01 与 12-25 提醒年末结算（前年作废 + 当年折算 / 特殊清零规则；无特休权益跳过）
async function attendanceExpiryReminderTick(now = new Date()) {
  await ensureSchema()
  const { year, month, day } = shanghaiDateParts(now)
  const today = `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
  const yearEndKey = `${year}-12-31`
  const employees = await query(
    `SELECT p.id, p.employee_name, p.hire_date, p.annual_leave_rule,
            p.annual_leave_entitled, p.annual_leave_entitled_effective_date,
            p.annual_leave_carryover_mode, p.annual_leave_carryover_effective_date, p.annual_leave_carryover_note,
            u.role, u.email
     FROM attendance_employee_profiles p
     LEFT JOIN users u ON u.id = p.user_id
     WHERE p.attendance_enabled = 1`,
  )
  const withEmail = employees.filter((row) => String(row.email || '').trim())

  // 调休：上一季度入账 → 本季末清零
  const quarter = quarterOfMonth(month)
  const range = quarterRange(year, quarter)
  const endDay = range.end.slice(0, 10)
  const d7Date = new Date(`${endDay}T00:00:00`)
  d7Date.setDate(d7Date.getDate() - 7)
  const d7 = `${d7Date.getFullYear()}-${String(d7Date.getMonth() + 1).padStart(2, '0')}-${String(d7Date.getDate()).padStart(2, '0')}`
  const compStages = []
  if (range.start.slice(0, 10) === today) compStages.push('q_start')
  if (today === d7) compStages.push('d7')
  if (compStages.length) {
    const compEmployees = withEmail.filter((row) => ['engineer', 'driver'].includes(String(row.role || '')))
    const prev = quarter === 1 ? { year: year - 1, quarter: 4 } : { year, quarter: quarter - 1 }
    const prevMap = await compExpiryMapForQuarter(compEmployees.map((row) => Number(row.id)), prev.year, prev.quarter)
    for (const row of compEmployees) {
      const preview = prevMap.get(Number(row.id))
      if (!preview || !(preview.remainingHours > 0)) continue
      for (const stage of compStages) {
        await enqueueAttendanceEmailNotification(null, {
          requestId: 0,
          eventKey: `comp-expiry:${prev.year}Q${prev.quarter}:emp${row.id}:${stage}`,
          eventType: 'comp_expiry_reminder',
          recipients: [{ email: row.email }],
          payload: {
            employeeName: row.employee_name,
            remainingHours: preview.remainingHours,
            expiresAt: preview.expiresAt,
          },
        })
      }
    }
  }

  // 特休：年末折算/作废/清零提醒
  if (month === 12 && (day === 1 || day === 25)) {
    const stage = day === 1 ? 'dec1' : 'dec25'
    const eligible = withEmail.filter((row) => isAnnualLeaveEntitledOn(row, yearEndKey))
    const vintageMap = await annualLeaveVintageStatsMap(eligible.map((row) => Number(row.id)), year)
    const annualTiers = await listTierRows()
    for (const row of eligible) {
      const stats = vintageMap.get(Number(row.id))
      if (!stats || stats.settled) continue
      const balance = roundBalance(stats.preSettlementBalance)
      if (balance <= 0) continue
      const carryoverMode = effectiveCarryoverModeOn(row, yearEndKey)
      const preview = calculateVintageCarryover({
        totalBalance: balance,
        priorBalance: stats.priorBalance,
        leaveUsedInYear: stats.leaveUsedInYear,
        leaveVoidInYear: stats.leaveVoidInYear,
        otherDeductInYear: stats.otherDeductInYear,
        schemeCode: row.annual_leave_rule,
        carryoverMode,
        entitled: true,
        settled: false,
        entitledDays: annualEntitledDaysOf(row.hire_date, year, annualTiers, row.annual_leave_rule),
      })
      await enqueueAttendanceEmailNotification(null, {
        requestId: 0,
        eventKey: `annual-carryover:${year}:emp${row.id}:${stage}`,
        eventType: 'annual_carryover_reminder',
        recipients: [{ email: row.email }],
        payload: {
          employeeName: row.employee_name,
          schemeCode: schemeOf(row.annual_leave_rule),
          schemeLabel: schemeLabelOf(row.annual_leave_rule),
          balanceDays: preview.balanceDays,
          priorExpiredDays: preview.priorExpiredDays,
          remainingDays: preview.remainingDays,
          carryoverRate: preview.rate,
          entitledDays: preview.entitledDays,
          carryoverCapDays: preview.carryoverCapDays,
          carryoverMode: preview.mode,
          carryoverNote: row.annual_leave_carryover_note || '',
          resultDays: preview.resultDays,
        },
      })
    }
  }
}

// 年末结转与次年跨档预告（spec 023 需求 1 + 需求 2 + 需求 4）：
// 并入现有「员工与余额」管理页，提供当年年末结转明细、次年跨档员工名单与自动发放/补差/结转对账流水
async function annualLeaveSettlementPreview(req, res) {
  await ensureSchema()
  await syncUserProfiles()
  const currentYear = shanghaiDateParts().year
  const rawYear = Number(req.query.year || currentYear)
  const year = Number.isInteger(rawYear) && rawYear >= 2020 && rawYear <= 2100 ? rawYear : currentYear
  const nextYear = year + 1
  const yearEndKey = `${year}-12-31`
  const nextYearStartKey = `${nextYear}-01-01`

  const rows = await query(
    `SELECT p.*, u.username, u.role,
            COALESCE(SUM(CASE WHEN l.balance_type = 'annual_leave' THEN l.delta_hours ELSE 0 END), 0) AS annual_leave_balance_days
     FROM attendance_employee_profiles p
     LEFT JOIN users u ON u.id = p.user_id
     LEFT JOIN attendance_balance_ledger l ON l.employee_id = p.id
     WHERE p.attendance_enabled = 1
     GROUP BY p.id, u.username, u.role
     ORDER BY p.employee_name ASC, p.id ASC`,
  )

  const tiers = await listTierRows()
  const employeeIds = rows.map((row) => Number(row.id))
  const vintageMap = await annualLeaveVintageStatsMap(employeeIds, year)

  const carryoverItems = []
  const nextYearUpgrades = []
  let totalBalanceDays = 0
  let totalPriorExpiredDays = 0
  let totalResultDays = 0
  let carryoverCount = 0
  let zeroedCount = 0
  let noEntitlementCount = 0

  for (const row of rows) {
    const empId = Number(row.id)
    const schemeCode = schemeOf(row.annual_leave_rule)
    const schemeLabel = schemeLabelOf(schemeCode)
    const entitledAtYearEnd = isAnnualLeaveEntitledOn(row, yearEndKey)
    const carryoverMode = effectiveCarryoverModeOn(row, yearEndKey)
    const stats = vintageMap.get(empId) || null
    const balanceDays = roundBalance(stats ? stats.totalBalance : Number(row.annual_leave_balance_days || 0))
    const preview = calculateVintageCarryover({
      totalBalance: balanceDays,
      priorBalance: stats ? stats.priorBalance : 0,
      leaveUsedInYear: stats ? stats.leaveUsedInYear : 0,
      leaveVoidInYear: stats ? stats.leaveVoidInYear : 0,
      otherDeductInYear: stats ? stats.otherDeductInYear : 0,
      schemeCode,
      carryoverMode,
      entitled: entitledAtYearEnd,
      settled: Boolean(stats?.settled),
      entitledDays: annualEntitledDaysOf(row.hire_date, year, tiers, schemeCode),
    })

    if (!entitledAtYearEnd) {
      noEntitlementCount += 1
    } else if (preview.balanceDays > 0 || preview.mode === 'zero') {
      if (preview.mode === 'zero') zeroedCount += 1
      else if (preview.balanceDays > 0) carryoverCount += 1
      totalBalanceDays = roundBalance(totalBalanceDays + preview.balanceDays)
      totalPriorExpiredDays = roundBalance(totalPriorExpiredDays + preview.priorExpiredDays)
      totalResultDays = roundBalance(totalResultDays + preview.resultDays)
    }

    carryoverItems.push({
      employeeId: empId,
      employeeName: row.employee_name,
      username: row.username || '',
      role: row.role || '',
      schemeCode,
      schemeLabel,
      hireDate: normalizeDateKey(row.hire_date),
      annualLeaveEntitled: row.annual_leave_entitled === undefined || row.annual_leave_entitled === null ? true : Boolean(row.annual_leave_entitled),
      annualLeaveEntitledActive: entitledAtYearEnd,
      annualLeaveEntitledEffectiveDate: normalizeDateKey(row.annual_leave_entitled_effective_date),
      annualLeaveEntitledNote: row.annual_leave_entitled_note || '',
      annualLeaveCarryoverMode: String(row.annual_leave_carryover_mode || 'normal') === 'zero' ? 'zero' : 'normal',
      annualLeaveCarryoverModeActive: carryoverMode,
      annualLeaveCarryoverEffectiveDate: normalizeDateKey(row.annual_leave_carryover_effective_date),
      annualLeaveCarryoverNote: row.annual_leave_carryover_note || '',
      ...preview,
    })

    const entitledNextYear = isAnnualLeaveEntitledOn(row, nextYearStartKey)
    const upgrade = calculateNextYearTierUpgrade({
      hireDate: row.hire_date,
      leaveDate: row.leave_date,
      schemeCode,
      tiers,
      year,
      entitledNextYear,
    })
    if (upgrade) {
      nextYearUpgrades.push({
        employeeId: empId,
        employeeName: row.employee_name,
        username: row.username || '',
        role: row.role || '',
        hireDate: normalizeDateKey(row.hire_date),
        annualLeaveEntitledNote: row.annual_leave_entitled_note || '',
        ...upgrade,
      })
    }
  }

  const recentLogsRows = await query(
    `SELECT l.id, l.employee_id, l.delta_hours, l.action, l.settlement_year, l.note, l.created_at,
            p.employee_name,
            cp.employee_name AS created_by_name, cu.username AS created_by_username
     FROM attendance_balance_ledger l
     JOIN attendance_employee_profiles p ON p.id = l.employee_id
     LEFT JOIN users cu ON cu.id = l.created_by
     LEFT JOIN attendance_employee_profiles cp ON cp.user_id = l.created_by
     WHERE l.balance_type = 'annual_leave'
       AND l.action IN ('annual_grant', 'tier_upgrade', 'year_end_carryover', 'vintage_expire')
     ORDER BY l.created_at DESC, l.id DESC
     LIMIT 50`,
  )

  const recentLogs = recentLogsRows.map((row) => ({
    id: row.id,
    employeeId: row.employee_id,
    employeeName: row.employee_name || '-',
    action: row.action,
    settlementYear: row.settlement_year ? Number(row.settlement_year) : null,
    delta: roundBalance(Number(row.delta_hours || 0)),
    note: row.note || '',
    createdAt: row.created_at,
    createdByName: row.created_by_name || row.created_by_username || '系统自动',
  }))

  const activeUpgradeDeltaDays = roundBalance(
    nextYearUpgrades
      .filter((item) => !item.skippedNoEntitlement)
      .reduce((sum, item) => sum + Number(item.deltaDays || 0), 0),
  )

  res.json({
    year,
    nextYear,
    summary: {
      employeeCount: rows.length,
      carryoverCount,
      zeroedCount,
      noEntitlementCount,
      totalBalanceDays,
      totalPriorExpiredDays,
      totalResultDays,
      nextYearUpgradeCount: nextYearUpgrades.filter((item) => !item.skippedNoEntitlement).length,
      nextYearUpgradeTotalCount: nextYearUpgrades.length,
      nextYearUpgradeDeltaDays: activeUpgradeDeltaDays,
    },
    carryoverItems,
    nextYearUpgrades,
    recentLogs,
  })
}

// ===== 假别元数据管理（spec 004） =====

async function listLeaveTypes(req, res) {
  await ensureSchema()
  const includeDisabled = text(req.query.all) === '1' && await hasPermission(req.user.role, 'attendance.manage')
  const refs = await referencedCounts()
  const items = (await listLeaveTypeRows())
    .filter((row) => includeDisabled || row.enabled)
    .map((row) => ({ ...leaveTypePayload(row), referenced: Number(refs.get(row.code) || 0) }))
  res.json({ items })
}

async function createLeaveTypeHandler(req, res) {
  await ensureSchema()
  const id = await createLeaveType(req.body || {})
  res.status(201).json({ id })
}

async function updateLeaveTypeHandler(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  if (!id) throw badRequest('假别 ID 不正确')
  await updateLeaveType(id, req.body || {})
  res.json({ ok: true })
}

async function deleteLeaveTypeHandler(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  if (!id) throw badRequest('假别 ID 不正确')
  await deleteLeaveType(id)
  res.json({ ok: true })
}

// ===== 特休档位表（spec 005） =====

// 我的申请详情（2026-12-10 佬拍板二期）：归属校验只有申请人本人可查，非本人 403。
async function getRequest(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  if (!id) throw badRequest('申请 ID 不正确')
  const rows = await query(
    `SELECT r.*, p.employee_name, p.user_id
     FROM attendance_requests r
     JOIN attendance_employee_profiles p ON p.id = r.employee_id
     WHERE r.id = :id
     LIMIT 1`,
    { id },
  )
  const request = rows[0]
  if (!request) throw notFound('申请不存在')
  if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以查看')
  res.json(requestPayload(request))
}

// 删除申请（2026-12-10 佬拍板）：仅草稿（draft）或已撤回（withdrawn）状态可删，其余状态拒绝。
// 硬删：attendance_requests + attendance_request_approvals 两表（无外键，需显式删 approvals）。
// 归属校验：只有申请人本人可删（与撤回同口径）；加班批次按 batch_id 组联动整批删（与撤回同口径）。
async function deleteRequest(req, res) {
  await ensureSchema()
  const id = Number(req.params.id)
  if (!id) throw badRequest('申请 ID 不正确')
  await transaction(async (connection) => {
    const request = await requestForUpdate(connection, id)
    if (!request) throw notFound('申请不存在')
    if (Number(request.submitted_by) !== Number(req.user.id)) throw forbidden('只有申请人可以删除')
    const group = await batchRequestsForUpdate(connection, request)
    const deletable = ['draft', 'withdrawn']
    const undeletable = group.filter((item) => !deletable.includes(item.status))
    if (undeletable.length) {
      const statusText = undeletable.map((item) => `${item.status}`).join('、')
      throw badRequest(`当前状态不能删除（${statusText}）；只有草稿或已撤回状态的申请可以删除`)
    }
    const ids = group.map((item) => item.id)
    // 先删审批步骤再删申请（无外键，需显式）
    for (const itemId of ids) {
      await connection.execute(`DELETE FROM attendance_request_approvals WHERE request_id = :id`, { id: itemId })
    }
    for (const itemId of ids) {
      await connection.execute(`DELETE FROM attendance_requests WHERE id = :id`, { id: itemId })
    }
  })
  res.json({ ok: true })
}

async function listAnnualLeaveTiers(req, res) {
  await ensureSchema()
  res.json({
    items: (await listTierRows()).map(tierPayload),
    schemes: SCHEMES.map((scheme) => ({ ...scheme })),
  })
}

async function replaceAnnualLeaveTiers(req, res) {
  await ensureSchema()
  const count = await replaceTiers(req.body || {})
  // 档位表调整后，对当年已获自动发放且档位提升的员工自动补差（spec 023 需求 2）
  await runAnnualLeaveTierUpgradeCheck(shanghaiDateParts().year, {
    operatorUserId: req.user?.id || null,
  })
  res.json({ ok: true, count })
}

module.exports = {
  ensureSchema,
  teamCalendar,
  myBalanceLedger,
  listEmployees,
  listDelegates,
  me,
  listSupervisorRoleRules,
  updateSupervisorRoleRules,
  listApprovalRoleRules,
  updateApprovalRoleRules,
  listLegalHolidays,
  upsertLegalHoliday,
  deleteLegalHoliday,
  syncLegalHolidaysPreview,
  syncLegalHolidaysConfirm,
  autoSyncNextYearHolidays,
  updateEmployee,
  createRequest,
  updateRequest,
  submitRequest,
  listOvertimeServiceOrders,
  overtimeApplyWindowStart,
  createServiceOrderOvertimeRequest,
  listRequests,
  pendingApprovalCount,
  pendingApprovalCountValue,
  approvalTaskCountsValue,
  listApprovalTaskItems,
  approveDelegate,
  approveSupervisor,
  approveHr,
  approveVp,
  approveRole,
  approveAdmin,
  rejectRequest,
  withdrawRequest,
  deleteRequest,
  getRequest,
  voidRequest,
  remindRequest,
  processStaleApprovalReminders,
  adjustBalance,
  batchInitBalance,
  monthlyReport,
  listLeaveTypes,
  createLeaveTypeHandler,
  updateLeaveTypeHandler,
  deleteLeaveTypeHandler,
  listAnnualLeaveTiers,
  replaceAnnualLeaveTiers,
  annualLeaveVintageStatsMap,
  recentAnnualLeaveLogMap,
  annualLeaveSettlementPreview,
  runAnnualLeaveCarryover,
  runAnnualLeaveGrant,
  runAnnualLeaveTierUpgradeCheck,
  annualLeaveGrantTick,
  runCompTimeExpiry,
  annualLeaveSettlementTick,
  attendanceExpiryReminderTick,
  isOvertimeCompTimeOnly,
  assertOvertimeResultAllowedForUser,
}
