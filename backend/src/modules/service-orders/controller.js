const fs = require('fs')
const path = require('path')
const crypto = require('crypto')
const { query, transaction } = require('../../config/db')
const env = require('../../config/env')
const { badRequest, forbidden, notFound } = require('../../utils/http-error')
const { buildOrderNo } = require('../../utils/order-no')
const { buildLikeSearch, customerNameKey, toSimplified, toTraditional } = require('../../utils/chinese')
const { normalizePhoneNumber } = require('../../utils/phone')
const { sendAssignmentMail, sendCustomerSignatureRequestMail } = require('../../services/mail')
const { queueSalesServiceOrderNotification, deleteSalesNotificationsForOrderIds } = require('../../services/sales-notifications')
const { queueInstallSupervisorNotification, deleteInstallSupervisorNotificationsForOrderIds } = require('../../services/install-supervisor-notifications')
const { generateTimesheetWorkSummary } = require('./work-summary')
const { writebackCalComplete, precheckCalWriteback } = require('../erp-integration/cal-writeback')
const { enqueueOutbox } = require('../erp-integration/outbox')
const { isTransientErpError } = require('../erp-integration/lib/erp-error')
const { buildServiceRecordPdf, buildServiceRecordsPdf, serviceRecordPdfFilename } = require('./service-record-pdf')
const { nextCustomerCode } = require('../customers/controller')
const { ensureFilePurposeColumn } = require('../files/controller')
const { ROLE_GROUPS } = require('../../permissions/roles')
const { hasAnyPermission } = require('../../permissions/store')
const {
  assertSalesCanAccessSalesperson,
  buildSalesCustomerScope,
} = require('../../permissions/sales-scope')

const uploadRoot = path.isAbsolute(env.uploadDir) ? env.uploadDir : path.resolve(env.rootDir, env.uploadDir)
const signatureRoot = path.join(uploadRoot, 'signatures')
fs.mkdirSync(signatureRoot, { recursive: true })

let serviceReportTravelColumnsReady = false
let serviceReportWorkEntriesTableReady = false
let selfReportDraftsTableReady = false
let serviceOrderInspectionColumnsReady = false
let servicePartsColumnsReady = false
let serviceOrderDevicesTableReady = false
let customerSignatureRequestsTableReady = false
let deviceMaintenanceTypeEnumReady = false
let installationSourceIndexReady = false

const CUSTOMER_SIGNATURE_REQUEST_TTL_DAYS = 7
const SIGNATURE_REQUEST_ACTIVE_STATUSES = new Set(['created', 'sent'])

function deviceDisplaySql(alias = 'd') {
  return `COALESCE(NULLIF(CONCAT_WS(' / ', NULLIF(${alias}.model, ''), NULLIF(${alias}.serial_no, '')), ''), NULLIF(${alias}.name, ''), '-')`
}

const orderColumns = `
  so.id, so.order_no, so.customer_id, c.name AS customer_name, c.address AS customer_address,
  c.salesperson AS customer_salesperson, so.erp_cal_nbr,
  COALESCE(
    NULLIF(so.contact_name, ''),
    NULLIF((
      SELECT sr.customer_name
      FROM service_reports sr
      WHERE sr.service_order_id = so.id
      ORDER BY sr.id DESC
      LIMIT 1
    ), ''),
    c.contact_name
  ) AS contact_name,
  COALESCE(NULLIF(so.contact_phone, ''), c.contact_phone) AS contact_phone,
  so.contact_name AS order_contact_name, so.contact_phone AS order_contact_phone,
  so.device_id,
  ${deviceDisplaySql('d')} AS device_name,
  d.model AS device_model, d.pn AS device_pn, d.serial_no AS device_serial_no, d.remark AS device_remark,
  so.service_mode, so.service_type, so.service_modules, so.timesheet_category, so.timesheet_salesperson,
  so.priority, so.status, so.issue_description, so.assigned_engineer_id,
  u.real_name AS engineer_name, so.inspection_schedule_id, so.inspection_occurrence_date,
  so.target_engineer_id, target_u.real_name AS target_engineer_name, target_u.username AS target_engineer_username,
  so.confirmed_by, confirmer.real_name AS confirmed_by_name, so.confirmed_at,
  so.planned_start_at, so.planned_end_at, so.internal_note,
  (
    SELECT sr.work_content
    FROM service_reports sr
    WHERE sr.service_order_id = so.id
    ORDER BY sr.id DESC
    LIMIT 1
  ) AS report_work_content,
  so.created_by, so.submitted_at, so.reviewed_by, so.reviewed_at, so.review_comment,
  so.archived_at, so.created_at, so.updated_at
`

const broadListRoles = new Set(['admin', 'assistant', 'dispatcher', 'operations_director', 'engineering_supervisor', 'sales_supervisor'])
const engineerScopedRoles = new Set(ROLE_GROUPS.serviceOrderEngineer)
const businessRoles = new Set(['sales', 'sales_supervisor'])
const ONSITE_SERVICE_MODULES = new Set(['repair', 'install', 'inspect', 'replacement'])
const REMOTE_SERVICE_MODULES = new Set(['repair', 'replacement'])
const OFFICE_SERVICE_MODULES = new Set(['office_materials'])

function isBusinessRole(user) {
  return businessRoles.has(user?.role)
}

function isDunyangName(value) {
  return /敦[阳陽]/u.test(String(value || ''))
}

function isBusinessHiddenOfficeOrder(order) {
  return String(order?.service_mode || '') === 'office' && isDunyangName(order?.customer_name)
}

function buildBusinessOrderVisibilityScope(user, serviceOrderAlias = 'so', customerAlias = 'c') {
  if (!isBusinessRole(user)) return { sql: '', params: {} }
  return {
    sql: `AND NOT (
        ${serviceOrderAlias}.service_mode = 'office'
        AND (${customerAlias}.name LIKE :businessHiddenCompanySimplified OR ${customerAlias}.name LIKE :businessHiddenCompanyTraditional)
      )`,
    params: {
      businessHiddenCompanySimplified: '%敦阳%',
      businessHiddenCompanyTraditional: '%敦陽%',
    },
  }
}

// 签名链接过期判断：MySQL DATETIME 无时区标记（会话 +08），必须按 +08 解析而不是容器
// 本地时区（UTC），否则过期时间被误读成 8 小时后（见登录锁定时区事故 2026-08-30，PR #74）
function signatureLinkExpired(expiresAt) {
  if (!expiresAt) return false
  const normalized = /[+-]\d{2}:\d{2}$|Z$/i.test(expiresAt) ? expiresAt : `${expiresAt}+08:00`
  return new Date(normalized).getTime() < Date.now()
}

function splitSearchTerms(value) {
  return String(value || '')
    .trim()
    .split(/[\s,，、]+/)
    .map((term) => term.trim())
    .filter(Boolean)
    .slice(0, 8)
}

function serviceOrderSearchClause(index, variants = []) {
  const likeParams = variants.map((_, variantIndex) => `:likeKeyword${index}_${variantIndex}`)
  const likeAny = (expression) => likeParams.map((param) => `${expression} LIKE ${param}`).join('\n          OR ')
  return `
        (
          ${likeAny('so.order_no')}
          OR ${likeAny('c.name')}
          OR ${likeAny('c.address')}
          OR ${likeAny('d.name')}
          OR ${likeAny('d.model')}
          OR ${likeAny('d.serial_no')}
          OR ${likeAny('so.issue_description')}
          OR ${likeAny('so.internal_note')}
          OR ${likeAny('so.timesheet_category')}
          OR ${likeAny('so.timesheet_salesperson')}
          OR ${likeAny('so.service_type')}
          OR ${likeAny('so.service_mode')}
          OR ${likeAny('so.status')}
          OR ${likeAny(`CASE so.service_type
               WHEN 'install' THEN '安装 install'
               WHEN 'repair' THEN '技术处理 故障排查 配置修改 调整优化 排障 维修 repair'
               WHEN 'maintain' THEN '调优 保养 维护 maintain'
               WHEN 'inspect' THEN '巡检 巡检类 inspect'
               WHEN 'training' THEN '培训 training'
               WHEN 'remote' THEN '远程 远程支持 remote'
               WHEN 'other' THEN '其他 other'
               ELSE COALESCE(so.service_type, '')
             END`)}
          OR ${likeAny(`CASE so.service_mode
               WHEN 'onsite' THEN '现场 现场服务 onsite'
               WHEN 'remote' THEN '远程 远程服务 remote'
               WHEN 'office' THEN '内勤 内勤工作 office'
               ELSE COALESCE(so.service_mode, '')
             END`)}
          OR ${likeAny(`CASE so.status
               WHEN 'draft' THEN '草稿 draft'
               WHEN 'pending_confirmation' THEN '待确认 pending confirmation'
               WHEN 'awaiting_customer_signature' THEN '待客户签署 awaiting customer signature'
               WHEN 'assigned' THEN '已派发 assigned'
               WHEN 'in_progress' THEN '进行中 in progress'
               WHEN 'submitted' THEN '已结案 submitted'
               WHEN 'approved' THEN '已审核 approved'
               WHEN 'archived' THEN '已归档 archived'
               WHEN 'cancelled' THEN '已作废 cancelled'
               WHEN 'completed' THEN '已完成 completed'
               WHEN 'rejected' THEN '已退回 rejected'
               ELSE COALESCE(so.status, '')
             END`)}
          OR ${likeAny('u.real_name')}
          OR ${likeAny('u.username')}
          OR ${likeAny('target_u.real_name')}
          OR ${likeAny('target_u.username')}
          OR EXISTS (
            SELECT 1
            FROM service_order_engineers keyword_soe
            JOIN users keyword_u ON keyword_u.id = keyword_soe.engineer_id
            WHERE keyword_soe.service_order_id = so.id
              AND (${likeAny('keyword_u.real_name')} OR ${likeAny('keyword_u.username')})
          )
        )`
}

function orderPayload(row, viewer = null) {
  const businessViewer = isBusinessRole(viewer)
  const hideDunyangSalesperson = businessViewer && isDunyangName(row.timesheet_salesperson)
  const targetEngineerName = row.target_engineer_name || row.target_engineer_username
  const report = reportPayload(row.report) || (row.report_work_content ? { workContent: row.report_work_content } : null)
  const serviceModules = parseStoredServiceModules(row.service_modules, row.service_mode)
  return {
    id: row.id,
    orderNo: row.order_no,
    erpCalNbr: row.erp_cal_nbr || null,
    customerId: row.customer_id,
    customerName: row.customer_name,
    customerAddress: row.customer_address,
    contactName: row.contact_name,
    contactPhone: normalizePhoneNumber(row.contact_phone) || row.contact_phone,
    deviceId: row.device_id,
    deviceName: row.device_name,
    deviceModel: row.device_model,
    devicePn: row.device_pn,
    deviceSerialNo: row.device_serial_no,
    deviceRemark: row.device_remark,
    serviceMode: row.service_mode || 'onsite',
    serviceType: row.service_type,
    serviceModules,
    timesheetCategory: row.timesheet_category,
    timesheetSalesperson: hideDunyangSalesperson ? null : row.timesheet_salesperson,
    priority: row.priority,
    status: publicStatus(row.status),
    workflowStatus: row.status,
    issueDescription: row.issue_description,
    engineerName: row.engineer_name || (row.status === 'pending_confirmation' ? targetEngineerName : null),
    inspectionScheduleId: row.inspection_schedule_id,
    inspectionOccurrenceDate: row.inspection_occurrence_date,
    targetEngineerId: row.target_engineer_id,
    targetEngineerName,
    pendingConfirmation: row.status === 'pending_confirmation',
    confirmedBy: row.confirmed_by,
    confirmedByName: row.confirmed_by_name,
    confirmedAt: row.confirmed_at,
    serviceAt: report?.actualStartAt || report?.actualEndAt || row.planned_start_at || row.submitted_at || row.created_at,
    engineers: row.engineers || [],
    plannedStartAt: row.planned_start_at,
    plannedEndAt: row.planned_end_at,
    internalNote: businessViewer ? null : row.internal_note,
    createdBy: row.created_by,
    submittedAt: row.submitted_at,
    reviewedBy: row.reviewed_by,
    reviewedAt: row.reviewed_at,
    reviewComment: row.review_comment,
    report,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeServiceModuleList(values, serviceMode = 'onsite') {
  const allowed = serviceMode === 'remote'
    ? REMOTE_SERVICE_MODULES
    : serviceMode === 'onsite'
      ? ONSITE_SERVICE_MODULES
      : OFFICE_SERVICE_MODULES
  const modules = Array.isArray(values) ? values : []
  return [...new Set(modules.map((value) => String(value || '').trim()).filter((value) => allowed.has(value)))]
}

function parseStoredServiceModules(value, serviceMode = 'onsite') {
  if (!value) return []
  if (Array.isArray(value)) return normalizeServiceModuleList(value, serviceMode)
  try {
    return normalizeServiceModuleList(JSON.parse(String(value)), serviceMode)
  } catch {
    return []
  }
}

function deriveServiceModules({ serviceMode = 'onsite', serviceType = '', timesheetCategory = '', parts = [] } = {}) {
  const mode = ['remote', 'office'].includes(serviceMode) ? serviceMode : 'onsite'
  const modules = []
  if (mode === 'onsite') {
    if (serviceType === 'install') modules.push('install')
    if (serviceType === 'inspect') modules.push('inspect')
    if (serviceType === 'repair') modules.push('repair')
  } else if (mode === 'remote') {
    const category = String(timesheetCategory || serviceType || '').replace(/^远程/, '').trim()
    if (['协调', '沟通协调'].includes(category)) modules.push('replacement')
    else if (category) modules.push('repair')
  }
  if (Array.isArray(parts)) {
    for (const part of parts) {
      const actionType = String(part?.actionType || part?.action_type || '').trim()
      if (actionType === 'replacement') modules.push('replacement')
      if (mode === 'onsite' && actionType === 'installation') modules.push('install')
    }
  }
  return normalizeServiceModuleList(modules, mode)
}

function normalizeSubmittedServiceModules(value, context = {}) {
  const mode = ['remote', 'office'].includes(context.serviceMode) ? context.serviceMode : 'onsite'
  if (Array.isArray(value)) {
    return normalizeServiceModuleList(value, mode)
  }
  return deriveServiceModules({ ...context, serviceMode: mode })
}

function serviceModulesJson(modules) {
  return modules.length ? JSON.stringify(modules) : null
}

function assertReplacementModuleHasParts(modules, parts, options = {}) {
  if (!modules.includes('replacement')) return
  const normalizedParts = normalizeServiceParts(parts, options)
  if (!normalizedParts.some((part) => part.actionType === 'replacement')) {
    throw badRequest('请选择备件更换时，请至少填写一条备件明细')
  }
}

function publicStatus(status) {
  if (status === 'pending_confirmation') return 'pending_confirmation'
  if (status === 'assigned' || status === 'rejected') return 'draft'
  if (status === 'approved' || status === 'archived') return 'submitted'
  return status
}

async function ensureServiceOrderInspectionColumns(connection = null) {
  // DDL 会导致 MySQL 隐式提交:一旦本进程已确认结构就绪,事务内调用必须直接跳过
  if (serviceOrderInspectionColumnsReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql, params = {}) => [await query(sql, params)]
  const [rows] = await execute(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'service_orders'
       AND column_name IN (
         'contact_name', 'contact_phone',
         'service_modules', 'inspection_schedule_id', 'inspection_occurrence_date', 'target_engineer_id', 'confirmed_by', 'confirmed_at'
       )`,
  )
  const existing = new Set(rows.map((row) => row.columnName || row.column_name))
  if (!existing.has('contact_name')) {
    await execute('ALTER TABLE service_orders ADD COLUMN contact_name VARCHAR(64) NULL AFTER customer_id')
  }
  if (!existing.has('contact_phone')) {
    await execute('ALTER TABLE service_orders ADD COLUMN contact_phone VARCHAR(32) NULL AFTER contact_name')
  }
  if (!existing.has('contact_name') || !existing.has('contact_phone')) {
    await execute(
      `UPDATE service_orders so
       LEFT JOIN service_reports sr ON sr.service_order_id = so.id
       JOIN customers c ON c.id = so.customer_id
       SET so.contact_name = COALESCE(NULLIF(so.contact_name, ''), NULLIF(sr.customer_name, ''), c.contact_name),
           so.contact_phone = COALESCE(NULLIF(so.contact_phone, ''), c.contact_phone)
       WHERE so.contact_name IS NULL OR so.contact_name = '' OR so.contact_phone IS NULL OR so.contact_phone = ''`,
    )
  }
  if (!existing.has('service_modules')) {
    await execute('ALTER TABLE service_orders ADD COLUMN service_modules JSON NULL AFTER service_type')
  }
  if (!existing.has('inspection_schedule_id')) {
    await execute('ALTER TABLE service_orders ADD COLUMN inspection_schedule_id BIGINT UNSIGNED NULL AFTER internal_note')
  }
  if (!existing.has('inspection_occurrence_date')) {
    await execute('ALTER TABLE service_orders ADD COLUMN inspection_occurrence_date DATE NULL AFTER inspection_schedule_id')
  }
  if (!existing.has('target_engineer_id')) {
    await execute('ALTER TABLE service_orders ADD COLUMN target_engineer_id BIGINT UNSIGNED NULL AFTER inspection_occurrence_date')
  }
  if (!existing.has('confirmed_by')) {
    await execute('ALTER TABLE service_orders ADD COLUMN confirmed_by BIGINT UNSIGNED NULL AFTER target_engineer_id')
  }
  if (!existing.has('confirmed_at')) {
    await execute('ALTER TABLE service_orders ADD COLUMN confirmed_at DATETIME NULL AFTER confirmed_by')
  }

  const [statusRows] = await execute(
    `SELECT column_type AS columnType
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'service_orders'
       AND column_name = 'status'
     LIMIT 1`,
  )
  const statusType = statusRows[0]?.columnType || statusRows[0]?.column_type || ''
  if (!String(statusType).includes("'pending_confirmation'")) {
    await execute(
      `ALTER TABLE service_orders MODIFY COLUMN status ENUM(
        'draft', 'pending_confirmation', 'awaiting_customer_signature', 'assigned', 'in_progress', 'submitted', 'rejected', 'approved', 'archived', 'cancelled'
      ) NOT NULL DEFAULT 'draft'`,
    )
  } else if (!String(statusType).includes("'awaiting_customer_signature'")) {
    await execute(
      `ALTER TABLE service_orders MODIFY COLUMN status ENUM(
        'draft', 'pending_confirmation', 'awaiting_customer_signature', 'assigned', 'in_progress', 'submitted', 'rejected', 'approved', 'archived', 'cancelled'
      ) NOT NULL DEFAULT 'draft'`,
    )
  }

  const [indexRows] = await execute(
    `SELECT index_name AS indexName
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'service_orders'
       AND index_name IN (
         'uk_service_orders_inspection_occurrence', 'idx_service_orders_target_engineer', 'idx_service_orders_inspection_schedule'
       )`,
  )
  // 唯一索引口径与格式/巡检侧保持一致：3 列版含 target_engineer_id（见 schema.sql 与
  // inspection-schedules/controller.js 自愈逻辑）。若库中残留早期 2 列版，先删后重建，
  // 避免同表两端迁移各建各的导致 schema 漂移（issue #10）。
  const indexes = new Set(indexRows.map((row) => row.indexName || row.index_name))
  if (indexes.has('uk_service_orders_inspection_occurrence')) {
    const [indexColumns] = await execute(
      `SELECT column_name AS columnName
       FROM information_schema.statistics
       WHERE table_schema = DATABASE()
         AND table_name = 'service_orders'
         AND index_name = 'uk_service_orders_inspection_occurrence'
       ORDER BY seq_in_index`,
    )
    const columns = indexColumns.map((row) => row.columnName || row.column_name)
    if (!columns.includes('target_engineer_id')) {
      await execute('ALTER TABLE service_orders DROP KEY uk_service_orders_inspection_occurrence')
      indexes.delete('uk_service_orders_inspection_occurrence')
    }
  }
  if (!indexes.has('uk_service_orders_inspection_occurrence')) {
    await execute('ALTER TABLE service_orders ADD UNIQUE KEY uk_service_orders_inspection_occurrence (inspection_schedule_id, inspection_occurrence_date, target_engineer_id)')
  }
  if (!indexes.has('idx_service_orders_target_engineer')) {
    await execute('ALTER TABLE service_orders ADD KEY idx_service_orders_target_engineer (target_engineer_id)')
  }
  if (!indexes.has('idx_service_orders_inspection_schedule')) {
    await execute('ALTER TABLE service_orders ADD KEY idx_service_orders_inspection_schedule (inspection_schedule_id)')
  }

  serviceOrderInspectionColumnsReady = true
}

function shanghaiDateKey(offsetDays = 0) {
  const date = new Date(Date.now() + 8 * 60 * 60 * 1000)
  date.setUTCDate(date.getUTCDate() - offsetDays)
  const year = date.getUTCFullYear()
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  const day = String(date.getUTCDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function normalizeMonth(month) {
  const value = String(month || '').trim()
  if (/^\d{4}-(0[1-9]|1[0-2])$/.test(value)) return value
  return shanghaiDateKey(0).slice(0, 7)
}

function normalizeDateInput(value, fallback) {
  const text = String(value || '').trim()
  if (/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/.test(text)) return text
  return fallback
}

function timesheetDateRange(query = {}) {
  const month = normalizeMonth(query.month)
  const fallbackStart = `${month}-01`
  const fallbackEnd = `${month}-31`
  let startDate = normalizeDateInput(query.startDate, fallbackStart)
  let endDate = normalizeDateInput(query.endDate, fallbackEnd)
  if (startDate > endDate) {
    const temp = startDate
    startDate = endDate
    endDate = temp
  }
  const label = startDate === fallbackStart && endDate === fallbackEnd ? month : `${startDate} 至 ${endDate}`
  return { month, startDate, endDate, label }
}

function weekdayText(dateText) {
  const [year, month, day] = String(dateText).split('-').map(Number)
  if (!year || !month || !day) return ''
  const date = new Date(Date.UTC(year, month - 1, day))
  return ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'][date.getUTCDay()]
}

function timesheetType(serviceType, serviceMode = 'onsite') {
  if (serviceMode === 'office') return ['内部工作', '其他']
  if (serviceMode === 'remote') return ['远程服务', '排障']
  const map = {
    install: ['售后服务', '安装'],
    repair: ['维护服务', '排障'],
    maintain: ['维护服务', '调优', '保养'],
    inspect: ['维护服务', '巡检'],
    training: ['售后服务', '培训'],
    other: ['维护服务', '其他'],
  }
  return map[serviceType] || map.other
}

function normalizeManualEntryCategory(value) {
  const category = String(value || '').trim()
  const allowed = new Set(['方案准备', '文档整理', '网络会议', '培训学习', '其他'])
  return allowed.has(category) ? category : ''
}

function normalizeProgress(value) {
  return String(value || '已完成').trim() || '已完成'
}

function normalizeReportResult(value) {
  const result = String(value || '').trim()
  return ['resolved', 'unresolved', 'follow_up_required'].includes(result) ? result : null
}

function normalizePartActionType(value, fallback = 'general') {
  const actionType = String(value || fallback || 'general').trim()
  return ['replacement', 'installation', 'general'].includes(actionType) ? actionType : 'general'
}

async function ensureTimesheetManualEntriesTable(connection = null) {
  const executor = connection || { execute: query }
  await executor.execute(
    `CREATE TABLE IF NOT EXISTS timesheet_manual_entries (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      engineer_id BIGINT UNSIGNED NOT NULL,
      entry_date DATE NOT NULL,
      category VARCHAR(64) NOT NULL,
      customer_project VARCHAR(128) NULL,
      work_content TEXT NOT NULL,
      progress VARCHAR(64) NULL,
      remark VARCHAR(255) NULL,
      created_by BIGINT UNSIGNED NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_timesheet_manual_entries_engineer_date (engineer_id, entry_date)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
}

async function ensureServiceReportWorkEntriesTable(connection = null) {
  if (serviceReportWorkEntriesTableReady) return
  const executor = connection || { execute: query }
  await executor.execute(
    `CREATE TABLE IF NOT EXISTS service_report_work_entries (
      service_order_id BIGINT UNSIGNED NOT NULL,
      engineer_id BIGINT UNSIGNED NOT NULL,
      work_content TEXT NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (service_order_id, engineer_id),
      KEY idx_service_report_work_entries_engineer_id (engineer_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  serviceReportWorkEntriesTableReady = true
}

async function ensureServiceReportTravelColumns() {
  if (serviceReportTravelColumnsReady) return
  const rows = await query(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'service_reports'
       AND column_name IN ('departure_at', 'return_at')`,
  )
  const existing = new Set(rows.map((row) => row.columnName || row.column_name))
  if (!existing.has('departure_at')) {
    await query('ALTER TABLE service_reports ADD COLUMN departure_at DATETIME NULL AFTER service_order_id')
  }
  if (!existing.has('return_at')) {
    await query('ALTER TABLE service_reports ADD COLUMN return_at DATETIME NULL AFTER actual_end_at')
  }
  serviceReportTravelColumnsReady = true
}

async function ensureSelfReportDraftsTable(connection = null) {
  if (selfReportDraftsTableReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql, params = {}) => [await query(sql, params)]
  await execute(
    `CREATE TABLE IF NOT EXISTS self_report_drafts (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      engineer_id BIGINT UNSIGNED NOT NULL,
      draft_scope VARCHAR(16) NOT NULL,
      service_order_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
      draft_key VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      client_updated_at VARCHAR(64) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_self_report_drafts_engineer_scope_order_key (engineer_id, draft_scope, service_order_id, draft_key),
      KEY idx_self_report_drafts_engineer_id (engineer_id),
      KEY idx_self_report_drafts_service_order_id (service_order_id),
      CONSTRAINT fk_self_report_drafts_engineer_id FOREIGN KEY (engineer_id) REFERENCES users (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  const [columnRows] = await execute(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'self_report_drafts'
       AND column_name = 'draft_key'`,
  )
  if (!columnRows.length) {
    await execute("ALTER TABLE self_report_drafts ADD COLUMN draft_key VARCHAR(64) NULL AFTER service_order_id")
  }
  await execute(
    `UPDATE self_report_drafts
     SET draft_key = CASE
       WHEN draft_scope = 'create' THEN CONCAT('legacy-', id)
       ELSE ''
     END
     WHERE draft_key IS NULL OR draft_key = ''`,
  )
  await execute("ALTER TABLE self_report_drafts MODIFY COLUMN draft_key VARCHAR(64) NOT NULL DEFAULT ''")
  const [indexRows] = await execute(
    `SELECT DISTINCT index_name AS indexName
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'self_report_drafts'
       AND index_name IN ('uk_self_report_drafts_engineer_scope_order', 'uk_self_report_drafts_engineer_scope_order_key', 'idx_self_report_drafts_engineer_id')`,
  )
  const indexes = new Set(indexRows.map((row) => row.indexName || row.index_name))
  if (!indexes.has('idx_self_report_drafts_engineer_id')) {
    await execute('ALTER TABLE self_report_drafts ADD KEY idx_self_report_drafts_engineer_id (engineer_id)')
  }
  if (indexes.has('uk_self_report_drafts_engineer_scope_order')) {
    await execute('ALTER TABLE self_report_drafts DROP INDEX uk_self_report_drafts_engineer_scope_order')
  }
  if (!indexes.has('uk_self_report_drafts_engineer_scope_order_key')) {
    await execute('ALTER TABLE self_report_drafts ADD UNIQUE KEY uk_self_report_drafts_engineer_scope_order_key (engineer_id, draft_scope, service_order_id, draft_key)')
  }
  selfReportDraftsTableReady = true
}

async function ensureServicePartsColumns(connection = null) {
  if (servicePartsColumnsReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql, params = {}) => [await query(sql, params)]
  await execute(
    `CREATE TABLE IF NOT EXISTS service_parts (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      service_order_id BIGINT UNSIGNED NOT NULL,
      device_id BIGINT UNSIGNED NULL,
      action_type ENUM('general', 'replacement', 'installation') NOT NULL DEFAULT 'general',
      part_name VARCHAR(128) NOT NULL,
      part_no VARCHAR(128) NULL,
      quantity DECIMAL(10, 2) NOT NULL DEFAULT 1,
      unit VARCHAR(32) NULL,
      remark VARCHAR(255) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      KEY idx_service_parts_order_id (service_order_id),
      KEY idx_service_parts_device_id (device_id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  const [columnRows] = await execute(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'service_parts'
       AND column_name IN ('device_id', 'action_type')`,
  )
  const columns = new Set(columnRows.map((row) => row.columnName || row.column_name))
  if (!columns.has('device_id')) {
    await execute('ALTER TABLE service_parts ADD COLUMN device_id BIGINT UNSIGNED NULL AFTER service_order_id')
  }
  if (!columns.has('action_type')) {
    await execute(
      "ALTER TABLE service_parts ADD COLUMN action_type ENUM('general', 'replacement', 'installation') NOT NULL DEFAULT 'general' AFTER device_id",
    )
  }

  const [indexRows] = await execute(
    `SELECT index_name AS indexName
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'service_parts'
       AND index_name = 'idx_service_parts_device_id'`,
  )
  if (!indexRows.length) {
    await execute('ALTER TABLE service_parts ADD KEY idx_service_parts_device_id (device_id)')
  }

  servicePartsColumnsReady = true
}

async function ensureServiceOrderDevicesTable(connection = null, options = {}) {
  if (serviceOrderDevicesTableReady) return
  const backfillLegacyDevice = options.backfillLegacyDevice !== false
  const execute = connection ? connection.execute.bind(connection) : async (sql, params = {}) => [await query(sql, params)]
  await execute(
    `CREATE TABLE IF NOT EXISTS service_order_devices (
      service_order_id BIGINT UNSIGNED NOT NULL,
      device_id BIGINT UNSIGNED NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (service_order_id, device_id),
      KEY idx_service_order_devices_device_id (device_id),
      CONSTRAINT fk_service_order_devices_order_id FOREIGN KEY (service_order_id) REFERENCES service_orders (id),
      CONSTRAINT fk_service_order_devices_device_id FOREIGN KEY (device_id) REFERENCES devices (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  if (backfillLegacyDevice) {
    await execute(
      `INSERT IGNORE INTO service_order_devices (service_order_id, device_id)
       SELECT id, device_id
       FROM service_orders
       WHERE device_id IS NOT NULL`,
    )
  }
  serviceOrderDevicesTableReady = true
}

async function ensureCustomerSignatureRequestsTable(connection = null) {
  if (customerSignatureRequestsTableReady) return
  const executor = connection || { execute: query }
  await executor.execute(
    `CREATE TABLE IF NOT EXISTS service_order_customer_signature_requests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      service_order_id BIGINT UNSIGNED NOT NULL,
      token_hash CHAR(64) NOT NULL,
      recipient_email VARCHAR(128) NULL,
      status ENUM('created', 'sent', 'signed', 'revoked', 'expired') NOT NULL DEFAULT 'created',
      expires_at DATETIME NOT NULL,
      sent_at DATETIME NULL,
      signed_at DATETIME NULL,
      signed_ip VARCHAR(64) NULL,
      signed_user_agent VARCHAR(255) NULL,
      last_error VARCHAR(255) NULL,
      created_by BIGINT UNSIGNED NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_customer_signature_requests_token_hash (token_hash),
      KEY idx_customer_signature_requests_order_status (service_order_id, status),
      KEY idx_customer_signature_requests_expires (status, expires_at),
      CONSTRAINT fk_customer_signature_requests_order_id FOREIGN KEY (service_order_id) REFERENCES service_orders (id),
      CONSTRAINT fk_customer_signature_requests_created_by FOREIGN KEY (created_by) REFERENCES users (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  customerSignatureRequestsTableReady = true
}

async function prewarmServiceOrderSchema() {
  // 在开启事务前于事务外完成所有惰性 DDL,避免事务内 CREATE/ALTER 触发隐式提交破坏原子性
  await ensureServiceOrderInspectionColumns()
  await ensureServicePartsColumns()
  await ensureServiceOrderDevicesTable()
  await ensureDeviceMaintenanceTypeEnum()
  await ensureInstallationSourceIndex()
  await ensureCustomerSignatureRequestsTable()
  await ensureServiceReportWorkEntriesTable()
  await ensureSelfReportDraftsTable()
}

function normalizeDraftScope(orderId) {
  return Number(orderId) > 0 ? 'edit' : 'create'
}

function normalizeDraftOrderId(orderId) {
  const value = Number(orderId || 0)
  return value > 0 ? value : 0
}

function normalizeDraftKey(value) {
  return String(value || '').trim().slice(0, 64)
}

function createDraftKey() {
  return crypto.randomUUID()
}

function parseDraftPayload(raw) {
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function formatSelfReportDraft(item) {
  if (!item) return null
  return {
    id: item.id,
    draftKey: item.draft_key || '',
    scope: item.draft_scope,
    serviceOrderId: Number(item.service_order_id || 0) || null,
    payload: parseDraftPayload(item.payload_json) || {},
    clientUpdatedAt: item.client_updated_at || '',
    createdAt: item.created_at,
    updatedAt: item.updated_at,
  }
}

function normalizeWorkEntries(workEntries = []) {
  if (!Array.isArray(workEntries)) return []
  const entries = []
  const seen = new Set()
  for (const entry of workEntries) {
    const engineerId = Number(entry?.engineerId || entry?.engineer_id || 0)
    const workContent = String(entry?.workContent || entry?.work_content || '').trim()
    if (!engineerId || !workContent || seen.has(engineerId)) continue
    seen.add(engineerId)
    entries.push({ engineerId, workContent })
  }
  return entries
}

function mergedWorkContent(entries, fallback = '') {
  const filledEntries = Array.isArray(entries)
    ? entries
        .map((entry) => ({
          engineerName: String(entry?.engineerName || entry?.engineer_name || '').trim(),
          workContent: String(entry?.workContent || entry?.work_content || '').trim(),
        }))
        .filter((entry) => entry.workContent)
    : []
  if (filledEntries.length === 1) return filledEntries[0].workContent
  if (filledEntries.length > 1) {
    return filledEntries.map((entry) => `${entry.engineerName || '工程师'}：\n${entry.workContent}`).join('\n\n')
  }
  return String(fallback || '').trim()
}

function joinTimesheetWorkContent(...values) {
  const parts = []
  const seen = new Set()
  for (const value of values) {
    const text = String(value || '').replace(/\s+/g, ' ').trim()
    if (!text || seen.has(text)) continue
    seen.add(text)
    parts.push(text)
  }
  return parts.join('\n')
}

function hasSubmittedWorkContent(workContent, workEntries) {
  return Boolean(String(workContent || '').trim() || normalizeWorkEntries(workEntries).length)
}

function idParams(ids, prefix = 'id') {
  const params = {}
  const placeholders = ids.map((id, index) => {
    const key = `${prefix}${index}`
    params[key] = id
    return `:${key}`
  })
  return { params, placeholders: placeholders.join(',') }
}

async function loadWorkEntries(orderIds) {
  await ensureServiceReportWorkEntriesTable()
  if (!orderIds.length) return new Map()
  const params = orderIds.reduce((values, id, index) => {
    values[`orderId${index}`] = id
    return values
  }, {})
  const rows = await query(
    `SELECT srwe.service_order_id, srwe.engineer_id, srwe.work_content, srwe.created_at, srwe.updated_at,
            u.real_name AS engineer_name, u.username AS engineer_username
     FROM service_report_work_entries srwe
     JOIN users u ON u.id = srwe.engineer_id
     WHERE srwe.service_order_id IN (${orderIds.map((_, index) => `:orderId${index}`).join(',')})
     ORDER BY srwe.updated_at ASC, srwe.created_at ASC, srwe.engineer_id ASC`,
    params,
  )
  return rows.reduce((groups, row) => {
    if (!groups.has(row.service_order_id)) groups.set(row.service_order_id, [])
    groups.get(row.service_order_id).push({
      engineerId: row.engineer_id,
      engineerName: row.engineer_name || row.engineer_username || '工程师',
      workContent: row.work_content,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })
    return groups
  }, new Map())
}

async function saveWorkEntries(connection, orderId, workEntries, fallbackWorkContent, currentEngineerId) {
  const normalizedEntries = normalizeWorkEntries(workEntries)
  const hasExplicitEntries = Array.isArray(workEntries)
  const currentId = Number(currentEngineerId || 0)

  if (currentId) {
    const currentEntry = normalizedEntries.find((entry) => Number(entry.engineerId) === currentId)
    const currentWorkContent = currentEntry?.workContent || (hasExplicitEntries ? '' : String(fallbackWorkContent || '').trim())
    if (currentWorkContent) {
      await connection.execute(
        `INSERT INTO service_report_work_entries (service_order_id, engineer_id, work_content)
         VALUES (:orderId, :engineerId, :workContent)
         ON DUPLICATE KEY UPDATE
           work_content = VALUES(work_content),
           updated_at = CURRENT_TIMESTAMP`,
        { orderId, engineerId: currentId, workContent: currentWorkContent },
      )
    } else {
      await connection.execute(
        `DELETE FROM service_report_work_entries
         WHERE service_order_id = :orderId AND engineer_id = :engineerId`,
        { orderId, engineerId: currentId },
      )
    }
  } else {
    const replacementEntries = [...normalizedEntries]
    if (!replacementEntries.length) {
      const fallback = String(fallbackWorkContent || '').trim()
      if (fallback) replacementEntries.push({ engineerId: 0, workContent: fallback })
    }
    const keepEngineerIds = []
    for (const entry of replacementEntries.filter((item) => item.engineerId)) {
      keepEngineerIds.push(entry.engineerId)
      await connection.execute(
        `INSERT INTO service_report_work_entries (service_order_id, engineer_id, work_content)
         VALUES (:orderId, :engineerId, :workContent)
         ON DUPLICATE KEY UPDATE
           work_content = VALUES(work_content),
           updated_at = CURRENT_TIMESTAMP`,
        { orderId, engineerId: entry.engineerId, workContent: entry.workContent },
      )
    }
    if (keepEngineerIds.length) {
      const params = keepEngineerIds.reduce(
        (values, id, index) => {
          values[`engineerId${index}`] = id
          return values
        },
        { orderId },
      )
      await connection.execute(
        `DELETE FROM service_report_work_entries
         WHERE service_order_id = :orderId
           AND engineer_id NOT IN (${keepEngineerIds.map((_, index) => `:engineerId${index}`).join(',')})`,
        params,
      )
    }
  }

  const [rows] = await connection.execute(
    `SELECT srwe.engineer_id, srwe.work_content, u.real_name AS engineer_name, u.username AS engineer_username
     FROM service_report_work_entries srwe
     JOIN users u ON u.id = srwe.engineer_id
     WHERE srwe.service_order_id = :orderId
     ORDER BY srwe.updated_at ASC, srwe.created_at ASC, srwe.engineer_id ASC`,
    { orderId },
  )
  return rows.map((row) => ({
    engineerId: row.engineer_id,
    engineerName: row.engineer_name || row.engineer_username || '工程师',
    workContent: row.work_content,
  }))
}

async function pruneWorkEntriesToEngineers(connection, orderId, engineerIds) {
  const keepEngineerIds = [...new Set((engineerIds || []).map(Number).filter(Boolean))]
  if (!keepEngineerIds.length) {
    await connection.execute('DELETE FROM service_report_work_entries WHERE service_order_id = :orderId', { orderId })
    return []
  }
  const params = keepEngineerIds.reduce(
    (values, id, index) => {
      values[`engineerId${index}`] = id
      return values
    },
    { orderId },
  )
  await connection.execute(
    `DELETE FROM service_report_work_entries
     WHERE service_order_id = :orderId
       AND engineer_id NOT IN (${keepEngineerIds.map((_, index) => `:engineerId${index}`).join(',')})`,
    params,
  )
}

function reportPayload(row) {
  if (!row) return null
  return {
    id: row.id,
    serviceOrderId: row.service_order_id,
    departureAt: row.departure_at,
    actualStartAt: row.actual_start_at,
    actualEndAt: row.actual_end_at,
    returnAt: row.return_at,
    workContent: row.work_content,
    workEntries: row.workEntries || [],
    result: row.result,
    resultDescription: row.result_description,
    customerConfirmName: row.customer_name,
    customerName: row.customer_name,
    customerSignatureFileId: row.customer_signature_file_id,
    customerSignature: row.customer_signature,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function parseSignatureDataUrl(dataUrl) {
  if (!dataUrl) return null
  const match = String(dataUrl).match(/^data:(image\/(?:png|jpeg));base64,([A-Za-z0-9+/=]+)$/)
  if (!match) return null
  const buffer = Buffer.from(match[2], 'base64')
  if (!buffer.length) return null
  if (buffer.length > 1024 * 1024) {
    throw badRequest('签名图片过大')
  }
  return {
    mimeType: match[1],
    extension: match[1] === 'image/jpeg' ? 'jpg' : 'png',
    buffer,
  }
}

function signatureRequestTokenHash(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex')
}

function createSignatureRequestToken() {
  return crypto.randomBytes(32).toString('base64url')
}

function normalizeEmail(value) {
  const email = String(value || '').trim()
  if (!email) return ''
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw badRequest('客户邮箱格式不正确')
  }
  return email
}

function formatMysqlDateTime(date) {
  const pad = (value) => String(value).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`
}

function resolveSignaturePublicBaseUrl(req) {
  const configured = String(req.body?.publicBaseUrl || req.query?.publicBaseUrl || '').trim().replace(/\/+$/, '')
  if (configured && /^https?:\/\//i.test(configured)) return configured
  const origin = String(req.get?.('origin') || '').trim().replace(/\/+$/, '')
  if (origin && /^https?:\/\//i.test(origin)) return origin
  const fallbackHost = String(req.get?.('host') || '').trim()
  if (!fallbackHost) return ''
  const protocol = req.protocol || 'https'
  return `${protocol}://${fallbackHost}`
}

function buildSignatureRequestUrl(req, token) {
  const baseUrl = resolveSignaturePublicBaseUrl(req)
  if (!baseUrl) return ''
  return `${baseUrl}/customer-signature/${encodeURIComponent(token)}`
}

async function saveSignatureFile(connection, orderId, dataUrl, userId) {
  const parsed = parseSignatureDataUrl(dataUrl)
  if (!parsed) return null

  const filename = `signature-${orderId}-${Date.now()}.${parsed.extension}`
  const storagePath = path.join(signatureRoot, filename)
  await fs.promises.writeFile(storagePath, parsed.buffer)

  const [result] = await connection.execute(
    `INSERT INTO files (owner_type, owner_id, original_name, storage_path, mime_type, size, uploaded_by)
     VALUES ('signature', :ownerId, :originalName, :storagePath, :mimeType, :size, :uploadedBy)`,
    {
      ownerId: orderId,
      originalName: filename,
      storagePath,
      mimeType: parsed.mimeType,
      size: parsed.buffer.length,
      uploadedBy: userId,
    },
  )

  return result.insertId
}

async function validateReusableSignatureFile(connection, fileId, { customerId, user } = {}) {
  const id = Number(fileId || 0)
  if (!id) return null
  const params = { id, customerId: Number(customerId || 0) }
  // 复用历史签名必须与最新签名拉取(latestCustomerSignature)同口径:
  // 同客户,且工程师角色仅限本人参与过的工单,防止跨客户盗用手写签名
  let engineerScopeSql = ''
  if (user && engineerScopedRoles.has(user.role)) {
    engineerScopeSql = `
           AND (
             so.assigned_engineer_id = :scopeEngineerId
             OR EXISTS (
               SELECT 1
               FROM service_order_engineers soe
               WHERE soe.service_order_id = so.id AND soe.engineer_id = :scopeEngineerId
             )
           )`
    params.scopeEngineerId = user.id
  }
  const [rows] = await connection.execute(
    `SELECT f.id
     FROM files f
     WHERE f.id = :id
       AND f.owner_type = 'signature'
       AND EXISTS (
         SELECT 1
         FROM service_reports sr
         JOIN service_orders so ON so.id = sr.service_order_id
         WHERE sr.customer_signature_file_id = f.id
           AND so.customer_id = :customerId${engineerScopeSql}
       )
     LIMIT 1`,
    params,
  )
  return rows[0] ? id : null
}

async function signatureDataUrl(fileId) {
  if (!fileId) return ''
  const rows = await query('SELECT storage_path, mime_type FROM files WHERE id = :id LIMIT 1', { id: fileId })
  const file = rows[0]
  if (!file) return ''
  try {
    const buffer = await fs.promises.readFile(file.storage_path)
    return `data:${file.mime_type};base64,${buffer.toString('base64')}`
  } catch {
    return ''
  }
}

async function hydrateReportSignature(report) {
  if (!report) return null
  if (report.customer_signature_file_id) {
    return {
      ...report,
      customer_signature: await signatureDataUrl(report.customer_signature_file_id),
    }
  }
  return report
}

async function getOrder(id) {
  await ensureServiceOrderInspectionColumns()
  const rows = await query(
    `SELECT ${orderColumns}
     FROM service_orders so
     JOIN customers c ON c.id = so.customer_id
     LEFT JOIN devices d ON d.id = so.device_id
     LEFT JOIN users u ON u.id = so.assigned_engineer_id
     LEFT JOIN users target_u ON target_u.id = so.target_engineer_id
     LEFT JOIN users confirmer ON confirmer.id = so.confirmed_by
     WHERE so.id = :id
     LIMIT 1`,
    { id },
  )
  return rows[0]
}

function assertEditable(order) {
  if (['approved', 'archived', 'cancelled'].includes(order.status)) {
    throw badRequest('当前状态不允许修改')
  }
}

function apiTokenAuditDetail(req) {
  if (req?.authType !== 'api_token') return {}
  return {
    authType: 'api_token',
    apiTokenId: req.apiToken?.id || null,
    apiTokenName: req.apiToken?.name || '',
  }
}

async function writeAudit(connection, actorId, targetId, action, detail = {}) {
  await connection.execute(
    `INSERT INTO audit_logs (actor_id, target_type, target_id, action, detail_json)
     VALUES (:actorId, 'service_order', :targetId, :action, :detailJson)`,
    {
      actorId,
      targetId,
      action,
      detailJson: JSON.stringify(detail),
    },
  )
}

function normalizeCustomerContactPhone(phone) {
  return normalizePhoneNumber(phone)
}

function cleanupStorageFiles(filePaths = []) {
  for (const filePath of filePaths) {
    if (filePath) fs.rm(filePath, { force: true }, () => {})
  }
}

async function deleteFileRowsForOrderIds(connection, orderIds) {
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : [orderIds]).map(Number).filter(Boolean))]
  if (!ids.length) return []
  const found = idParams(ids, 'fileOrderId')
  const [rows] = await connection.execute(
    `SELECT id, storage_path
     FROM files
     WHERE (owner_type = 'service_order' AND owner_id IN (${found.placeholders}))
        OR (owner_type = 'service_report' AND owner_id IN (${found.placeholders}))
        OR (
          owner_type = 'signature'
          AND owner_id IN (${found.placeholders})
          AND NOT EXISTS (
            SELECT 1
            FROM service_reports sr
            WHERE sr.customer_signature_file_id = files.id
              AND sr.service_order_id NOT IN (${found.placeholders})
          )
        )`,
    found.params,
  )
  if (!rows.length) return []
  const fileIds = idParams(rows.map((row) => row.id), 'deleteFileId')
  await connection.execute(`DELETE FROM files WHERE id IN (${fileIds.placeholders})`, fileIds.params)
  return rows.map((row) => row.storage_path).filter(Boolean)
}

async function cleanupInstallationDevicesForOrderIds(connection, orderIds, options = {}) {
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : [orderIds]).map(Number).filter(Boolean))]
  if (!ids.length) return { deletedDeviceIds: [], skippedDeviceIds: [] }

  await ensureServicePartsColumns(connection)
  await ensureServiceOrderDevicesTable(connection, { backfillLegacyDevice: options.backfillLegacyDevice !== false })
  const orderParams = idParams(ids, 'installSourceOrderId')
  const [deviceRows] = await connection.execute(
    `SELECT id
     FROM devices
     WHERE installation_source_service_order_id IN (${orderParams.placeholders})`,
    orderParams.params,
  )
  const deviceIds = deviceRows.map((row) => Number(row.id)).filter(Boolean)
  if (!deviceIds.length) return { deletedDeviceIds: [], skippedDeviceIds: [] }

  const deviceParams = idParams(deviceIds, 'installDeviceId')
  const [blockedRows] = await connection.execute(
    `SELECT DISTINCT d.id
     FROM devices d
     WHERE d.id IN (${deviceParams.placeholders})
       AND (
         EXISTS (
           SELECT 1
           FROM service_orders so
           WHERE so.device_id = d.id
             AND so.id NOT IN (${orderParams.placeholders})
         )
         OR EXISTS (
           SELECT 1
           FROM service_parts sp
           WHERE sp.device_id = d.id
             AND sp.service_order_id NOT IN (${orderParams.placeholders})
         )
         OR EXISTS (
           SELECT 1
           FROM service_order_devices sod
           WHERE sod.device_id = d.id
             AND sod.service_order_id NOT IN (${orderParams.placeholders})
         )
         OR EXISTS (
           SELECT 1
           FROM inspection_schedule_devices isd
           WHERE isd.device_id = d.id
         )
       )`,
    { ...deviceParams.params, ...orderParams.params },
  )
  const blocked = new Set(blockedRows.map((row) => Number(row.id)).filter(Boolean))
  const deletableDeviceIds = deviceIds.filter((id) => !blocked.has(id))
  if (!deletableDeviceIds.length) {
    return { deletedDeviceIds: [], skippedDeviceIds: [...blocked] }
  }

  const deletableParams = idParams(deletableDeviceIds, 'deleteInstallDeviceId')
  await connection.execute(
    `UPDATE service_orders
     SET device_id = NULL
     WHERE id IN (${orderParams.placeholders})
       AND device_id IN (${deletableParams.placeholders})`,
    { ...orderParams.params, ...deletableParams.params },
  )
  // 同上：安装来源设备被删后，其 installation 配件降级为 general 保留为历史，避免「关联设备必填」校验卡死工单
  await connection.execute(
    `UPDATE service_parts
     SET device_id = NULL, action_type = 'general'
     WHERE service_order_id IN (${orderParams.placeholders})
       AND device_id IN (${deletableParams.placeholders})`,
    { ...orderParams.params, ...deletableParams.params },
  )
  await connection.execute(
    `DELETE FROM service_order_devices
     WHERE service_order_id IN (${orderParams.placeholders})
       AND device_id IN (${deletableParams.placeholders})`,
    { ...orderParams.params, ...deletableParams.params },
  )
  await connection.execute(
    `DELETE FROM devices
     WHERE id IN (${deletableParams.placeholders})`,
    deletableParams.params,
  )

  return {
    deletedDeviceIds: deletableDeviceIds,
    skippedDeviceIds: [...blocked],
  }
}

async function loadInstallationDeviceDeletePreview(orderIds) {
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : [orderIds]).map(Number).filter(Boolean))]
  const preview = new Map()
  if (!ids.length) return preview

  await ensureServicePartsColumns()
  await ensureServiceOrderDevicesTable()
  const orderParams = idParams(ids, 'installPreviewOrderId')
  const rows = await query(
    `SELECT d.id,
            EXISTS (
              SELECT 1
              FROM service_orders so
              WHERE so.device_id = d.id
                AND so.id NOT IN (${orderParams.placeholders})
            ) AS used_by_other_order,
            EXISTS (
              SELECT 1
              FROM service_parts sp
              WHERE sp.device_id = d.id
                AND sp.service_order_id NOT IN (${orderParams.placeholders})
            ) AS used_by_other_part,
            EXISTS (
              SELECT 1
              FROM service_order_devices sod
              WHERE sod.device_id = d.id
                AND sod.service_order_id NOT IN (${orderParams.placeholders})
            ) AS used_by_other_target,
            EXISTS (
              SELECT 1
              FROM inspection_schedule_devices isd
              WHERE isd.device_id = d.id
            ) AS used_by_inspection_schedule
     FROM devices d
     WHERE d.installation_source_service_order_id IN (${orderParams.placeholders})`,
    orderParams.params,
  )
  for (const row of rows) {
    const reasons = []
    if (Number(row.used_by_other_order || 0)) reasons.push('其他工单主设备')
    if (Number(row.used_by_other_part || 0)) reasons.push('其他工单部件记录')
    if (Number(row.used_by_other_target || 0)) reasons.push('其他工单目标设备关联')
    if (Number(row.used_by_inspection_schedule || 0)) reasons.push('巡检计划')
    preview.set(Number(row.id), {
      willDelete: reasons.length === 0,
      blockedReasons: reasons,
    })
  }
  return preview
}

async function recordCustomerContact(connection, customerId, name, phone = null, engineerId = null) {
  if (!customerId || !name) return
  const normalizedPhone = normalizeCustomerContactPhone(phone)

  const [existingRows] = await connection.execute(
    `SELECT id, use_count
     FROM customer_contacts
     WHERE customer_id = :customerId AND name = :name
     ORDER BY last_used_at DESC, id DESC`,
    { customerId, name },
  )
  if (existingRows[0]) {
    const keeper = existingRows[0]
    const duplicateIds = existingRows.slice(1).map((row) => row.id)
    const duplicateUseCount = existingRows.slice(1).reduce((total, row) => total + Number(row.use_count || 0), 0)
    await connection.execute(
      `UPDATE customer_contacts
       SET phone = COALESCE(:phone, phone),
           use_count = use_count + :duplicateUseCount + 1,
           last_used_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = :id`,
      { id: keeper.id, phone: normalizedPhone || null, duplicateUseCount },
    )
    if (duplicateIds.length) {
      await mergeDuplicateCustomerContacts(connection, keeper.id, duplicateIds)
    }
    if (engineerId) {
      await recordCustomerContactUsage(connection, keeper.id, engineerId)
    }
    return
  }

  const [result] = await connection.execute(
    `INSERT INTO customer_contacts (customer_id, name, phone, use_count, last_used_at)
     VALUES (:customerId, :name, :phone, 1, CURRENT_TIMESTAMP)`,
    {
      customerId,
      name,
      phone: normalizedPhone || null,
    },
  )
  if (engineerId && result.insertId) {
    await recordCustomerContactUsage(connection, result.insertId, engineerId)
  }
}

async function recordCustomerContactUsage(connection, customerContactId, engineerId) {
  await connection.execute(
    `INSERT INTO customer_contact_usage (customer_contact_id, engineer_id, use_count, last_used_at)
     VALUES (:customerContactId, :engineerId, 1, CURRENT_TIMESTAMP)
     ON DUPLICATE KEY UPDATE
       use_count = use_count + 1,
       last_used_at = CURRENT_TIMESTAMP,
       updated_at = CURRENT_TIMESTAMP`,
    {
      customerContactId,
      engineerId,
    },
  )
}

async function mergeDuplicateCustomerContacts(connection, keeperId, duplicateIds) {
  if (!duplicateIds.length) return
  const params = duplicateIds.reduce(
    (values, id, index) => {
      values[`duplicateId${index}`] = id
      return values
    },
    { keeperId },
  )
  const placeholders = duplicateIds.map((_, index) => `:duplicateId${index}`).join(',')
  const [usageRows] = await connection.execute(
    `SELECT engineer_id, SUM(use_count) AS use_count, MAX(last_used_at) AS last_used_at
     FROM customer_contact_usage
     WHERE customer_contact_id IN (${placeholders})
     GROUP BY engineer_id`,
    params,
  )
  for (const usage of usageRows) {
    await connection.execute(
      `INSERT INTO customer_contact_usage (customer_contact_id, engineer_id, use_count, last_used_at)
       VALUES (:keeperId, :engineerId, :useCount, :lastUsedAt)
       ON DUPLICATE KEY UPDATE
         use_count = use_count + VALUES(use_count),
         last_used_at = GREATEST(last_used_at, VALUES(last_used_at)),
         updated_at = CURRENT_TIMESTAMP`,
      {
        keeperId,
        engineerId: usage.engineer_id,
        useCount: Number(usage.use_count || 0),
        lastUsedAt: usage.last_used_at,
      },
    )
  }
  await connection.execute(`DELETE FROM customer_contact_usage WHERE customer_contact_id IN (${placeholders})`, params)
  await connection.execute(`DELETE FROM customer_contacts WHERE id IN (${placeholders})`, params)
}

function normalizeEngineerIds(engineerIds, currentUserId) {
  return [...new Set([currentUserId, ...(Array.isArray(engineerIds) ? engineerIds : [])].map(Number).filter(Boolean))]
}

async function replaceOrderEngineers(connection, orderId, engineerIds, joinedBy) {
  await connection.execute('DELETE FROM service_order_engineers WHERE service_order_id = :orderId', { orderId })
  for (const engineerId of engineerIds) {
    await connection.execute(
      `INSERT INTO service_order_engineers (service_order_id, engineer_id, joined_by)
       VALUES (:orderId, :engineerId, :joinedBy)`,
      { orderId, engineerId, joinedBy },
    )
  }
}

async function listOrderEngineers(orderIds, { includeSignature = true } = {}) {
  if (!orderIds.length) return new Map()
  const params = orderIds.reduce((values, id, index) => {
    values[`orderId${index}`] = id
    return values
  }, {})
  // 签名图是 base64 大字段（单张数百 KB）：列表接口不返回（列表 UI 不用），详情/单条场景才带出
  const signatureColumn = includeSignature ? ', u.engineer_signature' : ', NULL AS engineer_signature'
  const rows = await query(
    `SELECT soe.service_order_id, u.id, u.real_name, u.username, u.phone, u.email${signatureColumn}
     FROM service_order_engineers soe
     JOIN users u ON u.id = soe.engineer_id
     WHERE soe.service_order_id IN (${orderIds.map((_, index) => `:orderId${index}`).join(',')})
     ORDER BY soe.created_at ASC, u.real_name ASC`,
    params,
  )
  return rows.reduce((groups, row) => {
    if (!groups.has(row.service_order_id)) groups.set(row.service_order_id, [])
    groups.get(row.service_order_id).push({
      id: row.id,
      realName: row.real_name,
      username: row.username,
      phone: normalizePhoneNumber(row.phone) || row.phone,
      email: row.email,
      engineerSignature: row.engineer_signature || '',
    })
    return groups
  }, new Map())
}

async function attachEngineers(rows, options) {
  const engineersByOrder = await listOrderEngineers(rows.map((row) => row.id), options)
  return rows.map((row) => ({
    ...row,
    engineers:
      engineersByOrder.get(row.id) ||
      (row.assigned_engineer_id
        ? [
            {
              id: row.assigned_engineer_id,
              realName: row.engineer_name,
              username: null,
              phone: null,
              engineerSignature: '',
            },
          ]
        : []),
  }))
}

function triggerAssignmentMail(order, orderId = order?.id) {
  sendAssignmentMail(order, order?.engineers || [])
    .then((result) => {
      if (result?.skipped) {
        console.warn('[mail] assignment notification skipped', {
          orderId,
          reason: result.reason || 'unknown',
          missing: result.missing,
          engineerIds: result.engineerIds,
        })
      }
    })
    .catch((error) => {
      console.error('[mail] assignment notification failed', { orderId, message: error?.message })
    })
}

async function queueSalesServiceOrderNotificationSafely(orderId) {
  try {
    const result = await queueSalesServiceOrderNotification(orderId)
    if (result?.skipped && !['sales_service_order_notify_disabled', 'no_customer_salesperson', 'already_notified'].includes(result.reason)) {
      console.warn('[mail] sales service-order notification queue skipped', {
        orderId,
        reason: result.reason || 'unknown',
      })
    }
  } catch (error) {
    console.error('[mail] sales service-order notification queue failed', { orderId, message: error?.message })
  }
}

async function queueInstallSupervisorNotificationSafely(orderId) {
  try {
    const result = await queueInstallSupervisorNotification(orderId)
    if (result?.skipped && !['install_supervisor_notify_disabled', 'not_install_onsite', 'order_cancelled'].includes(result.reason)) {
      console.warn('[mail] install supervisor notification queue skipped', {
        orderId,
        reason: result.reason || 'unknown',
      })
    }
  } catch (error) {
    console.error('[mail] install supervisor notification queue failed', { orderId, message: error?.message })
  }
}

async function latestCustomerSignatureRequest(orderId) {
  await ensureCustomerSignatureRequestsTable()
  const rows = await query(
    `SELECT id, service_order_id, recipient_email, status, expires_at, sent_at, signed_at, last_error, created_at, updated_at
     FROM service_order_customer_signature_requests
     WHERE service_order_id = :orderId
     ORDER BY id DESC
     LIMIT 1`,
    { orderId },
  )
  const row = rows[0]
  if (!row) return null
  return {
    id: row.id,
    serviceOrderId: row.service_order_id,
    recipientEmail: row.recipient_email,
    status: row.status,
    expiresAt: row.expires_at,
    sentAt: row.sent_at,
    signedAt: row.signed_at,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

async function markExpiredSignatureRequest(row, connection = null) {
  if (!row || !SIGNATURE_REQUEST_ACTIVE_STATUSES.has(row.status)) return
  const expiresAt = new Date(row.expires_at || row.expiresAt || 0).getTime()
  if (!expiresAt || expiresAt > Date.now()) return
  const executor = connection || { execute: query }
  await executor.execute(
    `UPDATE service_order_customer_signature_requests
     SET status = 'expired'
     WHERE id = :id AND status IN ('created', 'sent')`,
    { id: row.id },
  )
  row.status = 'expired'
}

async function attachReports(rows, { includeSignature = true } = {}) {
  const orderIds = rows.map((row) => Number(row.id)).filter(Boolean)
  if (!orderIds.length) return rows
  const found = idParams(orderIds, 'orderId')
  const [reportsByOrder, workEntriesByOrder] = await Promise.all([
    query(
      `SELECT sr.*
       FROM service_reports sr
       JOIN (
         SELECT service_order_id, MAX(id) AS latest_report_id
         FROM service_reports
         WHERE service_order_id IN (${found.placeholders})
         GROUP BY service_order_id
       ) latest
         ON latest.latest_report_id = sr.id`,
      found.params,
    ),
    loadWorkEntries(orderIds),
  ])
  const reportMap = reportsByOrder.reduce((groups, row) => {
    groups.set(Number(row.service_order_id), {
      ...row,
      // 客户签名图同为 base64 大字段：列表接口不返回（列存在时才可能携带，统一置空）
      customer_signature: includeSignature ? row.customer_signature : null,
      workEntries: workEntriesByOrder.get(Number(row.service_order_id)) || [],
    })
    return groups
  }, new Map())
  return rows.map((row) => ({ ...row, report: reportMap.get(Number(row.id)) || null }))
}

function isMineRequest(req) {
  return ['1', 'true', 'yes'].includes(String(req.query?.mine || '').toLowerCase())
}

async function participantCanAccess(orderId, user) {
  const rows = await query(
    `SELECT 1
     FROM service_orders so
     WHERE so.id = :orderId
       AND (
         so.assigned_engineer_id = :engineerId
         OR EXISTS (
           SELECT 1
           FROM service_order_engineers soe
           WHERE soe.service_order_id = so.id AND soe.engineer_id = :engineerId
         )
       )
     LIMIT 1`,
    { orderId, engineerId: user.id },
  )
  return Boolean(rows[0])
}

async function assertEngineerOwns(order, user) {
  if (!engineerScopedRoles.has(user.role)) return
  if (Number(order.assigned_engineer_id) === Number(user.id)) return
  if (await participantCanAccess(order.id, user)) return
  throw forbidden('只能操作自己参与的服务单')
}

async function assertCanViewOrder(order, user, options = {}) {
  if (isBusinessRole(user) && isBusinessHiddenOfficeOrder(order)) {
    throw forbidden('无权查看公司内勤工单')
  }

  if (user.role === 'sales') {
    assertSalesCanAccessSalesperson(order.customer_salesperson, user, forbidden)
    return
  }

  if (user.role === 'engineer' || (options.mine && engineerScopedRoles.has(user.role))) {
    await assertEngineerOwns(order, user)
  }
}

function buildListQueryParts(req, { includeStatus = true } = {}) {
  const {
    status = null,
    customerId = null,
    engineerId = null,
    keyword = '',
    customer = '',
    startDate = '',
    endDate = '',
    sortBy = 'createdAt',
    sortDir = 'desc',
  } = req.query
  const mineQuery = isMineRequest(req)
  const isEngineer = req.user.role === 'engineer'
  const isBroadRole = broadListRoles.has(req.user.role)
  const canListBroadly = isBroadRole && !mineQuery
  const effectiveEngineerId = (mineQuery || isEngineer) ? req.user.id : canListBroadly ? engineerId || null : null
  const salesScope = buildSalesCustomerScope(req.user, 'c')
  const businessVisibilityScope = buildBusinessOrderVisibilityScope(req.user, 'so', 'c')
  let statusWhereSql = '1 = 1'
  if (includeStatus && status === 'draft') {
    statusWhereSql = "so.status IN ('draft', 'assigned', 'rejected')"
  } else if (includeStatus && status === 'submitted') {
    statusWhereSql = "so.status IN ('submitted', 'approved', 'archived')"
  } else if (includeStatus && status) {
    statusWhereSql = 'so.status = :status'
  }
  const serviceTimeSql = `COALESCE(
    (
      SELECT sr.actual_start_at
      FROM service_reports sr
      WHERE sr.service_order_id = so.id
      ORDER BY sr.id DESC
      LIMIT 1
    ),
    so.planned_start_at,
    so.submitted_at,
    so.created_at
  )`
  const sortColumns = {
    orderNo: 'so.order_no',
    customerName: 'c.name',
    deviceName: deviceDisplaySql('d'),
    serviceType: 'so.service_type',
    priority: 'so.priority',
    engineerName: 'u.real_name',
    status: 'so.status',
    serviceAt: serviceTimeSql,
    plannedStartAt: serviceTimeSql,
    createdAt: 'so.id',
  }
  const sortColumn = sortColumns[sortBy] || sortColumns.createdAt
  const sortDirection = String(sortDir).toLowerCase() === 'asc' ? 'ASC' : 'DESC'
  const customerSearch = buildLikeSearch(customer, 'likeCustomer')
  const keywordTerms = splitSearchTerms(keyword)
  const keywordParams = {}
  const keywordWhereSql = keywordTerms.length
    ? keywordTerms.map((term, index) => {
      const variants = [...new Set([term, toSimplified(term), toTraditional(term)].map((value) => String(value || '').trim()).filter(Boolean))]
      variants.forEach((variant, variantIndex) => {
        keywordParams[`likeKeyword${index}_${variantIndex}`] = `%${variant}%`
      })
      return serviceOrderSearchClause(index, variants)
    }).join('\n        AND ')
    : '1 = 1'

  const fromAndWhere = `
    FROM service_orders so
    JOIN customers c ON c.id = so.customer_id
    LEFT JOIN devices d ON d.id = so.device_id
    LEFT JOIN users u ON u.id = so.assigned_engineer_id
    LEFT JOIN users target_u ON target_u.id = so.target_engineer_id
    LEFT JOIN users confirmer ON confirmer.id = so.confirmed_by
    WHERE ${statusWhereSql}
      AND (:customerId IS NULL OR so.customer_id = :customerId)
      AND (:customer = '' OR ${customerSearch.sql('c.name')})
      AND (:startDate = '' OR DATE(${serviceTimeSql}) >= :startDate)
      AND (:endDate = '' OR DATE(${serviceTimeSql}) <= :endDate)
      AND (
        :engineerId IS NULL
        OR so.assigned_engineer_id = :engineerId
        OR EXISTS (
          SELECT 1 FROM service_order_engineers soe
          WHERE soe.service_order_id = so.id AND soe.engineer_id = :engineerId
        )
      )
      ${salesScope.sql}
      ${businessVisibilityScope.sql}
      AND (${keywordWhereSql})
  `
  const params = {
    status: includeStatus ? status || null : null,
    customerId: customerId || null,
    engineerId: effectiveEngineerId,
    keyword,
    customer,
    startDate,
    endDate,
    ...customerSearch.params,
    ...keywordParams,
    ...salesScope.params,
    ...businessVisibilityScope.params,
  }
  return { params, fromAndWhere, sortColumn, sortDirection }
}

async function list(req, res) {
  await ensureServiceOrderInspectionColumns()
  const { page = '1', pageSize = '20' } = req.query
  const normalizedPage = Math.max(1, Number(page) || 1)
  const normalizedPageSize = Math.min(100, Math.max(1, Number(pageSize) || 20))
  const offset = (normalizedPage - 1) * normalizedPageSize
  const { params, fromAndWhere, sortColumn, sortDirection } = buildListQueryParts(req)
  const statsParts = buildListQueryParts(req, { includeStatus: false })

  const [countRows, rows, statusRows] = await Promise.all([
    query(`SELECT COUNT(*) AS total ${fromAndWhere}`, params),
    query(
      `SELECT ${orderColumns}
       ${fromAndWhere}
       ORDER BY ${sortColumn} ${sortDirection}, so.id DESC
       LIMIT ${normalizedPageSize} OFFSET ${offset}`,
      {
        ...params,
      },
    ),
    // 顶部统计卡片：按除状态外的全部筛选统计各状态数量（状态筛选不应让其他卡片归零）
    query(`SELECT so.status AS status, COUNT(*) AS count ${statsParts.fromAndWhere} GROUP BY so.status`, statsParts.params),
  ])

  const statusCounts = { all: 0, pending: 0, processing: 0, completed: 0 }
  for (const row of statusRows) {
    const n = Number(row.count) || 0
    statusCounts.all += n
    if (row.status === 'pending_confirmation') statusCounts.pending += n
    else if (row.status === 'in_progress') statusCounts.processing += n
    else if (['submitted', 'approved', 'archived', 'completed'].includes(row.status)) statusCounts.completed += n
  }

  res.json({
    // 列表不携带签名图 base64 大字段（engineerSignature/customerSignature；实测 limit=3 响应 1.85MB → 几十 KB），详情接口不变
    items: (await attachReports(await attachEngineers(rows, { includeSignature: false }), { includeSignature: false })).map((row) => orderPayload(row, req.user)),
    total: Number(countRows[0].total),
    page: normalizedPage,
    pageSize: normalizedPageSize,
    statusCounts,
  })
}

async function statsOverview(req, res) {
  await ensureServiceOrderInspectionColumns()
  const salesScope = buildSalesCustomerScope(req.user, 'c')
  const businessVisibilityScope = buildBusinessOrderVisibilityScope(req.user, 'so', 'c')
  const shouldScopeToEngineer = req.user.role === 'engineer' || (isMineRequest(req) && engineerScopedRoles.has(req.user.role))
  const engineerScopeSql = shouldScopeToEngineer
    ? `AND (
        so.assigned_engineer_id = :statsEngineerId
        OR EXISTS (
          SELECT 1
          FROM service_order_engineers soe_scope
          WHERE soe_scope.service_order_id = so.id AND soe_scope.engineer_id = :statsEngineerId
        )
      )`
    : ''
  const engineerVisitsScopeSql = shouldScopeToEngineer ? 'AND soe.engineer_id = :statsEngineerId' : ''
  const visibilityParams = {
    ...salesScope.params,
    ...businessVisibilityScope.params,
    ...(shouldScopeToEngineer ? { statsEngineerId: req.user.id } : {}),
  }

  const [summaryRows, trendRows, recentRows] = await Promise.all([
    query(
      `SELECT
         SUM(DATE(COALESCE(so.submitted_at, so.created_at)) = CURDATE()) AS todayTotal,
         SUM(DATE_FORMAT(COALESCE(so.submitted_at, so.created_at), '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')) AS monthTotal,
         COUNT(DISTINCT CASE
           WHEN DATE_FORMAT(COALESCE(so.submitted_at, so.created_at), '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
           THEN so.customer_id
         END) AS monthCustomers
       FROM service_orders so
       JOIN customers c ON c.id = so.customer_id
	       WHERE 1 = 1
	       ${salesScope.sql}
	       ${businessVisibilityScope.sql}
	       ${engineerScopeSql}`,
	      visibilityParams,
	    ),
    query(
      `SELECT DATE(COALESCE(so.submitted_at, so.created_at)) AS service_date, COUNT(*) AS total
       FROM service_orders so
       JOIN customers c ON c.id = so.customer_id
       WHERE DATE(COALESCE(so.submitted_at, so.created_at)) >= DATE_SUB(CURDATE(), INTERVAL 13 DAY)
       ${salesScope.sql}
       ${businessVisibilityScope.sql}
       ${engineerScopeSql}
       GROUP BY service_date
       ORDER BY service_date ASC`,
      visibilityParams,
    ),
    query(
      `SELECT ${orderColumns}
       FROM service_orders so
       JOIN customers c ON c.id = so.customer_id
       LEFT JOIN devices d ON d.id = so.device_id
       LEFT JOIN users u ON u.id = so.assigned_engineer_id
       LEFT JOIN users target_u ON target_u.id = so.target_engineer_id
       LEFT JOIN users confirmer ON confirmer.id = so.confirmed_by
       WHERE 1 = 1
       ${salesScope.sql}
       ${businessVisibilityScope.sql}
       ${engineerScopeSql}
       ORDER BY so.id DESC
       LIMIT 8`,
      visibilityParams,
    ),
  ])

  const engineerRows = await query(
    `SELECT COUNT(*) AS total
     FROM service_order_engineers soe
     JOIN service_orders so ON so.id = soe.service_order_id
     JOIN customers c ON c.id = so.customer_id
     WHERE DATE_FORMAT(COALESCE(so.submitted_at, so.created_at), '%Y-%m') = DATE_FORMAT(CURDATE(), '%Y-%m')
     ${salesScope.sql}
     ${businessVisibilityScope.sql}
     ${engineerVisitsScopeSql}`,
    visibilityParams,
  )

  const trendMap = new Map(trendRows.map((row) => [String(row.service_date).slice(0, 10), Number(row.total)]))
  const trend = []
  for (let index = 13; index >= 0; index -= 1) {
    const key = shanghaiDateKey(index)
    trend.push({
      date: key,
      total: trendMap.get(key) || 0,
    })
  }

  const summary = summaryRows[0] || {}
  res.json({
    summary: {
      todayTotal: Number(summary.todayTotal || 0),
      monthTotal: Number(summary.monthTotal || 0),
      monthCustomers: Number(summary.monthCustomers || 0),
      monthEngineerVisits: Number(engineerRows[0]?.total || 0),
    },
    trend,
    recent: (await attachEngineers(recentRows, { includeSignature: false })).map((row) => orderPayload(row, req.user)),
  })
}

async function timesheetMonthly(req, res) {
  await ensureServiceOrderInspectionColumns()
  await ensureTimesheetManualEntriesTable()
  const includeWorkSummary = String(req.query.includeWorkSummary || '') === '1'
  if (includeWorkSummary && req.user.role === 'assistant') {
    throw forbidden('助理无权生成 AI 运营总结')
  }
  const { month, startDate, endDate, label } = timesheetDateRange(req.query)
  const requestedEngineerId = req.user.role === 'engineer' || (isMineRequest(req) && engineerScopedRoles.has(req.user.role))
    ? req.user.id
    : req.query.engineerId || ''
  const filterEngineerId = requestedEngineerId && requestedEngineerId !== 'all' ? Number(requestedEngineerId) : null
  const engineerFilterSql = filterEngineerId ? 'AND participants.engineer_id = :engineerId' : ''
  const salesScope = buildSalesCustomerScope(req.user, 'c')
  const requestedCustomerId = String(req.query.customerId || '').trim()
  const filterCustomerId = requestedCustomerId && requestedCustomerId !== 'all' ? Number(requestedCustomerId) : null
  const customerFilterSql = filterCustomerId ? 'AND so.customer_id = :customerId' : ''
  const requestedSalesperson = String(req.query.salesperson || '').trim()
  const filterSalesperson = req.user.role === 'sales' || requestedSalesperson === 'all' ? '' : requestedSalesperson
  const salespersonFilterSql = filterSalesperson
    ? filterSalesperson === '__unassigned'
      ? "AND (c.salesperson IS NULL OR c.salesperson = '')"
      : 'AND c.salesperson = :salesperson'
    : ''
  const businessVisibilityScope = buildBusinessOrderVisibilityScope(req.user, 'so', 'c')

  const rows = await query(
    `SELECT
       so.id, so.order_no, so.service_mode, so.service_type, so.timesheet_category, so.timesheet_salesperson,
       so.issue_description, so.internal_note, so.planned_start_at,
       so.submitted_at, so.created_at, c.name AS customer_name, c.salesperson AS customer_salesperson,
       ${deviceDisplaySql('d')} AS device_name,
       sr.actual_start_at, sr.work_content, sr.result, sr.result_description,
       work_entries.work_content AS work_entries_content,
       u.real_name AS engineer_name
     FROM service_orders so
     JOIN (
       SELECT service_order_id, engineer_id FROM service_order_engineers
       UNION
       SELECT id AS service_order_id, assigned_engineer_id AS engineer_id
       FROM service_orders
       WHERE assigned_engineer_id IS NOT NULL
     ) participants ON participants.service_order_id = so.id
     JOIN users u ON u.id = participants.engineer_id AND u.role IN ('engineer', 'engineering_supervisor')
     JOIN customers c ON c.id = so.customer_id
     LEFT JOIN devices d ON d.id = so.device_id
     LEFT JOIN service_reports sr ON sr.service_order_id = so.id
     LEFT JOIN (
       SELECT srwe.service_order_id,
              GROUP_CONCAT(CONCAT(COALESCE(uwe.real_name, uwe.username, '工程师'), '：', srwe.work_content) SEPARATOR '\n\n') AS work_content
       FROM service_report_work_entries srwe
       JOIN users uwe ON uwe.id = srwe.engineer_id
       GROUP BY srwe.service_order_id
     ) work_entries ON work_entries.service_order_id = so.id
     WHERE DATE(COALESCE(sr.actual_start_at, so.planned_start_at, so.submitted_at, so.created_at)) >= :startDate
       AND DATE(COALESCE(sr.actual_start_at, so.planned_start_at, so.submitted_at, so.created_at)) <= :endDate
       AND so.status <> 'cancelled'
       ${engineerFilterSql}
       ${customerFilterSql}
       ${salespersonFilterSql}
       ${salesScope.sql}
       ${businessVisibilityScope.sql}
     ORDER BY u.real_name, COALESCE(sr.actual_start_at, so.planned_start_at, so.submitted_at, so.created_at), so.id`,
    {
      engineerId: filterEngineerId,
      customerId: filterCustomerId,
      salesperson: filterSalesperson,
      startDate,
      endDate,
      ...salesScope.params,
      ...businessVisibilityScope.params,
    },
  )
  const shouldExcludeManualRows = req.user.role === 'sales' || Boolean(filterCustomerId || filterSalesperson)
  const manualRows = shouldExcludeManualRows
    ? []
    : await query(
        `SELECT tme.id, tme.engineer_id, tme.entry_date, tme.category, tme.customer_project,
                tme.work_content, tme.progress, tme.remark, u.real_name AS engineer_name
         FROM timesheet_manual_entries tme
         JOIN users u ON u.id = tme.engineer_id AND u.role IN ('engineer', 'engineering_supervisor')
         WHERE tme.entry_date >= :startDate
           AND tme.entry_date <= :endDate
           ${filterEngineerId ? 'AND tme.engineer_id = :engineerId' : ''}
         ORDER BY u.real_name, tme.entry_date, tme.id`,
        {
          engineerId: filterEngineerId,
          startDate,
          endDate,
        },
      )

  const serviceItems = rows.map((row) => {
    const date = String(row.actual_start_at || row.planned_start_at || row.submitted_at || row.created_at).slice(0, 10)
    const [workNature, category] = timesheetType(row.service_type, row.service_mode)
    return {
      source: 'service_order',
      serviceOrderId: row.id,
      orderNo: row.order_no,
      serviceMode: row.service_mode || 'onsite',
      engineerName: row.engineer_name || req.user.real_name || req.user.username,
      date,
      weekday: weekdayText(date),
      workNature,
      category:
        row.service_mode === 'remote'
          ? row.timesheet_category || category
          : row.service_mode === 'office'
            ? row.timesheet_category || category
            : category,
      customerName: row.customer_name,
      productName: row.service_mode === 'office' ? row.internal_note || '' : row.device_name || '',
      workContent: joinTimesheetWorkContent(
        row.work_entries_content,
        row.work_content,
        row.result_description,
        row.issue_description,
      ),
      salesperson: row.timesheet_salesperson || row.customer_salesperson || '',
      progress:
        {
          resolved: '已完成',
          unresolved: '未完成',
          follow_up_required: '擱置中',
        }[row.result] || '已完成',
      workHours: 1,
      remark: row.order_no,
    }
  })
  const manualItems = manualRows.map((row) => {
    const date = String(row.entry_date).slice(0, 10)
    return {
      source: 'manual',
      manualEntryId: row.id,
      serviceOrderId: null,
      orderNo: '',
      serviceMode: 'manual',
      engineerName: row.engineer_name || req.user.real_name || req.user.username,
      date,
      weekday: weekdayText(date),
      workNature: '内部工作',
      category: row.category,
      customerName: row.customer_project || '',
      productName: row.customer_project || '',
      workContent: row.work_content,
      salesperson: '',
      progress: row.progress || '已完成',
      remark: row.remark || '',
    }
  })
  const items = [...serviceItems, ...manualItems].sort((left, right) => {
    const dateCompare = String(left.date).localeCompare(String(right.date))
    if (dateCompare) return dateCompare
    return String(left.engineerName).localeCompare(String(right.engineerName), 'zh-Hans-CN')
  })

  const response = {
    month,
    startDate,
    endDate,
    label,
    engineerName: toTraditional(filterEngineerId ? rows[0]?.engineer_name || manualRows[0]?.engineer_name || req.user.real_name || req.user.username : '全部工程師'),
    filters: {
      customerId: filterCustomerId || null,
      salesperson: filterSalesperson || '',
      engineerId: filterEngineerId || null,
    },
    items,
  }

  if (includeWorkSummary) {
    const summaryPayload = {
      ...response,
      ...(filterEngineerId ? {
        scope: {
          type: 'engineer',
          name: rows[0]?.engineer_name || manualRows[0]?.engineer_name || req.user.real_name || req.user.username || '',
          description: '工程师工作月报',
        },
      } : {}),
    }

    // 客户端请求 text/event-stream 时，用 SSE 流式返回生成进度，避免用户干等
    const wantsStream = String(req.headers.accept || '').includes('text/event-stream')
    if (wantsStream) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })
      const writeEvent = (event, data) => {
        if (res.writableEnded) return
        res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`)
      }
      writeEvent('progress', { stage: 'query', progress: 3, message: '正在准备数据…' })
      try {
        response.workSummary = await generateTimesheetWorkSummary(summaryPayload, (progress) => writeEvent('progress', progress))
        writeEvent('result', response)
      } catch (error) {
        writeEvent('error', { message: error?.message || 'AI 总结生成失败' })
      }
      res.end()
      return
    }

    response.workSummary = await generateTimesheetWorkSummary(summaryPayload)
  }

  res.json(response)
}

async function createTimesheetManualEntry(req, res) {
  await ensureTimesheetManualEntriesTable()
  const { entryDate, category, customerProject, workContent, progress, remark } = req.body || {}
  const normalizedDate = normalizeDateInput(entryDate, '')
  const normalizedCategory = normalizeManualEntryCategory(category)
  const missing = []
  if (!normalizedDate) missing.push('日期')
  if (!normalizedCategory) missing.push('类别')
  if (!String(workContent || '').trim()) missing.push('工作内容')
  if (missing.length) {
    throw badRequest(`请先补充必填项：${missing.join('、')}`)
  }

  const created = await transaction(async (connection) => {
    const [result] = await connection.execute(
      `INSERT INTO timesheet_manual_entries (
         engineer_id, entry_date, category, customer_project, work_content, progress, remark, created_by
       )
       VALUES (
         :engineerId, :entryDate, :category, :customerProject, :workContent, :progress, :remark, :createdBy
       )`,
      {
        engineerId: req.user.id,
        entryDate: normalizedDate,
        category: normalizedCategory,
        customerProject: String(customerProject || '').trim() || null,
        workContent: String(workContent || '').trim(),
        progress: normalizeProgress(progress),
        remark: String(remark || '').trim() || null,
        createdBy: req.user.id,
      },
    )
    await writeAudit(connection, req.user.id, result.insertId, 'timesheet_manual_entry_create')
    return { id: result.insertId }
  })

  res.status(201).json(created)
}

async function deleteTimesheetManualEntry(req, res) {
  await ensureTimesheetManualEntriesTable()
  const rows = await query('SELECT id, engineer_id FROM timesheet_manual_entries WHERE id = :id LIMIT 1', { id: req.params.id })
  const entry = rows[0]
  if (!entry) {
    throw notFound('月报条目不存在')
  }
  if (Number(entry.engineer_id) !== Number(req.user.id)) {
    throw forbidden('只能删除自己的月报条目')
  }

  await transaction(async (connection) => {
    await connection.execute('DELETE FROM timesheet_manual_entries WHERE id = :id', { id: req.params.id })
    await writeAudit(connection, req.user.id, req.params.id, 'timesheet_manual_entry_delete')
  })
  res.status(204).end()
}

async function customerSalesperson(connection, customerId) {
  if (!customerId) return null
  const [rows] = await connection.execute('SELECT salesperson FROM customers WHERE id = :customerId LIMIT 1', { customerId })
  return rows[0]?.salesperson || null
}

async function customerDefaultContact(connection, customerId) {
  if (!customerId) return { contactName: null, contactPhone: null }
  const [rows] = await connection.execute(
    'SELECT contact_name, contact_phone FROM customers WHERE id = :customerId LIMIT 1',
    { customerId },
  )
  const row = rows[0] || {}
  return {
    contactName: row.contact_name || null,
    contactPhone: normalizeCustomerContactPhone(row.contact_phone) || row.contact_phone || null,
  }
}

async function assertDeviceBelongsToCustomer(connection, deviceId, customerId) {
  if (!deviceId) return
  const [rows] = await connection.execute('SELECT id FROM devices WHERE id = :deviceId AND customer_id = :customerId LIMIT 1', {
    deviceId,
    customerId,
  })
  if (!rows[0]) {
    throw badRequest('设备不属于所选客户')
  }
}

function normalizeInstallDevicesPayload(installDevices = [], legacyDevice = {}) {
  const hasExplicitInstallDevices = Array.isArray(installDevices) && installDevices.length > 0
  const rawDevices = hasExplicitInstallDevices ? installDevices : []
  const normalized = rawDevices
    .map((device, index) => {
      const deviceId = Number(device?.deviceId || device?.device_id || 0) || null
      const model = String(device?.model || device?.deviceModel || device?.device_model || '').trim()
      const name = String(device?.name || device?.deviceName || device?.device_name || '').trim()
      const pn = String(device?.pn || device?.devicePn || device?.device_pn || '').trim()
      const serialNo = String(device?.serialNo || device?.serial_no || device?.deviceSerialNo || device?.device_serial_no || '').trim()
      const remark = String(device?.remark || device?.deviceRemark || device?.device_remark || '').trim()
      return {
        id: String(device?.id || device?.draftId || device?.draft_id || `install-${index + 1}`),
        inputMode: String(device?.inputMode || device?.input_mode || '').trim() === 'existing' || deviceId ? 'existing' : 'manual',
        deviceId,
        name,
        model,
        pn,
        serialNo,
        remark,
        hasPayload: Boolean(deviceId || name || model || pn || serialNo || remark),
        fromLegacy: false,
      }
    })
    .filter((device) => device.hasPayload)

  if (hasExplicitInstallDevices || normalized.length) return normalized

  const legacyId = Number(legacyDevice.deviceId || 0) || null
  const legacy = {
    id: '__legacy_install_device__',
    inputMode: legacyId ? 'existing' : 'manual',
    deviceId: legacyId,
    name: String(legacyDevice.deviceName || '').trim(),
    model: String(legacyDevice.deviceModel || '').trim(),
    pn: String(legacyDevice.devicePn || '').trim(),
    serialNo: String(legacyDevice.deviceSerialNo || '').trim(),
    remark: String(legacyDevice.deviceRemark || '').trim(),
    fromLegacy: true,
  }
  legacy.hasPayload = Boolean(legacy.deviceId || legacy.name || legacy.model || legacy.pn || legacy.serialNo || legacy.remark)
  return legacy.hasPayload ? [legacy] : []
}

async function ensureDeviceMaintenanceTypeEnum(connection) {
  if (deviceMaintenanceTypeEnumReady) return
  const execute = connection ? connection.execute.bind(connection) : async (sql, params = {}) => [await query(sql, params)]
  const [rows] = await execute(
    `SELECT column_type AS columnType
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'devices'
       AND column_name = 'maintenance_type'
     LIMIT 1`,
  )
  const columnType = rows[0]?.columnType || rows[0]?.column_type || ''
  if (columnType && !String(columnType).includes('pending_confirmation')) {
    await execute(
      "ALTER TABLE devices MODIFY COLUMN maintenance_type ENUM('pending_confirmation', 'none', 'original_manufacturer', 'our_maintenance') NOT NULL DEFAULT 'pending_confirmation'",
    )
    await execute("UPDATE devices SET maintenance_type = 'pending_confirmation' WHERE maintenance_type = 'none'")
  }
  deviceMaintenanceTypeEnumReady = true
}

async function ensureInstallationSourceIndex() {
  if (installationSourceIndexReady) return
  const rows = await query(
    `SELECT index_name, non_unique
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'devices'
       AND column_name = 'installation_source_service_order_id'`,
  )
  if (!rows.some((row) => Number(row.non_unique) === 1)) {
    await query('ALTER TABLE devices ADD KEY idx_devices_installation_source_service_order_id (installation_source_service_order_id)')
  }
  if (rows.some((row) => row.index_name === 'uk_devices_installation_source_service_order_id')) {
    await query('ALTER TABLE devices DROP INDEX uk_devices_installation_source_service_order_id')
  }
  installationSourceIndexReady = true
}

async function resolveInstallDevices(connection, installDevices, { customerId, serviceOrderId = null, updateLegacyExisting = false } = {}) {
  await ensureDeviceMaintenanceTypeEnum(connection)
  const installDeviceIdMap = new Map()
  const createdDeviceIds = []
  const resolvedDevices = []

  for (const device of installDevices) {
    if (device.deviceId) {
      await assertDeviceBelongsToCustomer(connection, device.deviceId, customerId)
      const hasFieldUpdates = Boolean(device.name || device.model || device.pn || device.serialNo || device.remark)
      // 仅允许更新本工单自己创建的安装设备(或历史单设备字段),避免误改客户已有资产
      const updatesOwnDevice = Boolean(updateLegacyExisting && serviceOrderId && !device.fromLegacy)
      if (updateLegacyExisting && hasFieldUpdates && (device.fromLegacy || updatesOwnDevice)) {
        if (!device.model) throw badRequest('安装设备型号不能为空')
        await connection.execute(
          `UPDATE devices
           SET name = :deviceName,
               model = :deviceModel,
               pn = :devicePn,
               serial_no = :deviceSerialNo,
               remark = :deviceRemark
           WHERE id = :deviceId
             AND (:fromLegacy = 1 OR installation_source_service_order_id = :serviceOrderId)`,
          {
            deviceId: device.deviceId,
            deviceName: device.name || null,
            deviceModel: device.model || null,
            devicePn: device.pn || null,
            deviceSerialNo: device.serialNo || null,
            deviceRemark: device.remark || null,
            fromLegacy: device.fromLegacy ? 1 : 0,
            serviceOrderId,
          },
        )
      }
      installDeviceIdMap.set(device.id, device.deviceId)
      resolvedDevices.push({ ...device, resolvedDeviceId: device.deviceId, created: false })
      continue
    }

    if (!device.model) {
      throw badRequest('安装设备型号不能为空')
    }
    const [deviceResult] = await connection.execute(
      `INSERT INTO devices (
         customer_id, name, model, pn, serial_no, remark, maintenance_type, installation_source_service_order_id
       )
       VALUES (:customerId, :deviceName, :deviceModel, :devicePn, :deviceSerialNo, :deviceRemark, 'pending_confirmation', :serviceOrderId)`,
      {
        customerId,
        deviceName: device.name || null,
        deviceModel: device.model,
        devicePn: device.pn || null,
        deviceSerialNo: device.serialNo || null,
        deviceRemark: device.remark || null,
        serviceOrderId,
      },
    )
    const resolvedDeviceId = deviceResult.insertId
    installDeviceIdMap.set(device.id, resolvedDeviceId)
    createdDeviceIds.push(resolvedDeviceId)
    resolvedDevices.push({ ...device, resolvedDeviceId, created: true })
  }

  return {
    installDeviceIdMap,
    createdDeviceIds,
    resolvedDevices,
    primaryDeviceId: resolvedDevices[0]?.resolvedDeviceId || null,
  }
}

async function markInstallDevicesSource(connection, deviceIds, serviceOrderId) {
  for (const deviceId of deviceIds) {
    await connection.execute(
      `UPDATE devices
       SET installation_source_service_order_id = COALESCE(installation_source_service_order_id, :serviceOrderId)
       WHERE id = :deviceId`,
      { deviceId, serviceOrderId },
    )
  }
}

function normalizeServiceParts(parts = [], { fallbackActionType = 'general', fallbackDeviceId = null, installDeviceIdMap = new Map() } = {}) {
  if (!Array.isArray(parts)) return []
  return parts
    .map((part) => {
      const partName = String(part?.partName || part?.part_name || '').trim()
      if (!partName) return null
      const installDeviceDraftId = String(part?.installDeviceDraftId || part?.install_device_draft_id || '').trim()
      const mappedInstallDeviceId = installDeviceDraftId ? installDeviceIdMap.get(installDeviceDraftId) : null
      // 现场登记新设备（客户设备未录入时）：有 newDeviceModel 则不 fallback 主设备，保存时先建设备档案
      const newDeviceModel = String(part?.newDeviceModel || '').trim()
      const deviceId = Number(part?.deviceId || part?.device_id || mappedInstallDeviceId || (!installDeviceDraftId && !newDeviceModel ? fallbackDeviceId : null) || 0) || null
      return {
        deviceId,
        actionType: normalizePartActionType(part?.actionType || part?.action_type, fallbackActionType),
        partName,
        partNo: String(part?.partNo || part?.part_no || '').trim() || null,
        quantity: Number(part?.quantity || 1) || 1,
        unit: String(part?.unit || '').trim() || null,
        remark: String(part?.remark || '').trim() || null,
        newDeviceName: String(part?.newDeviceName || '').trim() || null,
        newDeviceModel: newDeviceModel || null,
        newDeviceSerialNo: String(part?.newDeviceSerialNo || '').trim() || null,
        newDeviceRemark: String(part?.newDeviceRemark || '').trim() || null,
      }
    })
    .filter(Boolean)
}

async function saveServiceParts(connection, orderId, parts, { customerId, fallbackActionType = 'general', fallbackDeviceId = null, installDeviceIdMap = new Map() } = {}) {
  await ensureServicePartsColumns(connection)
  await ensureDeviceMaintenanceTypeEnum(connection)
  const linkedDeviceIds = []
  const normalizedParts = normalizeServiceParts(parts, { fallbackActionType, fallbackDeviceId, installDeviceIdMap })
  const newDeviceIdBySerial = new Map()
  for (const part of normalizedParts) {
    // 现场登记新设备：先为客户建设备档案（维保类型待确认），再关联备件记录（2026-11-06 佬裁决）
    // 设备登记不收集 PN（PN 是配件/部件字段），型号+序列号必填；
    // 同一台新设备换多个备件：按序列号去重，同单共享设备 id；客户已有同序列号设备则直接复用，不重复建档
    if (!part.deviceId && part.newDeviceModel) {
      if (!part.newDeviceSerialNo) throw badRequest('登记新设备的序列号不能为空')
      const serialKey = part.newDeviceSerialNo
      if (newDeviceIdBySerial.has(serialKey)) {
        part.deviceId = newDeviceIdBySerial.get(serialKey)
      } else {
        const [existingRows] = await connection.execute(
          'SELECT id FROM devices WHERE customer_id = :customerId AND serial_no = :serialNo ORDER BY id ASC LIMIT 1',
          { customerId, serialNo: serialKey },
        )
        if (existingRows.length) {
          part.deviceId = Number(existingRows[0].id)
        } else {
          const [deviceResult] = await connection.execute(
            `INSERT INTO devices (
               customer_id, name, model, serial_no, remark, maintenance_type, installation_source_service_order_id
             )
             VALUES (:customerId, :deviceName, :deviceModel, :deviceSerialNo, :deviceRemark, 'pending_confirmation', :orderId)`,
            {
              customerId,
              deviceName: part.newDeviceName || null,
              deviceModel: part.newDeviceModel,
              deviceSerialNo: part.newDeviceSerialNo || null,
              deviceRemark: part.newDeviceRemark || null,
              orderId,
            },
          )
          part.deviceId = deviceResult.insertId
        }
        newDeviceIdBySerial.set(serialKey, part.deviceId)
      }
    }
    if (['replacement', 'installation'].includes(part.actionType) && !part.deviceId) {
      throw badRequest('请选择备件或硬件部件关联设备')
    }
    if (part.deviceId) {
      await assertDeviceBelongsToCustomer(connection, part.deviceId, customerId)
      linkedDeviceIds.push(part.deviceId)
    }
    await connection.execute(
      `INSERT INTO service_parts (service_order_id, device_id, action_type, part_name, part_no, quantity, unit, remark)
       VALUES (:orderId, :deviceId, :actionType, :partName, :partNo, :quantity, :unit, :remark)`,
      {
        orderId,
        deviceId: part.deviceId,
        actionType: part.actionType,
        partName: part.partName,
        partNo: part.partNo,
        quantity: part.quantity,
        unit: part.unit,
        remark: part.remark,
      },
    )
  }
  return linkedDeviceIds
}

// 反向联动（2026-11-06 佬裁决）：备件/部件关联的设备自动补进目标设备（service_order_devices），
// 换件场景只需填备件行，目标设备自动生成；只增不删，不影响手填的目标设备。
async function syncPartDevicesToTargetDevices(connection, orderId, partDeviceIds = []) {
  const uniqueIds = [...new Set(partDeviceIds.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0))]
  if (!uniqueIds.length) return
  await ensureServiceOrderDevicesTable(connection)
  for (const deviceId of uniqueIds) {
    await connection.execute(
      `INSERT IGNORE INTO service_order_devices (service_order_id, device_id)
       VALUES (:orderId, :deviceId)`,
      { orderId, deviceId },
    )
  }
}

function normalizeTargetDeviceIds(values = [], fallbackDeviceId = null) {
  const rawValues = Array.isArray(values) ? values : []
  const ids = rawValues.map((value) => Number(value)).filter((value) => Number.isFinite(value) && value > 0)
  const fallback = Number(fallbackDeviceId || 0)
  if (fallback > 0) ids.unshift(fallback)
  return [...new Set(ids)]
}

async function loadOrderTargetDeviceIds(connection, orderId) {
  await ensureServiceOrderDevicesTable(connection)
  const [rows] = await connection.execute(
    `SELECT device_id
     FROM service_order_devices
     WHERE service_order_id = :orderId
     ORDER BY created_at ASC, device_id ASC`,
    { orderId },
  )
  return rows.map((row) => Number(row.device_id)).filter(Boolean)
}

async function saveOrderTargetDevices(connection, orderId, targetDeviceIds, customerId) {
  await ensureServiceOrderDevicesTable(connection)
  const ids = normalizeTargetDeviceIds(targetDeviceIds)
  for (const deviceId of ids) {
    await assertDeviceBelongsToCustomer(connection, deviceId, customerId)
  }
  await connection.execute('DELETE FROM service_order_devices WHERE service_order_id = :orderId', { orderId })
  for (const deviceId of ids) {
    await connection.execute(
      `INSERT INTO service_order_devices (service_order_id, device_id)
       VALUES (:orderId, :deviceId)`,
      { orderId, deviceId },
    )
  }
}

function defaultPartActionType(serviceMode, serviceType, timesheetCategory = '') {
  const remoteCategory = String(timesheetCategory || '').trim()
  if (serviceMode === 'remote' && ['协调', '远程协调', '沟通协调'].includes(remoteCategory)) return 'replacement'
  if (serviceMode !== 'onsite') return 'general'
  if (serviceType === 'repair') return 'replacement'
  if (serviceType === 'install') return 'installation'
  return 'general'
}

async function create(req, res) {
  await ensureServiceOrderInspectionColumns()
  const {
    customerId,
    deviceId,
    targetDeviceIds = [],
    serviceMode = 'onsite',
    serviceType,
    timesheetCategory,
    timesheetSalesperson,
    engineerId,
    primaryEngineerId,
    engineerIds = [],
    plannedStartAt,
    plannedEndAt,
    priority = 'normal',
    issueDescription,
    internalNote,
  } =
    req.body || {}

  if (!customerId || !serviceType || !issueDescription) {
    throw badRequest('客户、服务类型和问题描述不能为空')
  }
  const requestedEngineerIds = Array.isArray(engineerIds) ? engineerIds : []
  const normalizedPrimaryEngineerId = Number(primaryEngineerId || engineerId || requestedEngineerIds[0] || 0)
  const normalizedEngineerIds = [...new Set([normalizedPrimaryEngineerId, ...requestedEngineerIds].map(Number).filter(Boolean))]
  const normalizedPlannedStartAt = String(plannedStartAt || '').trim() || null
  const normalizedPlannedEndAt = String(plannedEndAt || '').trim() || null
  if (normalizedPlannedStartAt && normalizedPlannedEndAt && normalizedPlannedEndAt < normalizedPlannedStartAt) {
    throw badRequest('计划结束时间不能早于开始时间')
  }
  const effectiveServiceMode = ['remote', 'office'].includes(serviceMode) ? serviceMode : 'onsite'

  const result = await transaction(async (connection) => {
    if (normalizedEngineerIds.length) {
      const found = idParams(normalizedEngineerIds, 'engineerId')
      const [engineerRows] = await connection.execute(
        `SELECT id
         FROM users
         WHERE id IN (${found.placeholders})
           AND role IN ('engineer', 'engineering_supervisor')
           AND status = 'active'`,
        found.params,
      )
      if (engineerRows.length !== normalizedEngineerIds.length) {
        throw badRequest('派发工程师不存在或未启用')
      }
    }
    const now = new Date()
    const prefix = buildOrderNo(0, now).slice(0, 10)
    const [countRows] = await connection.execute(
      `SELECT COUNT(*) AS total
       FROM service_orders
       WHERE order_no LIKE :prefix
       FOR UPDATE`,
      // issue #8：锁定读串行化并发单号生成,避免 COUNT+1 撞唯一键 409（FOR UPDATE 为当前读,能看到最新已提交行）
      { prefix: `${prefix}%` },
    )
    const orderNo = buildOrderNo(Number(countRows[0].total) + 1, now)
    const status = normalizedPrimaryEngineerId ? 'assigned' : 'draft'
    const salespersonSnapshot = timesheetSalesperson || (await customerSalesperson(connection, customerId))
    const defaultContact = await customerDefaultContact(connection, customerId)

    const [insertResult] = await connection.execute(
      `INSERT INTO service_orders (
         order_no, customer_id, contact_name, contact_phone, service_mode, service_type, timesheet_category, timesheet_salesperson,
         priority, status, issue_description,
         assigned_engineer_id, target_engineer_id, planned_start_at, planned_end_at, internal_note, created_by
       )
       VALUES (
         :orderNo, :customerId, :contactName, :contactPhone, :serviceMode, :serviceType, :timesheetCategory, :timesheetSalesperson,
         :priority, :status, :issueDescription,
         :assignedEngineerId, :targetEngineerId, :plannedStartAt, :plannedEndAt, :internalNote, :createdBy
       )`,
      {
        orderNo,
        customerId,
        contactName: defaultContact.contactName,
        contactPhone: defaultContact.contactPhone,
        serviceMode: effectiveServiceMode,
        serviceType,
        timesheetCategory: timesheetCategory || null,
        timesheetSalesperson: salespersonSnapshot,
        priority,
        status,
        issueDescription,
        assignedEngineerId: normalizedPrimaryEngineerId || null,
        targetEngineerId: normalizedPrimaryEngineerId || null,
        plannedStartAt: normalizedPlannedStartAt,
        plannedEndAt: normalizedPlannedEndAt,
        internalNote: effectiveServiceMode === 'office' ? null : internalNote || null,
        createdBy: req.user.id,
      },
    )

    if (normalizedEngineerIds.length) {
      await replaceOrderEngineers(connection, insertResult.insertId, normalizedEngineerIds, req.user.id)
    }
    await saveOrderTargetDevices(connection, insertResult.insertId, normalizeTargetDeviceIds(targetDeviceIds, deviceId), customerId)

    await writeAudit(connection, req.user.id, insertResult.insertId, 'create', {
      status,
      primaryEngineerId: normalizedPrimaryEngineerId || null,
      engineerIds: normalizedEngineerIds,
      plannedStartAt: normalizedPlannedStartAt,
      plannedEndAt: normalizedPlannedEndAt,
    })
    return { id: insertResult.insertId, orderNo }
  })

  if (normalizedEngineerIds.length) {
    const createdOrder = (await attachEngineers([await getOrder(result.id)]))[0]
    triggerAssignmentMail(createdOrder, result.id)
  }

  res.status(201).json(result)
}

async function createSelfReport(req, res) {
  await ensureServiceOrderInspectionColumns()
  const {
    customerId,
    customerName,
    customerAddress,
    customerLatitude,
    customerLongitude,
    customerMapProvider,
    customerMapPoiId,
    customerMapPoiName,
    customerMapAddress,
    contactName,
    contactPhone,
    deviceId,
    deviceName,
    deviceModel,
    devicePn,
    deviceSerialNo,
    deviceRemark,
    targetDeviceIds = [],
    serviceMode = 'onsite',
    serviceType = 'repair',
    serviceModules,
    timesheetCategory,
    timesheetSalesperson,
    priority = 'normal',
    issueDescription,
    internalNote,
    departureAt,
    actualStartAt,
    actualEndAt,
    returnAt,
    workContent,
    workEntries = [],
    result,
    resultDescription,
    customerSignature,
    customerSignatureFileId,
    customerSignatureMode,
    engineerIds = [],
    installDevices = [],
    parts = [],
  } = req.body || {}

  const effectiveServiceMode = ['remote', 'office'].includes(serviceMode) ? serviceMode : 'onsite'
  const normalizedServiceModules = normalizeSubmittedServiceModules(serviceModules, {
    serviceMode: effectiveServiceMode,
    serviceType,
    timesheetCategory,
    parts,
  })
  const useElectronicCustomerSignature = effectiveServiceMode === 'onsite'
    && String(customerSignatureMode || '').trim() === 'electronic'
    && !customerSignature
    && !customerSignatureFileId
  const shouldSyncCustomerProfile = effectiveServiceMode !== 'office'
  const customerProfileContactName = shouldSyncCustomerProfile ? contactName : null
  const customerProfileContactPhone = shouldSyncCustomerProfile ? normalizeCustomerContactPhone(contactPhone) : null
  const normalizedResult = normalizeReportResult(result)
  const missing = []
  if (!customerId && !customerName) missing.push('客户名称')
  if (effectiveServiceMode === 'onsite' && !customerAddress) missing.push('客户地址')
  if (effectiveServiceMode !== 'office' && !contactName) missing.push('客户联系人')
  if (effectiveServiceMode !== 'office' && !contactPhone) missing.push('联系人电话')
  if (effectiveServiceMode === 'onsite' && !serviceType) missing.push('服务类型')
  if (effectiveServiceMode !== 'onsite' && !timesheetCategory) missing.push('工时类别')
  if (!issueDescription) missing.push(effectiveServiceMode === 'onsite' ? '问题描述' : effectiveServiceMode === 'office' ? '内勤工作事项' : '服务需求')
  if (!hasSubmittedWorkContent(workContent, workEntries)) missing.push(effectiveServiceMode === 'onsite' ? '现场处理记录' : effectiveServiceMode === 'office' ? '工作内容' : '处理记录')
  if (effectiveServiceMode !== 'office' && !normalizedResult) missing.push('处理结果')
  if (!actualStartAt) missing.push(effectiveServiceMode === 'onsite' ? '到达时间' : '开始时间')
  if (!actualEndAt) missing.push('完成时间')
  if (effectiveServiceMode === 'onsite' && !useElectronicCustomerSignature && !customerSignature && !customerSignatureFileId) missing.push('客户手写签名')

  if (missing.length) {
    const filtered = effectiveServiceMode === 'office' ? missing.filter(m => m !== '处理结果') : missing
    if (filtered.length) {
      throw badRequest(`请先补充必填项：${filtered.join('、')}`)
    }
  }

  if (effectiveServiceMode === 'onsite') {
    await ensureServiceReportWorkEntriesTable()
  }
  await ensureServiceReportTravelColumns()
  await ensureSelfReportDraftsTable()
  // 事务内禁止 DDL(隐式提交会破坏原子性),提前在事务外准备好所有惰性结构
  await ensureServicePartsColumns()
  await ensureServiceOrderDevicesTable()
  await ensureDeviceMaintenanceTypeEnum()
  await ensureInstallationSourceIndex()
  await ensureCustomerSignatureRequestsTable()

  const created = await transaction(async (connection) => {
    await ensureSelfReportDraftsTable(connection)
    let effectiveCustomerId = customerId || null
    if (!effectiveCustomerId) {
      const nameKey = customerNameKey(customerName)
      const [existingCustomers] = await connection.execute('SELECT id FROM customers WHERE name_key = :nameKey LIMIT 1', { nameKey })
      if (existingCustomers[0]) {
        effectiveCustomerId = existingCustomers[0].id
        await connection.execute(
          `UPDATE customers
           SET address = COALESCE(NULLIF(address, ''), :customerAddress),
               contact_name = COALESCE(NULLIF(contact_name, ''), :contactName),
               contact_phone = COALESCE(NULLIF(contact_phone, ''), :contactPhone),
               latitude = COALESCE(latitude, :customerLatitude),
               longitude = COALESCE(longitude, :customerLongitude),
               map_provider = COALESCE(NULLIF(map_provider, ''), :customerMapProvider),
               map_poi_id = COALESCE(NULLIF(map_poi_id, ''), :customerMapPoiId),
               map_poi_name = COALESCE(NULLIF(map_poi_name, ''), :customerMapPoiName),
               map_address = COALESCE(NULLIF(map_address, ''), :customerMapAddress)
           WHERE id = :customerId`,
          {
            customerId: effectiveCustomerId,
            customerAddress: shouldSyncCustomerProfile ? customerAddress || null : null,
            contactName: customerProfileContactName || null,
            contactPhone: customerProfileContactPhone || null,
            customerLatitude: shouldSyncCustomerProfile ? customerLatitude || null : null,
            customerLongitude: shouldSyncCustomerProfile ? customerLongitude || null : null,
            customerMapProvider: shouldSyncCustomerProfile ? customerMapProvider || null : null,
            customerMapPoiId: shouldSyncCustomerProfile ? customerMapPoiId || null : null,
            customerMapPoiName: shouldSyncCustomerProfile ? customerMapPoiName || null : null,
            customerMapAddress: shouldSyncCustomerProfile ? customerMapAddress || null : null,
          },
        )
      } else {
        const customerCode = await nextCustomerCode(connection)
        const [customerResult] = await connection.execute(
          `INSERT INTO customers (
           name, name_key, code, address, contact_name, contact_phone, latitude, longitude,
           map_provider, map_poi_id, map_poi_name, map_address
         )
         VALUES (
           :customerName, :nameKey, :customerCode, :customerAddress, :contactName, :contactPhone, :customerLatitude, :customerLongitude,
           :customerMapProvider, :customerMapPoiId, :customerMapPoiName, :customerMapAddress
         )`,
          {
            customerName,
            nameKey,
            customerCode,
            customerAddress: shouldSyncCustomerProfile ? customerAddress || null : null,
            contactName: customerProfileContactName || null,
            contactPhone: customerProfileContactPhone || null,
            customerLatitude: shouldSyncCustomerProfile ? customerLatitude || null : null,
            customerLongitude: shouldSyncCustomerProfile ? customerLongitude || null : null,
            customerMapProvider: shouldSyncCustomerProfile ? customerMapProvider || null : null,
            customerMapPoiId: shouldSyncCustomerProfile ? customerMapPoiId || null : null,
            customerMapPoiName: shouldSyncCustomerProfile ? customerMapPoiName || null : null,
            customerMapAddress: shouldSyncCustomerProfile ? customerMapAddress || null : null,
          },
        )
        effectiveCustomerId = customerResult.insertId
      }
    } else {
      await connection.execute(
        `UPDATE customers
         SET name = COALESCE(NULLIF(:customerName, ''), name),
             name_key = COALESCE(NULLIF(:customerNameKey, ''), name_key),
             latitude = COALESCE(:customerLatitude, latitude),
             longitude = COALESCE(:customerLongitude, longitude),
             map_provider = COALESCE(NULLIF(:customerMapProvider, ''), map_provider),
             map_poi_id = COALESCE(NULLIF(:customerMapPoiId, ''), map_poi_id),
             map_poi_name = COALESCE(NULLIF(:customerMapPoiName, ''), map_poi_name),
             map_address = COALESCE(NULLIF(:customerMapAddress, ''), map_address),
             address = COALESCE(NULLIF(:customerAddress, ''), address),
             contact_name = COALESCE(NULLIF(contact_name, ''), :contactName),
             contact_phone = COALESCE(NULLIF(contact_phone, ''), :contactPhone)
         WHERE id = :customerId`,
        {
          customerId: effectiveCustomerId,
          customerName: shouldSyncCustomerProfile ? customerName || null : null,
          customerNameKey: shouldSyncCustomerProfile && customerName ? customerNameKey(customerName) : null,
          customerAddress: shouldSyncCustomerProfile ? customerAddress || null : null,
          contactName: customerProfileContactName || null,
          contactPhone: customerProfileContactPhone || null,
          customerLatitude: shouldSyncCustomerProfile ? customerLatitude || null : null,
          customerLongitude: shouldSyncCustomerProfile ? customerLongitude || null : null,
          customerMapProvider: shouldSyncCustomerProfile ? customerMapProvider || null : null,
          customerMapPoiId: shouldSyncCustomerProfile ? customerMapPoiId || null : null,
          customerMapPoiName: shouldSyncCustomerProfile ? customerMapPoiName || null : null,
          customerMapAddress: shouldSyncCustomerProfile ? customerMapAddress || null : null,
        },
      )
    }

    if (effectiveServiceMode !== 'office') {
      await recordCustomerContact(connection, effectiveCustomerId, contactName, contactPhone, req.user.id)
    }

    const shouldManageInstallDevice = effectiveServiceMode === 'onsite' && serviceType === 'install'
    const normalizedInstallDevices = shouldManageInstallDevice
      ? normalizeInstallDevicesPayload(installDevices, { deviceId, deviceName, deviceModel, devicePn, deviceSerialNo, deviceRemark })
      : []
    const installDeviceResolution = shouldManageInstallDevice
      ? await resolveInstallDevices(connection, normalizedInstallDevices, { customerId: effectiveCustomerId })
      : { installDeviceIdMap: new Map(), createdDeviceIds: [], primaryDeviceId: null }
    let effectiveDeviceId = shouldManageInstallDevice
      ? installDeviceResolution.primaryDeviceId
      : Number(deviceId || 0) || null
    let effectiveTargetDeviceIds = shouldManageInstallDevice ? [] : normalizeTargetDeviceIds(targetDeviceIds, effectiveDeviceId)
    if (!shouldManageInstallDevice && !effectiveDeviceId && effectiveTargetDeviceIds.length) {
      effectiveDeviceId = effectiveTargetDeviceIds[0]
    }
    if (effectiveDeviceId && !shouldManageInstallDevice) {
      await assertDeviceBelongsToCustomer(connection, effectiveDeviceId, effectiveCustomerId)
    }
    const partSaveOptions = {
      fallbackActionType: defaultPartActionType(effectiveServiceMode, serviceType, timesheetCategory),
      fallbackDeviceId: effectiveServiceMode === 'onsite' && ['repair', 'install'].includes(serviceType) ? effectiveDeviceId : null,
      installDeviceIdMap: installDeviceResolution.installDeviceIdMap,
    }
    assertReplacementModuleHasParts(normalizedServiceModules, parts, partSaveOptions)

    const now = new Date()
    const prefix = buildOrderNo(0, now).slice(0, 10)
    const [countRows] = await connection.execute(
      `SELECT COUNT(*) AS total
       FROM service_orders
       WHERE order_no LIKE :prefix
       FOR UPDATE`,
      // issue #8：锁定读串行化并发单号生成,避免 COUNT+1 撞唯一键 409（FOR UPDATE 为当前读,能看到最新已提交行）
      { prefix: `${prefix}%` },
    )
    // ERP 同步失败不提交（徐 2026-12-23 裁决）：事务内预检客户绑定/档案/工号，失败整体回滚、草稿保留
    await precheckCalWriteback({ customerId: effectiveCustomerId, engineerId: req.user.id, operatorId: req.user.id })
    const orderNo = buildOrderNo(Number(countRows[0].total) + 1, now)
    const salespersonSnapshot = timesheetSalesperson || (await customerSalesperson(connection, effectiveCustomerId))
    const submitStatus = useElectronicCustomerSignature ? 'awaiting_customer_signature' : 'submitted'

    const [orderResult] = await connection.execute(
      `INSERT INTO service_orders (
         order_no, customer_id, contact_name, contact_phone, service_mode, service_type, service_modules, timesheet_category, timesheet_salesperson,
         priority, status, issue_description,
         assigned_engineer_id, internal_note, created_by, submitted_at
       )
       VALUES (
         :orderNo, :customerId, :contactName, :contactPhone, :serviceMode, :serviceType, :serviceModules, :timesheetCategory, :timesheetSalesperson,
         :priority, :status, :issueDescription,
         :engineerId, :internalNote, :createdBy, :submittedAt
       )`,
      {
        orderNo,
        customerId: effectiveCustomerId,
        contactName: contactName || null,
        contactPhone: customerProfileContactPhone || null,
        serviceMode: effectiveServiceMode,
        serviceType,
        serviceModules: serviceModulesJson(normalizedServiceModules),
        timesheetCategory: effectiveServiceMode === 'onsite' ? null : timesheetCategory || '其他',
        timesheetSalesperson: salespersonSnapshot,
        priority,
        status: submitStatus,
        issueDescription,
        engineerId: req.user.id,
        internalNote: effectiveServiceMode === 'office' ? null : internalNote || null,
        createdBy: req.user.id,
        submittedAt: useElectronicCustomerSignature ? null : formatMysqlDateTime(new Date()),
      },
    )

    if (shouldManageInstallDevice && installDeviceResolution.createdDeviceIds.length) {
      await markInstallDevicesSource(connection, installDeviceResolution.createdDeviceIds, orderResult.insertId)
    }

    await replaceOrderEngineers(connection, orderResult.insertId, normalizeEngineerIds(engineerIds, req.user.id), req.user.id)
    await saveOrderTargetDevices(connection, orderResult.insertId, effectiveTargetDeviceIds, effectiveCustomerId)
    const savedWorkEntries =
      effectiveServiceMode === 'office'
        ? []
        : await saveWorkEntries(connection, orderResult.insertId, workEntries, workContent, req.user.id)
    const effectiveWorkContent = String(workContent || '').trim() || mergedWorkContent(savedWorkEntries, workContent)

    const reusableSignatureFileId = await validateReusableSignatureFile(connection, customerSignatureFileId, { customerId: effectiveCustomerId, user: req.user })
    if (customerSignatureFileId && !reusableSignatureFileId && !customerSignature) {
      throw badRequest('历史签名文件不存在，请重新签名')
    }
    const savedSignatureFileId = reusableSignatureFileId || await saveSignatureFile(connection, orderResult.insertId, customerSignature, req.user.id)

    await connection.execute(
      `INSERT INTO service_reports (
         service_order_id, departure_at, actual_start_at, actual_end_at, return_at, work_content,
         result, result_description, customer_name, customer_signature_file_id
       )
       VALUES (
         :orderId, :departureAt, :actualStartAt, :actualEndAt, :returnAt, :workContent,
         :result, :resultDescription, :customerConfirmName, :customerSignatureFileId
       )`,
      {
        orderId: orderResult.insertId,
        departureAt: departureAt || null,
        actualStartAt: actualStartAt || null,
        actualEndAt: actualEndAt || null,
        returnAt: returnAt || null,
        workContent: effectiveWorkContent,
        result: normalizedResult,
        resultDescription: resultDescription || null,
        customerConfirmName: contactName || null,
        customerSignatureFileId: savedSignatureFileId,
      },
    )

    const createdPartDeviceIds = await saveServiceParts(connection, orderResult.insertId, parts, {
      customerId: effectiveCustomerId,
      ...partSaveOptions,
    })
    await syncPartDevicesToTargetDevices(connection, orderResult.insertId, createdPartDeviceIds)

    await writeAudit(connection, req.user.id, orderResult.insertId, 'self_report_submit', apiTokenAuditDetail(req))
    const submittedDraftKey = normalizeDraftKey(req.body?.draftKey || req.body?.draftId || req.body?.selfReportDraftKey)
    if (submittedDraftKey) {
      await connection.execute(
        `DELETE FROM self_report_drafts
         WHERE engineer_id = :engineerId
           AND draft_scope = 'create'
           AND service_order_id = 0
           AND draft_key = :draftKey`,
        { engineerId: req.user.id, draftKey: submittedDraftKey },
      )
    }
    return {
      id: orderResult.insertId,
      orderNo,
      status: submitStatus,
    }
  })

  let erpSync = null
  if (created.status === 'submitted') {
    // CAL 完工回写（同 transition 口径）：自报告完工提交同步写 ERP；
    // 失败不阻断已落库提交，erpSync 随响应回传前端展示（成功带单号/失败带原因），重试走更新路径
    // 失败分流（徐 2026-12-23）：链路类故障入队待同步（提交成功工程师无感）；确定性失败提示原因留页重试
    try {
      const wb = await writebackCalComplete(created.id, req.user, { departureAt, actualStartAt, actualEndAt, returnAt })
      erpSync = { status: 'success', calNbr: wb.calNbr, reused: wb.reused }
    } catch (err) {
      if (isTransientErpError(err)) {
        await enqueueOutbox('cal_complete', created.id, { operatorId: req.user.id, extra: { departureAt, actualStartAt, actualEndAt, returnAt } }, req.user.id)
        console.warn(`[cal-writeback] self-report #${created.id} ERP 链路暂不可用，已入队待同步:`, err?.message)
        erpSync = { status: 'queued' }
      } else {
        console.error('[cal-writeback] self-report 创建完工回写失败:', err?.message)
        erpSync = { status: 'failed', error: err?.message || 'ERP 回写失败' }
      }
    }
    await queueSalesServiceOrderNotificationSafely(created.id)
    await queueInstallSupervisorNotificationSafely(created.id)
  }
  setImmediate(() => {
    const { syncOrderKeywordsForOrder } = require('../../services/tech-intel')
    syncOrderKeywordsForOrder(created.id).catch((err) => console.warn('[tech-intel] 工单增量关键词提取失败:', err?.message))
  })
  // API 令牌提交显式审计（徐 2026-12-23 拍板：谁的令牌、提交哪单；POST 路径无数字 id，审计中间件 target_id 会是 0）
  if (req.authType === 'api_token') {
    query(
      `INSERT INTO audit_logs (actor_id, target_type, target_id, action, detail_json)
       VALUES (:actorId, 'service-orders', :targetId, 'create', :detailJson)`,
      {
        actorId: req.user.id,
        targetId: created.id,
        detailJson: JSON.stringify({
          method: 'POST',
          path: req.originalUrl,
          authType: 'api_token',
          apiTokenId: req.apiToken?.id || null,
          apiTokenName: req.apiToken?.name || '',
          orderNo: created.order_no || created.orderNo || '',
          erpSync,
        }),
      },
    ).catch((auditErr) => console.error('audit log failed', auditErr.message))
  }
  res.status(201).json({ ...created, erpSync })
}

async function loadDetailItem(orderId, user, options = {}) {
  await ensureServiceOrderInspectionColumns()
  await ensureServicePartsColumns()
  await ensureFilePurposeColumn()
  let order = await getOrder(orderId)
  if (!order) {
    throw notFound('服务单不存在')
  }
  await assertCanViewOrder(order, user, options)
  order = (await attachEngineers([order]))[0]

  const reports = await query(
    `SELECT *
     FROM service_reports
     WHERE service_order_id = :id
     ORDER BY id DESC
     LIMIT 1`,
    { id: orderId },
  )
  const hydratedReport = await hydrateReportSignature(reports[0])
  const workEntriesByOrder = await loadWorkEntries([Number(orderId)])
  const report = hydratedReport ? { ...hydratedReport, workEntries: workEntriesByOrder.get(Number(orderId)) || [] } : null
  const contacts = await query(
    `SELECT cc.id, cc.customer_id, cc.name, cc.phone, cc.use_count, cc.last_used_at,
            COALESCE(ccu.use_count, 0) AS engineer_use_count,
            ccu.last_used_at AS engineer_last_used_at
     FROM customer_contacts cc
     LEFT JOIN customer_contact_usage ccu
       ON ccu.customer_contact_id = cc.id AND ccu.engineer_id = :engineerId
     WHERE cc.customer_id = :customerId
     ORDER BY engineer_last_used_at DESC, engineer_use_count DESC, cc.use_count DESC, cc.last_used_at DESC, cc.id DESC
     LIMIT 20`,
    { customerId: order.customer_id, engineerId: user.id },
  )
  const parts = await query(
    `SELECT sp.id, sp.service_order_id, sp.device_id, sp.action_type, sp.part_name, sp.part_no,
            sp.quantity, sp.unit, sp.remark, sp.created_at, sp.updated_at,
            ${deviceDisplaySql('d')} AS device_name
     FROM service_parts sp
     LEFT JOIN devices d ON d.id = sp.device_id
     WHERE service_order_id = :id
     ORDER BY sp.id ASC`,
    { id: orderId },
  )
  await ensureServiceOrderDevicesTable()
  const targetDevices = await query(
    `SELECT d.id, d.customer_id, ${deviceDisplaySql('d')} AS name, d.model, d.pn, d.serial_no, d.remark,
            d.location, d.created_at, d.updated_at
     FROM service_order_devices sod
     JOIN devices d ON d.id = sod.device_id
     WHERE sod.service_order_id = :id
     ORDER BY sod.created_at ASC, sod.device_id ASC`,
    { id: orderId },
  )
  const installedDevices = await query(
    `SELECT id, name, model, pn, serial_no, remark, created_at, updated_at
     FROM devices
     WHERE installation_source_service_order_id = :id
     ORDER BY id ASC`,
    { id: orderId },
  )
  const installedDeviceDeletePreview = await loadInstallationDeviceDeletePreview([orderId])
  const files = await query(
    `SELECT id, owner_type, owner_id, purpose, original_name, mime_type, size, uploaded_by, created_at
     FROM files
     WHERE owner_type IN ('service_order', 'service_report') AND owner_id = :id
     ORDER BY id ASC`,
    { id: orderId },
  )
  const customerSignatureRequest = await latestCustomerSignatureRequest(orderId)
  await ensureSelfReportDraftsTable()
  await ensureCustomerSignatureRequestsTable()
  const deletePreviewRows = await query(
    `SELECT
       (SELECT COUNT(*)
        FROM self_report_drafts
        WHERE draft_scope = 'edit'
          AND service_order_id = :id) AS edit_draft_count,
       (SELECT COUNT(*)
        FROM service_order_customer_signature_requests
        WHERE service_order_id = :id) AS customer_signature_request_count`,
    { id: orderId },
  )
  const deletePreview = deletePreviewRows[0] || {}

  return {
    ...orderPayload(order, user),
    report: reportPayload(report),
    customerSignatureRequest,
    contacts: contacts.map((contact) => ({
      id: contact.id,
      customerId: contact.customer_id,
      name: contact.name,
      phone: contact.phone,
      useCount: contact.use_count,
      lastUsedAt: contact.last_used_at,
      engineerUseCount: Number(contact.engineer_use_count || 0),
      engineerLastUsedAt: contact.engineer_last_used_at,
    })),
    parts: parts.map((part) => ({
      id: part.id,
      serviceOrderId: part.service_order_id,
      deviceId: part.device_id,
      deviceName: part.device_name,
      actionType: part.action_type || 'general',
      partName: part.part_name,
      partNo: part.part_no,
      quantity: part.quantity,
      unit: part.unit,
      remark: part.remark,
      createdAt: part.created_at,
      updatedAt: part.updated_at,
    })),
    targetDevices: targetDevices.map((device) => ({
      id: device.id,
      customerId: device.customer_id,
      name: device.name,
      model: device.model,
      pn: device.pn,
      serialNo: device.serial_no,
      remark: device.remark,
      location: device.location,
      createdAt: device.created_at,
      updatedAt: device.updated_at,
    })),
    installedDevices: installedDevices.map((device) => ({
      ...installedDeviceDeletePreview.get(Number(device.id)),
      id: device.id,
      name: device.name,
      model: device.model,
      pn: device.pn,
      serialNo: device.serial_no,
      remark: device.remark,
      createdAt: device.created_at,
      updatedAt: device.updated_at,
    })),
    files: files.map((file) => ({
      id: file.id,
      ownerType: file.owner_type,
      ownerId: file.owner_id,
      purpose: file.purpose || 'general',
      originalName: file.original_name,
      mimeType: file.mime_type,
      size: file.size,
      uploadedBy: file.uploaded_by,
      createdAt: file.created_at,
    })),
    deletePreview: {
      editDraftCount: Number(deletePreview.edit_draft_count || 0),
      customerSignatureRequestCount: Number(deletePreview.customer_signature_request_count || 0),
    },
  }
}

async function detail(req, res) {
  const item = await loadDetailItem(req.params.id, req.user, { mine: isMineRequest(req) })
  res.json({ item })
}

async function createCustomerSignatureRequest(req, res) {
  await ensureCustomerSignatureRequestsTable()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  await assertCanViewOrder(order, req.user, { mine: isMineRequest(req) })
  if (['approved', 'archived', 'cancelled'].includes(order.status)) {
    throw badRequest('当前状态不允许发送客户签署请求')
  }
  if ((order.service_mode || 'onsite') !== 'onsite') {
    throw badRequest('仅现场服务记录需要客户电子签字确认')
  }

  const recipientEmail = normalizeEmail(req.body?.recipientEmail)
  const sendEmail = req.body?.sendEmail === true || req.body?.sendEmail === 'true'
  if (sendEmail && !recipientEmail) {
    throw badRequest('请填写客户邮箱')
  }
  const token = createSignatureRequestToken()
  const tokenHash = signatureRequestTokenHash(token)
  const expiresAt = new Date(Date.now() + CUSTOMER_SIGNATURE_REQUEST_TTL_DAYS * 24 * 60 * 60 * 1000)
  const signUrl = buildSignatureRequestUrl(req, token)
  if (!signUrl) {
    throw badRequest('无法生成公开签署链接')
  }

  const created = await transaction(async (connection) => {
    await ensureCustomerSignatureRequestsTable(connection)
    const [reportRows] = await connection.execute(
      `SELECT id, customer_signature_file_id
       FROM service_reports
       WHERE service_order_id = :orderId
       LIMIT 1`,
      { orderId: order.id },
    )
    const report = reportRows[0]
    if (!report) {
      throw badRequest('请先提交服务记录后再发送客户签署请求')
    }
    if (report.customer_signature_file_id) {
      throw badRequest('该服务记录已有客户签名')
    }
    await connection.execute(
      `UPDATE service_order_customer_signature_requests
       SET status = 'revoked'
       WHERE service_order_id = :orderId
         AND status IN ('created', 'sent')`,
      { orderId: order.id },
    )
    const [insertResult] = await connection.execute(
      `INSERT INTO service_order_customer_signature_requests (
         service_order_id, token_hash, recipient_email, status, expires_at, created_by
       )
       VALUES (:orderId, :tokenHash, :recipientEmail, 'created', :expiresAt, :createdBy)`,
      {
        orderId: order.id,
        tokenHash,
        recipientEmail: recipientEmail || null,
        expiresAt: formatMysqlDateTime(expiresAt),
        createdBy: req.user.id,
      },
    )
    await connection.execute(
      `UPDATE service_orders
       SET status = CASE
             WHEN status IN ('draft', 'assigned', 'in_progress', 'rejected', 'submitted') THEN 'awaiting_customer_signature'
             ELSE status
           END
       WHERE id = :orderId`,
      { orderId: order.id },
    )
    await writeAudit(connection, req.user.id, order.id, 'customer_signature_request_create', {
      requestId: insertResult.insertId,
      recipientEmail: recipientEmail || null,
      sendEmail,
      expiresAt: formatMysqlDateTime(expiresAt),
    })
    return { id: insertResult.insertId }
  })

  let mailResult = null
  if (sendEmail) {
    try {
      const detailItem = await loadDetailItem(order.id, req.user, { mine: isMineRequest(req) })
      mailResult = await sendCustomerSignatureRequestMail(detailItem, recipientEmail, signUrl, expiresAt)
      if (mailResult?.sent) {
        await query(
          `UPDATE service_order_customer_signature_requests
           SET status = 'sent', sent_at = CURRENT_TIMESTAMP, last_error = NULL
           WHERE id = :id`,
          { id: created.id },
        )
      } else if (mailResult?.skipped) {
        await query(
          `UPDATE service_order_customer_signature_requests
           SET last_error = :lastError
           WHERE id = :id`,
          { id: created.id, lastError: String(mailResult.reason || 'mail_skipped').slice(0, 255) },
        )
      }
    } catch (error) {
      mailResult = { skipped: true, reason: error?.message || 'mail_send_failed' }
      await query(
        `UPDATE service_order_customer_signature_requests
         SET last_error = :lastError
         WHERE id = :id`,
        { id: created.id, lastError: String(error?.message || 'mail_send_failed').slice(0, 255) },
      )
    }
  }

  res.status(201).json({
    item: {
      id: created.id,
      serviceOrderId: order.id,
      signUrl,
      recipientEmail: recipientEmail || '',
      status: mailResult?.sent ? 'sent' : 'created',
      expiresAt: formatMysqlDateTime(expiresAt),
      mail: mailResult,
    },
  })
}

async function customerSignatureRequestByToken(token, { connection = null, forUpdate = false } = {}) {
  const rawToken = String(token || '').trim()
  if (!/^[A-Za-z0-9_-]{32,160}$/.test(rawToken)) {
    throw notFound('签署链接不存在或已失效')
  }
  await ensureCustomerSignatureRequestsTable(connection)
  const execute = connection ? connection.execute.bind(connection) : async (sql, params = {}) => [await query(sql, params)]
  const [rows] = await execute(
    `SELECT
       csr.id, csr.service_order_id, csr.recipient_email, csr.status, csr.expires_at, csr.sent_at,
       csr.signed_at, csr.created_by, csr.created_at, csr.updated_at,
       so.order_no, so.service_mode, so.service_type, so.timesheet_category, so.issue_description,
       so.contact_name, so.contact_phone, so.status AS order_status,
       c.name AS customer_name, c.address AS customer_address,
       ${deviceDisplaySql('d')} AS device_name,
       sr.departure_at, sr.actual_start_at, sr.actual_end_at, sr.return_at, sr.work_content,
       sr.result, sr.result_description, sr.customer_name AS customer_confirm_name,
       sr.customer_signature_file_id
     FROM service_order_customer_signature_requests csr
     JOIN service_orders so ON so.id = csr.service_order_id
     JOIN customers c ON c.id = so.customer_id
     LEFT JOIN devices d ON d.id = so.device_id
     LEFT JOIN service_reports sr ON sr.service_order_id = so.id
     WHERE csr.token_hash = :tokenHash
     LIMIT 1${forUpdate ? ' FOR UPDATE' : ''}`,
    { tokenHash: signatureRequestTokenHash(rawToken) },
  )
  const row = rows[0]
  if (!row) {
    throw notFound('签署链接不存在或已失效')
  }
  await markExpiredSignatureRequest(row, connection)
  return row
}

function publicSignatureRequestPayload(row, engineers = []) {
  const signed = Boolean(row.signed_at || row.customer_signature_file_id || row.status === 'signed')
  return {
    id: row.id,
    serviceOrderId: row.service_order_id,
    orderNo: row.order_no,
    customerName: row.customer_name,
    customerAddress: row.customer_address,
    contactName: row.contact_name || row.customer_confirm_name || '',
    contactPhone: normalizePhoneNumber(row.contact_phone) || row.contact_phone || '',
    deviceName: row.device_name,
    serviceMode: row.service_mode || 'onsite',
    serviceType: row.service_type,
    timesheetCategory: row.timesheet_category,
    issueDescription: row.issue_description,
    report: {
      departureAt: row.departure_at,
      actualStartAt: row.actual_start_at,
      actualEndAt: row.actual_end_at,
      returnAt: row.return_at,
      workContent: row.work_content,
      result: row.result,
      resultDescription: row.result_description,
      customerConfirmName: row.customer_confirm_name,
    },
    engineers: engineers.map((engineer) => ({
      realName: engineer.realName || engineer.username || '',
    })).filter((engineer) => engineer.realName),
    status: row.status,
    signed,
    signedAt: row.signed_at,
    expiresAt: row.expires_at,
  }
}

async function publicCustomerSignatureRequest(req, res) {
  const row = await customerSignatureRequestByToken(req.params.token)
  if (row.status === 'revoked') {
    throw badRequest('签署链接已作废，请联系工程师重新发送')
  }
  if (row.status === 'expired' || (!['signed'].includes(row.status) && signatureLinkExpired(row.expires_at))) {
    throw badRequest('签署链接已过期，请联系工程师重新发送')
  }
  const orderWithEngineers = (await attachEngineers([{ id: row.service_order_id }]))[0]
  res.json({ item: publicSignatureRequestPayload(row, orderWithEngineers.engineers || []) })
}

async function submitCustomerSignatureRequest(req, res) {
  const customerSignature = String(req.body?.customerSignature || '').trim()
  const signerName = String(req.body?.signerName || '').trim()
  if (!customerSignature) {
    throw badRequest('请先完成客户签名')
  }
  await ensureCustomerSignatureRequestsTable()

  const signed = await transaction(async (connection) => {
    const row = await customerSignatureRequestByToken(req.params.token, { connection, forUpdate: true })
    if (row.status === 'revoked') throw badRequest('签署链接已作废，请联系工程师重新发送')
    if (row.status === 'expired' || (!['signed'].includes(row.status) && signatureLinkExpired(row.expires_at))) {
      // issue #78：时间兜底 + 惰性回收——超期链接置 expired,后续不再依赖工程师重发来失效
      await connection.execute(
        `UPDATE service_order_customer_signature_requests
         SET status = 'expired'
         WHERE id = :id AND status IN ('created', 'sent')`,
        { id: row.id },
      )
      throw badRequest('签署链接已过期，请联系工程师重新发送')
    }
    if (row.status === 'signed' || row.customer_signature_file_id) {
      throw badRequest('该服务记录已完成客户签署')
    }

    const savedSignatureFileId = await saveSignatureFile(connection, row.service_order_id, customerSignature, row.created_by)
    if (!savedSignatureFileId) {
      throw badRequest('客户签名格式不正确，请重新签名')
    }

    await connection.execute(
      `UPDATE service_reports
       SET customer_name = COALESCE(NULLIF(:signerName, ''), customer_name, :contactName),
           customer_signature_file_id = :signatureFileId
       WHERE service_order_id = :orderId`,
      {
        orderId: row.service_order_id,
        signerName,
        contactName: row.contact_name || row.customer_confirm_name || null,
        signatureFileId: savedSignatureFileId,
      },
    )
    await connection.execute(
      `UPDATE service_orders
       SET status = CASE
             WHEN status = 'awaiting_customer_signature' THEN 'submitted'
             ELSE status
           END,
           submitted_at = COALESCE(submitted_at, CURRENT_TIMESTAMP)
       WHERE id = :orderId`,
      { orderId: row.service_order_id },
    )
    await connection.execute(
      `UPDATE service_order_customer_signature_requests
       SET status = 'signed',
           signed_at = CURRENT_TIMESTAMP,
           signed_ip = :signedIp,
           signed_user_agent = :signedUserAgent,
           last_error = NULL
       WHERE id = :id`,
      {
        id: row.id,
        signedIp: String(req.ip || '').slice(0, 64),
        signedUserAgent: String(req.get('user-agent') || '').slice(0, 255),
      },
    )
    await writeAudit(connection, row.created_by, row.service_order_id, 'customer_signature_signed', {
      requestId: row.id,
      signerName: signerName || row.contact_name || row.customer_confirm_name || '',
      source: 'public_link',
    })
    return { orderId: row.service_order_id }
  })

  await queueSalesServiceOrderNotificationSafely(signed.orderId)
  await queueInstallSupervisorNotificationSafely(signed.orderId)
  res.json({ ok: true, serviceOrderId: signed.orderId })
}

async function exportPdf(req, res) {
  const item = await loadDetailItem(req.params.id, req.user, { mine: isMineRequest(req) })
  if (!item.report) {
    throw badRequest('请先填写并提交服务记录')
  }

  const filename = serviceRecordPdfFilename(item)
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(filename)}`)
  buildServiceRecordPdf(item).pipe(res)
}

async function exportPdfBatch(req, res) {
  await ensureServiceOrderInspectionColumns()
  await ensureFilePurposeColumn()
  const { params, fromAndWhere, sortColumn, sortDirection } = buildListQueryParts(req)

  // 勾选导出：传了 ids 就只导这些(仍受角色可见范围约束)；不传则按筛选导全部。
  const selectedIds = String(req.query.ids || '')
    .split(',')
    .map((value) => Number(value))
    .filter((value) => Number.isInteger(value) && value > 0)
    .slice(0, 500)
  const queryParams = { ...params }
  let where = fromAndWhere
  if (selectedIds.length) {
    const placeholders = selectedIds.map((id, index) => {
      queryParams[`expId${index}`] = id
      return `:expId${index}`
    })
    where += ` AND so.id IN (${placeholders.join(',')})`
  }

  const rows = await query(
    `SELECT so.id ${where}
     ORDER BY ${sortColumn} ${sortDirection}, so.id DESC
     LIMIT 500`,
    queryParams,
  )

  const eligible = []
  for (const row of rows) {
    const item = await loadDetailItem(row.id, req.user, { mine: isMineRequest(req) })
    if (!item.report) continue
    eligible.push(item)
  }

  if (!eligible.length) {
    throw badRequest(selectedIds.length
      ? '所选工单中没有可导出的服务记录（需已提交）'
      : '当前筛选条件下没有可导出的服务记录（需已提交）')
  }

  const pdfFilename = `service-records-${shanghaiDateKey(0)}.pdf`
  res.setHeader('Content-Type', 'application/pdf')
  res.setHeader('Content-Disposition', `attachment; filename="${pdfFilename}"; filename*=UTF-8''${encodeURIComponent(pdfFilename)}`)
  buildServiceRecordsPdf(eligible).pipe(res)
}

async function latestCustomerSignature(req, res) {
  const customerId = Number(req.query.customerId || 0)
  const nameKey = customerNameKey(req.query.customerName || '')
  const contactName = String(req.query.contactName || '').trim()
  const customerFilters = []
  const contactFilters = []
  const params = {}

  if (customerId) {
    customerFilters.push('so.customer_id = :customerId')
    params.customerId = customerId
  }
  if (nameKey) {
    customerFilters.push('c.name_key = :customerNameKey')
    params.customerNameKey = nameKey
  }
  if (contactName) {
    contactFilters.push('TRIM(sr.customer_name) = :contactName')
    params.contactName = contactName
  }
  const filters = [...customerFilters, ...contactFilters]
  if (!filters.length) {
    throw badRequest('请先选择或填写客户名称或联系人')
  }
  // 同签收人优先（2026-09-10 佬裁决）：签名是个人笔迹，优先复用当前联系人本人的最近一次签名，
  // 没有同人签名时才退回该客户任意最新签名；避免被其他人更新的签名顶掉。
  // 且优先取「原始签名」（文件是为该单生成的，files.owner_id = 工单 id）：
  // 历史上存在跨人复用（A 的笔迹被套在 B 的报告上），复用产生的记录不计入「本人签名」
  const signerMatchRank = contactName
    ? `CASE WHEN TRIM(sr.customer_name) = :contactName AND sig_file.owner_id = sr.service_order_id THEN 0
            WHEN TRIM(sr.customer_name) = :contactName THEN 1 ELSE 2 END,`
    : ''
  const customerMatchRank = customerFilters.length && contactFilters.length
    ? `CASE WHEN (${customerFilters.join(' OR ')}) THEN 0 ELSE 1 END,`
    : ''

  // 工程师角色只能取回自己参与过的工单上的签名,
  // 防止按客户名/联系人枚举拉取全库客户手写签名图
  let engineerScopeSql = ''
  if (engineerScopedRoles.has(req.user.role)) {
    engineerScopeSql = `
       AND (
         so.assigned_engineer_id = :scopeEngineerId
         OR EXISTS (
           SELECT 1
           FROM service_order_engineers soe
           WHERE soe.service_order_id = so.id AND soe.engineer_id = :scopeEngineerId
         )
       )`
    params.scopeEngineerId = req.user.id
  }

  const rows = await query(
    `SELECT sr.customer_signature_file_id
     FROM service_reports sr
     JOIN service_orders so ON so.id = sr.service_order_id
     JOIN customers c ON c.id = so.customer_id
     LEFT JOIN files sig_file ON sig_file.id = sr.customer_signature_file_id
     WHERE sr.customer_signature_file_id IS NOT NULL
       AND (${filters.join(' OR ')})${engineerScopeSql}
     ORDER BY ${signerMatchRank} ${customerMatchRank} COALESCE(sig_file.created_at, sr.updated_at, sr.created_at) DESC, sr.id DESC
     LIMIT 1`,
    params,
  )
  const signature = rows[0]?.customer_signature_file_id
    ? await signatureDataUrl(rows[0].customer_signature_file_id)
    : ''

  res.json({
    customerSignature: signature,
    customerSignatureFileId: rows[0]?.customer_signature_file_id || null,
  })
}

async function getSelfReportDraft(req, res) {
  await ensureSelfReportDraftsTable()
  const orderId = normalizeDraftOrderId(req.query.serviceOrderId)
  const draftScope = normalizeDraftScope(orderId)
  const draftKey = normalizeDraftKey(req.query.draftKey || req.query.draftId)
  if (!orderId && (String(req.query.all || '') === '1' || String(req.query.list || '') === '1')) {
    const rows = await query(
      `SELECT id, engineer_id, draft_scope, service_order_id, draft_key, payload_json, client_updated_at, created_at, updated_at
       FROM self_report_drafts
       WHERE engineer_id = :engineerId
         AND draft_scope = 'create'
         AND service_order_id = 0
       ORDER BY updated_at DESC, id DESC
       LIMIT 50`,
      { engineerId: req.user.id },
    )
    const items = rows.map(formatSelfReportDraft)
    res.json({ items, item: items[0] || null })
    return
  }
  const draftKeySql = !orderId && draftKey ? 'AND draft_key = :draftKey' : ''
  const rows = await query(
    `SELECT id, engineer_id, draft_scope, service_order_id, draft_key, payload_json, client_updated_at, created_at, updated_at
     FROM self_report_drafts
     WHERE engineer_id = :engineerId
       AND draft_scope = :draftScope
       AND service_order_id = :serviceOrderId
       ${draftKeySql}
     ORDER BY updated_at DESC, id DESC
     LIMIT 1`,
    {
      engineerId: req.user.id,
      draftScope,
      serviceOrderId: orderId,
      draftKey,
    },
  )
  const item = rows[0]
  if (!item) {
    res.json({ item: null })
    return
  }
  res.json({ item: formatSelfReportDraft(item) })
}

async function saveSelfReportDraft(req, res) {
  const payload = req.body?.payload
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw badRequest('草稿内容不能为空')
  }
  const orderId = normalizeDraftOrderId(req.body?.serviceOrderId)
  const draftScope = normalizeDraftScope(orderId)
  const draftKey = orderId ? '' : normalizeDraftKey(req.body?.draftKey || req.body?.draftId) || createDraftKey()
  const clientUpdatedAt = String(req.body?.clientUpdatedAt || '').trim() || null
  await ensureSelfReportDraftsTable()

  let savedItem = null
  await transaction(async (connection) => {
    await ensureSelfReportDraftsTable(connection)
    if (orderId) {
      const order = await getOrder(orderId)
      if (!order) throw notFound('服务单不存在')
      await assertEngineerOwns(order, req.user)
      assertEditable(order)
    }

    await connection.execute(
      `INSERT INTO self_report_drafts (engineer_id, draft_scope, service_order_id, draft_key, payload_json, client_updated_at)
       VALUES (:engineerId, :draftScope, :serviceOrderId, :draftKey, :payloadJson, :clientUpdatedAt)
       ON DUPLICATE KEY UPDATE
         payload_json = VALUES(payload_json),
         client_updated_at = VALUES(client_updated_at),
         updated_at = CURRENT_TIMESTAMP`,
      {
        engineerId: req.user.id,
        draftScope,
        serviceOrderId: orderId,
        draftKey,
        payloadJson: JSON.stringify(payload),
        clientUpdatedAt,
      },
    )
    const [rows] = await connection.execute(
      `SELECT id, engineer_id, draft_scope, service_order_id, draft_key, payload_json, client_updated_at, created_at, updated_at
       FROM self_report_drafts
       WHERE engineer_id = :engineerId
         AND draft_scope = :draftScope
         AND service_order_id = :serviceOrderId
         AND draft_key = :draftKey
       LIMIT 1`,
      {
        engineerId: req.user.id,
        draftScope,
        serviceOrderId: orderId,
        draftKey,
      },
    )
    savedItem = rows[0] || null
  })

  res.json({ item: formatSelfReportDraft(savedItem) })
}

async function deleteSelfReportDraft(req, res) {
  await ensureSelfReportDraftsTable()
  const orderId = normalizeDraftOrderId(req.query.serviceOrderId || req.body?.serviceOrderId)
  const draftScope = normalizeDraftScope(orderId)
  const draftKey = orderId ? '' : normalizeDraftKey(req.query.draftKey || req.query.draftId || req.body?.draftKey || req.body?.draftId)
  if (!orderId && !draftKey) {
    res.status(204).end()
    return
  }
  await query(
    `DELETE FROM self_report_drafts
     WHERE engineer_id = :engineerId
       AND draft_scope = :draftScope
       AND service_order_id = :serviceOrderId
       AND draft_key = :draftKey`,
    {
      engineerId: req.user.id,
      draftScope,
      serviceOrderId: orderId,
      draftKey,
    },
  )
  res.status(204).end()
}

async function updateSelfReport(req, res) {
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  await assertEngineerOwns(order, req.user)
  assertEditable(order)

  const {
    customerId,
    customerName,
    customerAddress,
    customerLatitude,
    customerLongitude,
    customerMapProvider,
    customerMapPoiId,
    customerMapPoiName,
    customerMapAddress,
    contactName,
    contactPhone,
    deviceId,
    deviceName,
    deviceModel,
    devicePn,
    deviceSerialNo,
    deviceRemark,
    targetDeviceIds = [],
    serviceMode = order.service_mode || 'onsite',
    serviceType = order.service_type,
    serviceModules,
    timesheetCategory,
    timesheetSalesperson,
    priority = order.priority,
    issueDescription,
    internalNote,
    departureAt,
    actualStartAt,
    actualEndAt,
    returnAt,
    workContent,
    workEntries = [],
    result,
    resultDescription,
    customerConfirmName,
    customerSignature,
    customerSignatureFileId,
    customerSignatureMode,
    engineerIds = [],
    installDevices = [],
    parts = [],
  } = req.body || {}

  const effectiveServiceMode = ['remote', 'office'].includes(serviceMode) ? serviceMode : 'onsite'
  const normalizedServiceModules = normalizeSubmittedServiceModules(serviceModules, {
    serviceMode: effectiveServiceMode,
    serviceType,
    timesheetCategory,
    parts,
  })
  const shouldSyncCustomerProfile = effectiveServiceMode !== 'office'
  const customerProfileContactPhone = shouldSyncCustomerProfile ? normalizeCustomerContactPhone(contactPhone) : null
  const normalizedResult = normalizeReportResult(result)
  const hasDeviceIdField = Object.prototype.hasOwnProperty.call(req.body || {}, 'deviceId')
  const hasTargetDeviceIdsField = Object.prototype.hasOwnProperty.call(req.body || {}, 'targetDeviceIds')
  const existingSignature = await query(
    `SELECT customer_signature_file_id
     FROM service_reports
     WHERE service_order_id = :id
     ORDER BY id DESC
     LIMIT 1`,
    { id: req.params.id },
  )
  const hasExistingSignature = Boolean(existingSignature[0]?.customer_signature_file_id)
  const useElectronicCustomerSignature = effectiveServiceMode === 'onsite'
    && !hasExistingSignature
    && !customerSignature
    && !customerSignatureFileId
    && (String(customerSignatureMode || '').trim() === 'electronic' || order.status === 'awaiting_customer_signature')
  const missing = []
  if (!customerName) missing.push('客户名称')
  if (effectiveServiceMode === 'onsite' && !customerAddress) missing.push('客户地址')
  if (effectiveServiceMode !== 'office' && !contactName && !customerConfirmName) missing.push('客户联系人')
  if (effectiveServiceMode !== 'office' && !contactPhone) missing.push('联系人电话')
  if (effectiveServiceMode === 'onsite' && !serviceType) missing.push('服务类型')
  if (effectiveServiceMode !== 'onsite' && !timesheetCategory) missing.push('工时类别')
  if (!issueDescription) missing.push(effectiveServiceMode === 'onsite' ? '问题描述' : effectiveServiceMode === 'office' ? '内勤工作事项' : '服务需求')
  if (!hasSubmittedWorkContent(workContent, workEntries)) missing.push(effectiveServiceMode === 'onsite' ? '现场处理记录' : effectiveServiceMode === 'office' ? '工作内容' : '处理记录')
  if (effectiveServiceMode !== 'office' && !normalizedResult) missing.push('处理结果')
  if (!actualStartAt) missing.push(effectiveServiceMode === 'onsite' ? '到达时间' : '开始时间')
  if (!actualEndAt) missing.push('完成时间')
  if (effectiveServiceMode === 'onsite' && !useElectronicCustomerSignature && !customerSignature && !customerSignatureFileId && !hasExistingSignature) missing.push('客户手写签名')

  if (missing.length) {
    const filtered = effectiveServiceMode === 'office' ? missing.filter(m => m !== '处理结果') : missing
    if (filtered.length) {
      throw badRequest(`请先补充必填项：${filtered.join('、')}`)
    }
  }

  if (effectiveServiceMode === 'onsite') {
    await ensureServiceReportWorkEntriesTable()
  }
  await ensureServiceReportTravelColumns()
  await ensureSelfReportDraftsTable()
  // 事务内禁止 DDL(隐式提交会破坏原子性),提前在事务外准备好所有惰性结构
  await ensureServicePartsColumns()
  await ensureServiceOrderDevicesTable()
  await ensureDeviceMaintenanceTypeEnum()
  await ensureInstallationSourceIndex()

  await transaction(async (connection) => {
    await ensureSelfReportDraftsTable(connection)
    let effectiveCustomerId = order.customer_id
    let customerChanged = false
    const requestedCustomerId = Number(customerId || 0) || null
    if (effectiveServiceMode === 'office') {
      if (requestedCustomerId) {
        const [matchedCustomers] = await connection.execute(
          'SELECT id FROM customers WHERE id = :customerId LIMIT 1',
          { customerId: requestedCustomerId },
        )
        if (!matchedCustomers[0]) {
          throw badRequest('客户不存在或已删除')
        }
        effectiveCustomerId = matchedCustomers[0].id
      } else {
        const nameKey = customerNameKey(customerName)
        const [matchedCustomers] = await connection.execute(
          'SELECT id FROM customers WHERE name_key = :nameKey LIMIT 1',
          { nameKey },
        )
        if (matchedCustomers[0]) {
          effectiveCustomerId = matchedCustomers[0].id
        } else {
          const customerCode = await nextCustomerCode(connection)
          const [customerResult] = await connection.execute(
            `INSERT INTO customers (name, name_key, code)
             VALUES (:customerName, :nameKey, :customerCode)`,
            {
              customerName,
              nameKey,
              customerCode,
            },
          )
          effectiveCustomerId = customerResult.insertId
        }
      }
      customerChanged = Number(effectiveCustomerId) !== Number(order.customer_id)
    } else if (shouldSyncCustomerProfile) {
      const nameKey = customerNameKey(customerName)
      if (requestedCustomerId) {
        const [matchedCustomers] = await connection.execute(
          'SELECT id FROM customers WHERE id = :customerId LIMIT 1',
          { customerId: requestedCustomerId },
        )
        if (!matchedCustomers[0]) {
          throw badRequest('客户不存在或已删除')
        }
        effectiveCustomerId = matchedCustomers[0].id
      } else {
        const [matchedCustomers] = await connection.execute(
          'SELECT id FROM customers WHERE name_key = :nameKey LIMIT 1',
          { nameKey },
        )
        if (matchedCustomers[0]) {
          effectiveCustomerId = matchedCustomers[0].id
        } else {
          const customerCode = await nextCustomerCode(connection)
          const [customerResult] = await connection.execute(
            `INSERT INTO customers (
             name, name_key, code, address, contact_name, contact_phone, latitude, longitude,
             map_provider, map_poi_id, map_poi_name, map_address
           )
           VALUES (
             :customerName, :nameKey, :customerCode, :customerAddress, :contactName, :contactPhone, :customerLatitude, :customerLongitude,
             :customerMapProvider, :customerMapPoiId, :customerMapPoiName, :customerMapAddress
           )`,
            {
              customerName,
              nameKey,
              customerCode,
              customerAddress: customerAddress || null,
              contactName: contactName || customerConfirmName || null,
              contactPhone: customerProfileContactPhone || null,
              customerLatitude: customerLatitude || null,
              customerLongitude: customerLongitude || null,
              customerMapProvider: customerMapProvider || null,
              customerMapPoiId: customerMapPoiId || null,
              customerMapPoiName: customerMapPoiName || null,
              customerMapAddress: customerMapAddress || null,
            },
          )
          effectiveCustomerId = customerResult.insertId
        }
      }
      const isSwitchingCustomer = Number(effectiveCustomerId) !== Number(order.customer_id)
      customerChanged = isSwitchingCustomer
      if (isSwitchingCustomer) {
        await connection.execute(
          `UPDATE customers
           SET address = COALESCE(NULLIF(:customerAddress, ''), address),
               contact_name = COALESCE(NULLIF(contact_name, ''), :contactName),
               contact_phone = COALESCE(NULLIF(contact_phone, ''), :contactPhone),
               latitude = COALESCE(:customerLatitude, latitude),
               longitude = COALESCE(:customerLongitude, longitude),
               map_provider = COALESCE(:customerMapProvider, map_provider),
               map_poi_id = COALESCE(:customerMapPoiId, map_poi_id),
               map_poi_name = COALESCE(:customerMapPoiName, map_poi_name),
               map_address = COALESCE(:customerMapAddress, map_address)
           WHERE id = :customerId`,
          {
            customerId: effectiveCustomerId,
            customerAddress: customerAddress || null,
            contactName: contactName || customerConfirmName || null,
            contactPhone: customerProfileContactPhone || null,
            customerLatitude: customerLatitude || null,
            customerLongitude: customerLongitude || null,
            customerMapProvider: customerMapProvider || null,
            customerMapPoiId: customerMapPoiId || null,
            customerMapPoiName: customerMapPoiName || null,
            customerMapAddress: customerMapAddress || null,
          },
        )
      } else {
        await connection.execute(
          `UPDATE customers
           SET name = :customerName,
               name_key = :customerNameKey,
               address = :customerAddress,
               contact_name = COALESCE(NULLIF(contact_name, ''), :contactName),
               contact_phone = COALESCE(NULLIF(contact_phone, ''), :contactPhone),
               latitude = COALESCE(:customerLatitude, latitude),
               longitude = COALESCE(:customerLongitude, longitude),
               map_provider = COALESCE(:customerMapProvider, map_provider),
               map_poi_id = COALESCE(:customerMapPoiId, map_poi_id),
               map_poi_name = COALESCE(:customerMapPoiName, map_poi_name),
               map_address = COALESCE(:customerMapAddress, map_address)
           WHERE id = :customerId`,
          {
            customerId: effectiveCustomerId,
            customerName,
            customerNameKey: nameKey,
            customerAddress: customerAddress || null,
            contactName: contactName || customerConfirmName || null,
            contactPhone: customerProfileContactPhone || null,
            customerLatitude: customerLatitude || null,
            customerLongitude: customerLongitude || null,
            customerMapProvider: customerMapProvider || null,
            customerMapPoiId: customerMapPoiId || null,
            customerMapPoiName: customerMapPoiName || null,
            customerMapAddress: customerMapAddress || null,
          },
        )
      }
    }
    // ERP 同步失败不提交（徐 2026-12-23 裁决）：事务内预检客户绑定/档案/工号，失败整体回滚、草稿保留
    await precheckCalWriteback({
      customerId: effectiveCustomerId,
      engineerId: order.target_engineer_id || order.assigned_engineer_id || req.user.id,
      operatorId: req.user.id,
    })
    const effectiveTimesheetSalesperson = timesheetSalesperson || (customerChanged
      ? await customerSalesperson(connection, effectiveCustomerId)
      : null)

    const shouldManageInstallDevice = effectiveServiceMode === 'onsite' && serviceType === 'install'
    const normalizedInstallDevices = shouldManageInstallDevice
      ? normalizeInstallDevicesPayload(installDevices, {
          deviceId: hasDeviceIdField ? deviceId : order.device_id,
          deviceName,
          deviceModel,
          devicePn,
          deviceSerialNo,
          deviceRemark,
        })
      : []
    const installDeviceResolution = shouldManageInstallDevice
      ? await resolveInstallDevices(connection, normalizedInstallDevices, {
          customerId: effectiveCustomerId,
          serviceOrderId: req.params.id,
          updateLegacyExisting: true,
        })
      : { installDeviceIdMap: new Map(), primaryDeviceId: null, resolvedDevices: [] }
    // 编辑时移出列表的设备在部件重存后统一清理(见 saveServiceParts 之后),这里先记录保留集合
    const keptInstallDeviceIdSet = new Set(
      (installDeviceResolution.resolvedDevices || [])
        .map((device) => Number(device.resolvedDeviceId))
        .filter(Boolean),
    )
    let effectiveDeviceId = shouldManageInstallDevice
      ? installDeviceResolution.primaryDeviceId
      : (hasDeviceIdField ? Number(deviceId || 0) || null : order.device_id || null)
    let effectiveTargetDeviceIds = []
    if (!shouldManageInstallDevice) {
      effectiveTargetDeviceIds = hasTargetDeviceIdsField || hasDeviceIdField
        ? normalizeTargetDeviceIds(targetDeviceIds, effectiveDeviceId)
        : await loadOrderTargetDeviceIds(connection, req.params.id)
      if (!effectiveDeviceId && effectiveTargetDeviceIds.length) {
        effectiveDeviceId = effectiveTargetDeviceIds[0]
      }
    }
    if (effectiveDeviceId && !shouldManageInstallDevice) {
      await assertDeviceBelongsToCustomer(connection, effectiveDeviceId, effectiveCustomerId)
    }
    const partSaveOptions = {
      fallbackActionType: defaultPartActionType(effectiveServiceMode, serviceType, timesheetCategory),
      fallbackDeviceId: effectiveServiceMode === 'onsite' && ['repair', 'install'].includes(serviceType) ? effectiveDeviceId : null,
      installDeviceIdMap: installDeviceResolution.installDeviceIdMap,
    }
    assertReplacementModuleHasParts(normalizedServiceModules, parts, partSaveOptions)

    await connection.execute(
      `UPDATE service_orders
       SET customer_id = :customerId,
           contact_name = :contactName,
           contact_phone = :contactPhone,
           service_mode = :serviceMode,
           service_type = :serviceType,
           service_modules = :serviceModules,
           timesheet_category = :timesheetCategory,
           timesheet_salesperson = CASE
             WHEN :customerChanged THEN :timesheetSalesperson
             ELSE COALESCE(:timesheetSalesperson, timesheet_salesperson)
           END,
           priority = :priority,
           issue_description = :issueDescription,
           assigned_engineer_id = COALESCE(assigned_engineer_id, :engineerId),
           internal_note = :internalNote,
           status = :status,
           submitted_at = CASE
             WHEN :status = 'submitted' THEN COALESCE(submitted_at, CURRENT_TIMESTAMP)
             ELSE submitted_at
           END
       WHERE id = :id`,
      {
        id: req.params.id,
        customerId: effectiveCustomerId,
        contactName: contactName || customerConfirmName || null,
        contactPhone: customerProfileContactPhone || null,
        serviceMode: effectiveServiceMode,
        serviceType,
        serviceModules: serviceModulesJson(normalizedServiceModules),
        timesheetCategory: effectiveServiceMode === 'onsite' ? null : timesheetCategory || '其他',
        timesheetSalesperson: effectiveTimesheetSalesperson || null,
        customerChanged: customerChanged ? 1 : 0,
        priority,
        issueDescription,
        engineerId: req.user.id,
        internalNote: effectiveServiceMode === 'office' ? null : internalNote || null,
        status: useElectronicCustomerSignature ? 'awaiting_customer_signature' : 'submitted',
      },
    )

    const normalizedEngineerIds = normalizeEngineerIds(engineerIds, req.user.id)
    await replaceOrderEngineers(connection, req.params.id, normalizedEngineerIds, req.user.id)
    await saveOrderTargetDevices(connection, req.params.id, effectiveTargetDeviceIds, effectiveCustomerId)
    await pruneWorkEntriesToEngineers(connection, req.params.id, normalizedEngineerIds)

    const reusableSignatureFileId = await validateReusableSignatureFile(connection, customerSignatureFileId, { customerId: effectiveCustomerId, user: req.user })
    if (customerSignatureFileId && !reusableSignatureFileId && !customerSignature) {
      throw badRequest('历史签名文件不存在，请重新签名')
    }
    const savedSignatureFileId = reusableSignatureFileId || await saveSignatureFile(connection, req.params.id, customerSignature, req.user.id)
    const savedWorkEntries =
      effectiveServiceMode === 'office'
        ? []
        : await saveWorkEntries(connection, req.params.id, workEntries, workContent, req.user.id)
    const effectiveWorkContent = String(workContent || '').trim() || mergedWorkContent(savedWorkEntries, workContent)

    await connection.execute(
      `INSERT INTO service_reports (
         service_order_id, departure_at, actual_start_at, actual_end_at, return_at, work_content,
         result, result_description, customer_name, customer_signature_file_id
       )
       VALUES (
         :id, :departureAt, :actualStartAt, :actualEndAt, :returnAt, :workContent,
         :result, :resultDescription, :customerConfirmName, :customerSignatureFileId
       )
       ON DUPLICATE KEY UPDATE
         departure_at = VALUES(departure_at),
         actual_start_at = VALUES(actual_start_at),
         actual_end_at = VALUES(actual_end_at),
         return_at = VALUES(return_at),
         work_content = VALUES(work_content),
         result = VALUES(result),
         result_description = VALUES(result_description),
         customer_name = VALUES(customer_name),
         customer_signature_file_id = COALESCE(VALUES(customer_signature_file_id), customer_signature_file_id)`,
      {
        id: req.params.id,
        departureAt: departureAt || null,
        actualStartAt: actualStartAt || null,
        actualEndAt: actualEndAt || null,
        returnAt: returnAt || null,
        workContent: effectiveWorkContent,
        result: normalizedResult,
        resultDescription: resultDescription || null,
        customerConfirmName: contactName || customerConfirmName || null,
        customerSignatureFileId: savedSignatureFileId,
      },
    )

    await connection.execute('DELETE FROM service_parts WHERE service_order_id = :id', { id: req.params.id })
    const editedPartDeviceIds = await saveServiceParts(connection, req.params.id, parts, {
      customerId: effectiveCustomerId,
      ...partSaveOptions,
    })
    await syncPartDevicesToTargetDevices(connection, req.params.id, editedPartDeviceIds)
    if (shouldManageInstallDevice) {
      // 编辑时移出列表的安装设备:未被其他单据引用的随工单删除,仍被引用的仅解除来源标记
      const [sourcedRows] = await connection.execute(
        'SELECT id FROM devices WHERE installation_source_service_order_id = :orderId',
        { orderId: req.params.id },
      )
      const removedInstallDeviceIds = sourcedRows
        .map((row) => Number(row.id))
        .filter((id) => id && !keptInstallDeviceIdSet.has(id))
      if (removedInstallDeviceIds.length) {
        const removedParams = idParams(removedInstallDeviceIds, 'removedInstallDeviceId')
        const [blockedRows] = await connection.execute(
          `SELECT DISTINCT d.id
           FROM devices d
           WHERE d.id IN (${removedParams.placeholders})
             AND (
               EXISTS (SELECT 1 FROM service_orders so WHERE so.device_id = d.id AND so.id != :orderId)
               OR EXISTS (SELECT 1 FROM service_parts sp WHERE sp.device_id = d.id)
               OR EXISTS (SELECT 1 FROM service_order_devices sod WHERE sod.device_id = d.id AND sod.service_order_id != :orderId)
               OR EXISTS (SELECT 1 FROM inspection_schedule_devices isd WHERE isd.device_id = d.id)
             )`,
          { ...removedParams.params, orderId: req.params.id },
        )
        const blockedInstallDeviceIds = new Set(blockedRows.map((row) => Number(row.id)).filter(Boolean))
        const deletableInstallDeviceIds = removedInstallDeviceIds.filter((id) => !blockedInstallDeviceIds.has(id))
        if (deletableInstallDeviceIds.length) {
          const deletableParams = idParams(deletableInstallDeviceIds, 'deletableInstallDeviceId')
          await connection.execute(
            `DELETE FROM devices WHERE id IN (${deletableParams.placeholders})`,
            deletableParams.params,
          )
        }
        const unmarkInstallDeviceIds = removedInstallDeviceIds.filter((id) => blockedInstallDeviceIds.has(id))
        if (unmarkInstallDeviceIds.length) {
          const unmarkParams = idParams(unmarkInstallDeviceIds, 'unmarkInstallDeviceId')
          await connection.execute(
            `UPDATE devices SET installation_source_service_order_id = NULL WHERE id IN (${unmarkParams.placeholders})`,
            unmarkParams.params,
          )
        }
      }
    }

    if (effectiveServiceMode !== 'office') {
      await recordCustomerContact(connection, effectiveCustomerId, contactName || customerConfirmName, contactPhone, req.user.id)
    }
    await writeAudit(connection, req.user.id, req.params.id, 'self_report_update', apiTokenAuditDetail(req))
    await connection.execute(
      `DELETE FROM self_report_drafts
       WHERE engineer_id = :engineerId
         AND draft_scope = 'edit'
         AND service_order_id = :serviceOrderId`,
      {
        engineerId: req.user.id,
        serviceOrderId: req.params.id,
      },
    )
  })

  // CAL 完工回写：自报告完工提交同步写 ERP（重复编辑幂等复用 erp_cal_nbr，也兼作失败重试入口）；
  // erpSync 随响应回传前端展示（成功带单号/失败带原因），失败不阻断已落库提交
  let erpSync = null
  if (!useElectronicCustomerSignature) {
    try {
      const wb = await writebackCalComplete(req.params.id, req.user, { departureAt, actualStartAt, actualEndAt, returnAt })
      erpSync = { status: 'success', calNbr: wb.calNbr, reused: wb.reused }
    } catch (err) {
      if (isTransientErpError(err)) {
        await enqueueOutbox('cal_complete', req.params.id, { operatorId: req.user.id, extra: { departureAt, actualStartAt, actualEndAt, returnAt } }, req.user.id)
        console.warn(`[cal-writeback] self-report #${req.params.id} ERP 链路暂不可用，已入队待同步:`, err?.message)
        erpSync = { status: 'queued' }
      } else {
        console.error('[cal-writeback] self-report 更新完工回写失败:', err?.message)
        erpSync = { status: 'failed', error: err?.message || 'ERP 回写失败' }
      }
    }
  }

  if (!useElectronicCustomerSignature) {
    await queueSalesServiceOrderNotificationSafely(req.params.id)
    await queueInstallSupervisorNotificationSafely(req.params.id)
  }
  setImmediate(() => {
    const { syncOrderKeywordsForOrder } = require('../../services/tech-intel')
    syncOrderKeywordsForOrder(req.params.id).catch((err) => console.warn('[tech-intel] 工单增量关键词提取失败:', err?.message))
  })
  res.json({ erpSync })
}

async function update(req, res) {
  await ensureServiceOrderInspectionColumns()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  assertEditable(order)

  const body = req.body || {}
  const { customerId, deviceId, targetDeviceIds, serviceMode, serviceType, timesheetCategory, timesheetSalesperson, priority, issueDescription, internalNote } = body
  const normalizedServiceMode = ['remote', 'onsite', 'office'].includes(serviceMode) ? serviceMode : null
  const effectiveServiceMode = normalizedServiceMode || order.service_mode || 'onsite'
  // 非 remote 工单原无条件置 null 并被无限写入（issue #9）：任何 ops 编辑都会清空类别。
  // remote 必须保持分类（兜底'排障'）；非 remote 仅当请求显式传入 timesheetCategory 时才覆盖。
  const hasTimesheetCategory = Object.prototype.hasOwnProperty.call(body, 'timesheetCategory')
  const setTimesheetCategory = effectiveServiceMode === 'remote' || hasTimesheetCategory
  const effectiveTimesheetCategory =
    effectiveServiceMode === 'remote'
      ? timesheetCategory || order.timesheet_category || '排障'
      : hasTimesheetCategory
        ? timesheetCategory || null
        : order.timesheet_category
  // 请求体未携带的字段不应被清空:仅当显式传入 deviceId / internalNote 时才覆盖
  const hasDeviceId = Object.prototype.hasOwnProperty.call(body, 'deviceId')
  const hasTargetDeviceIds = Object.prototype.hasOwnProperty.call(body, 'targetDeviceIds')
  const hasInternalNote = Object.prototype.hasOwnProperty.call(body, 'internalNote')
  const nextDeviceId = deviceId || null
  const effectiveCustomerId = customerId || order.customer_id
  // 内勤(office)模式历史上强制清空内部备注,保留该语义
  const setInternalNote = effectiveServiceMode === 'office' || hasInternalNote
  const nextInternalNote = effectiveServiceMode === 'office' ? null : internalNote || null
  const nextTargetDeviceIds = hasTargetDeviceIds || hasDeviceId
    ? normalizeTargetDeviceIds(targetDeviceIds, nextDeviceId)
    : []

  await transaction(async (connection) => {
    if (hasDeviceId && nextDeviceId) {
      // 挂设备前校验该设备确属目标客户,防止把 A 客户工单挂到 B 客户设备
      await assertDeviceBelongsToCustomer(connection, nextDeviceId, effectiveCustomerId)
    }
    await connection.execute(
      `UPDATE service_orders
       SET customer_id = COALESCE(:customerId, customer_id),
           service_mode = COALESCE(:serviceMode, service_mode),
           service_type = COALESCE(:serviceType, service_type),
           timesheet_category = CASE WHEN :setCategory = 1 THEN :timesheetCategory ELSE timesheet_category END,
           timesheet_salesperson = COALESCE(:timesheetSalesperson, timesheet_salesperson),
           priority = COALESCE(:priority, priority),
           issue_description = COALESCE(:issueDescription, issue_description),
           internal_note = CASE WHEN :setNote = 1 THEN :internalNote ELSE internal_note END
       WHERE id = :id`,
      {
        id: req.params.id,
        customerId: customerId || null,
        serviceMode: normalizedServiceMode,
        serviceType: serviceType || null,
        timesheetCategory: effectiveTimesheetCategory,
        setCategory: setTimesheetCategory ? 1 : 0,
        timesheetSalesperson: timesheetSalesperson || null,
        priority: priority || null,
        issueDescription: issueDescription || null,
        setNote: setInternalNote ? 1 : 0,
        internalNote: nextInternalNote,
      },
    )
    if (hasTargetDeviceIds || hasDeviceId) {
      await saveOrderTargetDevices(connection, req.params.id, nextTargetDeviceIds, effectiveCustomerId)
    }
  })

  res.status(204).end()
}

async function assign(req, res) {
  await ensureServiceOrderInspectionColumns()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  assertEditable(order)

  const primaryEngineerId = Number(req.body?.primaryEngineerId || req.body?.engineerId || 0)
  const engineerIds = [...new Set([primaryEngineerId, ...(Array.isArray(req.body?.engineerIds) ? req.body.engineerIds : [])].map(Number).filter(Boolean))]
  if (!primaryEngineerId || !engineerIds.length) {
    throw badRequest('请选择派发工程师')
  }
  const plannedStartAt = String(req.body?.plannedStartAt || order.planned_start_at || '').trim() || null
  const plannedEndAt = String(req.body?.plannedEndAt || order.planned_end_at || '').trim() || null
  const note = String(req.body?.note || '').trim()
  if (plannedStartAt && plannedEndAt && plannedEndAt < plannedStartAt) {
    throw badRequest('计划结束时间不能早于开始时间')
  }

  await transaction(async (connection) => {
    const found = idParams(engineerIds, 'engineerId')
    const [engineerRows] = await connection.execute(
      `SELECT id
       FROM users
       WHERE id IN (${found.placeholders})
         AND role IN ('engineer', 'engineering_supervisor')
         AND status = 'active'`,
      found.params,
    )
    if (engineerRows.length !== engineerIds.length) {
      throw badRequest('派发工程师不存在或未启用')
    }
    await connection.execute(
      `UPDATE service_orders
       SET assigned_engineer_id = :primaryEngineerId,
           target_engineer_id = :primaryEngineerId,
           status = CASE WHEN status IN ('draft', 'pending_confirmation', 'rejected') THEN 'assigned' ELSE status END,
           planned_start_at = :plannedStartAt,
           planned_end_at = :plannedEndAt,
           internal_note = CASE
             WHEN :note = '' THEN internal_note
             WHEN internal_note IS NULL OR internal_note = '' THEN :note
             ELSE CONCAT(internal_note, '\n', :note)
           END
       WHERE id = :id`,
      { id: req.params.id, primaryEngineerId, plannedStartAt, plannedEndAt, note },
    )
    await replaceOrderEngineers(connection, req.params.id, engineerIds, req.user.id)
    await writeAudit(connection, req.user.id, req.params.id, 'assign', {
      previousStatus: order.status,
      primaryEngineerId,
      engineerIds,
      plannedStartAt,
      plannedEndAt,
    })
  })

  const updatedOrder = (await attachEngineers([await getOrder(req.params.id)]))[0]
  triggerAssignmentMail(updatedOrder, req.params.id)
  res.json({ item: orderPayload(updatedOrder) })
}

async function transition(req, res) {
  await prewarmServiceOrderSchema()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  const status = String(req.body?.status || '').trim()
  const reason = String(req.body?.reason || '').trim()
  const allowedStatuses = new Set(['draft', 'assigned', 'in_progress', 'awaiting_customer_signature', 'submitted', 'approved', 'archived', 'cancelled'])
  if (!allowedStatuses.has(status)) {
    throw badRequest('目标状态不正确')
  }
  if (order.status === 'archived' && status !== 'archived') {
    throw badRequest('已归档服务单不允许变更状态')
  }
  if (order.status === status) {
    res.json({ item: orderPayload((await attachEngineers([order]))[0]) })
    return
  }

  // 状态机:限制合法的流转路径,阻断如 cancelled→approved、draft→archived 之类的越级跳转
  const TRANSITIONS = {
    draft: ['assigned', 'cancelled'],
    // 巡检计划生成的待确认工单只允许作废(确认派发走 /confirm-inspection,会补 confirmed_by 等字段)
    pending_confirmation: ['cancelled'],
    assigned: ['draft', 'in_progress', 'awaiting_customer_signature', 'submitted', 'cancelled'],
    in_progress: ['assigned', 'awaiting_customer_signature', 'submitted', 'cancelled'],
    awaiting_customer_signature: ['in_progress', 'submitted', 'cancelled'],
    submitted: ['in_progress', 'approved', 'cancelled'],
    approved: ['submitted', 'archived', 'cancelled'],
    cancelled: ['draft', 'assigned'],
    archived: [],
  }
  const allowedNext = TRANSITIONS[order.status] || []
  if (!allowedNext.includes(status)) {
    throw badRequest(`不允许从「${order.status}」流转到「${status}」`)
  }

  // 审批相关状态(置为已审核/已归档,或重开已审核工单)必须持有 order.approve,
  // 仅有 order.edit 的助理/派单员不得越权审批。路由放行 order.edit OR order.approve,此处二次校验。
  const requiresApproval = status === 'approved' || status === 'archived' || order.status === 'approved'
  if (requiresApproval && !(await hasAnyPermission(req.user.role, ['order.approve']))) {
    throw forbidden('无审批权限,不能审核 / 归档或重开已审核工单')
  }

  // CAL 完工回写（徐 2026-12-21）：先写 ERP CSV_CAL_MAS 再落 OMS 状态；确定性失败中止流转，重提幂等复用同号；
  // 链路类故障不阻断（徐 2026-12-23）：入队待同步，恢复后自动回写
  if (status === 'submitted' && order.status !== 'submitted') {
    try {
      await writebackCalComplete(req.params.id, req.user)
    } catch (err) {
      if (isTransientErpError(err)) {
        await enqueueOutbox('cal_complete', req.params.id, { operatorId: req.user.id, extra: {} }, req.user.id)
        console.warn(`[cal-writeback] transition #${req.params.id} ERP 链路暂不可用，已入队待同步:`, err?.message)
      } else {
        throw err
      }
    }
  }

  await transaction(async (connection) => {
    await connection.execute(
      `UPDATE service_orders
       SET status = :status,
           submitted_at = CASE WHEN :status = 'submitted' THEN COALESCE(submitted_at, CURRENT_TIMESTAMP) ELSE submitted_at END,
           reviewed_by = CASE WHEN :status IN ('approved', 'archived') THEN :actorId ELSE reviewed_by END,
           reviewed_at = CASE WHEN :status IN ('approved', 'archived') THEN CURRENT_TIMESTAMP ELSE reviewed_at END,
           archived_at = CASE WHEN :status = 'archived' THEN CURRENT_TIMESTAMP ELSE archived_at END,
           internal_note = CASE
             WHEN :reason = '' THEN internal_note
             WHEN internal_note IS NULL OR internal_note = '' THEN :reason
             ELSE CONCAT(internal_note, '\n', :reason)
           END
      WHERE id = :id`,
      { id: req.params.id, status, actorId: req.user.id, reason },
    )
    if (status === 'cancelled') {
      // issue #6：作废时撤销未完成的客户签署请求,避免客户经旧链接提交'已作废工单'的签名
      await connection.execute(
              `UPDATE service_order_customer_signature_requests
       SET status = 'revoked'
       WHERE service_order_id = :id AND status IN ('created', 'sent')`,
        { id: req.params.id },
      )
    }
    const installationDeviceCleanup = status === 'cancelled'
      ? await cleanupInstallationDevicesForOrderIds(connection, [req.params.id])
      : { deletedDeviceIds: [], skippedDeviceIds: [] }
    await writeAudit(connection, req.user.id, req.params.id, 'transition', {
      from: order.status,
      to: status,
      reason,
      deletedInstalledDeviceCount: installationDeviceCleanup.deletedDeviceIds.length,
      skippedInstalledDeviceCount: installationDeviceCleanup.skippedDeviceIds.length,
    })
  })

  // issue #14：ops 直接流转到 submitted/approved（结案链）时补销售通知——
  // queueSalesServiceOrderNotificationSafely 内部已有 already_notified 幂等去重,重复流转不会重复发信
  if (status === 'submitted' || status === 'approved') {
    await queueSalesServiceOrderNotificationSafely(req.params.id)
  }

  res.json({ item: orderPayload((await attachEngineers([await getOrder(req.params.id)]))[0]) })
}

async function confirmInspectionOrder(req, res) {
  await ensureServiceOrderInspectionColumns()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  if (order.status !== 'pending_confirmation') {
    throw badRequest('仅待确认巡检工单可以确认派发')
  }
  if (!order.inspection_schedule_id || order.service_type !== 'inspect') {
    throw badRequest('仅巡检计划生成的工单可以走确认派发')
  }

  const engineerId = Number(order.target_engineer_id || 0)
  if (!engineerId) {
    throw badRequest('巡检工单缺少目标工程师，请使用派单 / 改派设置')
  }
  const plannedStartAt = String(order.planned_start_at || `${order.inspection_occurrence_date} 09:00:00`).trim()
  const plannedEndAt = String(order.planned_end_at || '').trim() || null

  await transaction(async (connection) => {
    await ensureServiceOrderInspectionColumns(connection)
    const [engineerRows] = await connection.execute(
      `SELECT id
       FROM users
       WHERE id = :engineerId AND role IN ('engineer', 'engineering_supervisor') AND status = 'active'
       LIMIT 1`,
      { engineerId },
    )
    if (!engineerRows[0]) {
      throw badRequest('派发工程师不存在或未启用')
    }
    const [updateResult] = await connection.execute(
      `UPDATE service_orders
       SET status = 'assigned',
           assigned_engineer_id = :engineerId,
           target_engineer_id = :engineerId,
           planned_start_at = :plannedStartAt,
           planned_end_at = :plannedEndAt,
           confirmed_by = :confirmedBy,
           confirmed_at = CURRENT_TIMESTAMP
       WHERE id = :id
         AND status = 'pending_confirmation'`,
      {
        id: req.params.id,
        engineerId,
        plannedStartAt,
        plannedEndAt,
        confirmedBy: req.user.id,
      },
    )
    if (!updateResult.affectedRows) {
      throw badRequest('当前服务单状态已变化，请刷新后重试')
    }
    await replaceOrderEngineers(connection, req.params.id, [engineerId], req.user.id)
    await writeAudit(connection, req.user.id, req.params.id, 'inspection_order_confirm', {
      inspectionScheduleId: order.inspection_schedule_id,
      inspectionOccurrenceDate: order.inspection_occurrence_date,
      engineerId,
      plannedStartAt,
    })
  })

  const updatedOrder = (await attachEngineers([await getOrder(req.params.id)]))[0]
  triggerAssignmentMail(updatedOrder, req.params.id)
  res.json({ item: orderPayload(updatedOrder) })
}

async function cancelByEngineer(req, res) {
  await prewarmServiceOrderSchema()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }
  await assertEngineerOwns(order, req.user)
  // 已审核/已归档/已作废的工单不允许工程师作废(否则可绕过审核约束并触发安装设备清理)
  assertEditable(order)

  await transaction(async (connection) => {
    await connection.execute(
      `UPDATE service_orders
       SET status = 'cancelled'
       WHERE id = :id`,
      { id: req.params.id },
    )
    // issue #6：作废时撤销未完成的客户签署请求,避免客户经旧链接提交'已作废工单'的签名
    await connection.execute(
            `UPDATE service_order_customer_signature_requests
       SET status = 'revoked'
       WHERE service_order_id = :id AND status IN ('created', 'sent')`,
      { id: req.params.id },
    )
    const installationDeviceCleanup = await cleanupInstallationDevicesForOrderIds(connection, [req.params.id])
    await writeAudit(connection, req.user.id, req.params.id, 'cancel', {
      orderNo: order.order_no,
      previousStatus: order.status,
      source: 'engineer_rc',
      deletedInstalledDeviceCount: installationDeviceCleanup.deletedDeviceIds.length,
      skippedInstalledDeviceCount: installationDeviceCleanup.skippedDeviceIds.length,
    })
  })

  res.status(204).end()
}

// 单删(remove)与批量删除(bulkDelete)共用的工单状态白名单
function deletableOrderStatuses(role) {
  const statuses = ['draft', 'assigned', 'rejected']
  if (role === 'admin') statuses.push('cancelled')
  return statuses
}

async function remove(req, res) {
  await prewarmServiceOrderSchema()
  const order = await getOrder(req.params.id)
  if (!order) {
    throw notFound('服务单不存在')
  }

  if (req.user.role === 'assistant' && order.status !== 'draft') {
    throw badRequest('助理只能删除未派发的草稿工单')
  }
  if (!deletableOrderStatuses(req.user.role).includes(order.status)) {
    if (order.status === 'cancelled') {
      throw badRequest('已作废工单仅管理员可以删除')
    }
    throw badRequest('仅未提交、已派发或已退回的服务单可以删除')
  }
  if (engineerScopedRoles.has(req.user.role)) {
    await assertEngineerOwns(order, req.user)
  }

  const filePathsToCleanup = await transaction(async (connection) => {
    await ensureServiceReportWorkEntriesTable(connection)
    await ensureSelfReportDraftsTable(connection)
    await ensureCustomerSignatureRequestsTable(connection)
    await ensureServiceOrderDevicesTable(connection)
    await connection.execute('DELETE FROM service_report_work_entries WHERE service_order_id = :id', { id: req.params.id })
    await connection.execute('DELETE FROM service_order_devices WHERE service_order_id = :id', { id: req.params.id })
    await connection.execute('DELETE FROM service_parts WHERE service_order_id = :id', { id: req.params.id })
    await connection.execute('DELETE FROM service_order_customer_signature_requests WHERE service_order_id = :id', { id: req.params.id })
    await deleteSalesNotificationsForOrderIds(connection, [req.params.id])
    await deleteInstallSupervisorNotificationsForOrderIds(connection, [req.params.id])
    const deletedFilePaths = await deleteFileRowsForOrderIds(connection, [req.params.id])
    await connection.execute('DELETE FROM service_reports WHERE service_order_id = :id', { id: req.params.id })
    await connection.execute('DELETE FROM service_order_engineers WHERE service_order_id = :id', { id: req.params.id })
    await connection.execute(
      `DELETE FROM self_report_drafts
       WHERE draft_scope = 'edit'
         AND service_order_id = :id`,
      { id: req.params.id },
    )
    const installationDeviceCleanup = await cleanupInstallationDevicesForOrderIds(connection, [req.params.id], { backfillLegacyDevice: false })
    await connection.execute('DELETE FROM service_orders WHERE id = :id', { id: req.params.id })
    await writeAudit(connection, req.user.id, req.params.id, 'delete', {
      orderNo: order.order_no,
      previousStatus: order.status,
      source: engineerScopedRoles.has(req.user.role) ? 'engineer' : 'ops',
      deletedInstalledDeviceCount: installationDeviceCleanup.deletedDeviceIds.length,
      skippedInstalledDeviceCount: installationDeviceCleanup.skippedDeviceIds.length,
    })
    return deletedFilePaths
  })
  cleanupStorageFiles(filePathsToCleanup)

  res.status(204).end()
}

async function bulkDelete(req, res) {
  await prewarmServiceOrderSchema()
  const ids = Array.isArray(req.body?.ids)
    ? [...new Set(req.body.ids.map((id) => Number(id)).filter(Boolean))]
    : []
  if (!ids.length) {
    throw badRequest('请选择要删除的服务表')
  }

  const { params, placeholders } = idParams(ids, 'orderId')
  const rows = await query(
    `SELECT id, order_no, status
     FROM service_orders
     WHERE id IN (${placeholders})`,
    params,
  )
  if (!rows.length) {
    throw notFound('服务表不存在')
  }
  const allowedStatuses = deletableOrderStatuses(req.user.role)
  const blockedOrders = rows.filter((row) => !allowedStatuses.includes(row.status))
  if (blockedOrders.length) {
    throw badRequest(`以下服务单状态不允许删除：${blockedOrders.map((row) => row.order_no).join('、')}`)
  }
  const foundIds = rows.map((row) => Number(row.id))
  const found = idParams(foundIds, 'orderId')

  const filePathsToCleanup = await transaction(async (connection) => {
    await ensureServiceReportWorkEntriesTable(connection)
    await ensureCustomerSignatureRequestsTable(connection)
    await ensureServiceOrderDevicesTable(connection)
    await connection.execute(`DELETE FROM service_report_work_entries WHERE service_order_id IN (${found.placeholders})`, found.params)
    await connection.execute(`DELETE FROM service_order_devices WHERE service_order_id IN (${found.placeholders})`, found.params)
    await connection.execute(`DELETE FROM service_parts WHERE service_order_id IN (${found.placeholders})`, found.params)
    await connection.execute(`DELETE FROM service_order_customer_signature_requests WHERE service_order_id IN (${found.placeholders})`, found.params)
    await deleteSalesNotificationsForOrderIds(connection, foundIds)
    await deleteInstallSupervisorNotificationsForOrderIds(connection, foundIds)
    const deletedFilePaths = await deleteFileRowsForOrderIds(connection, foundIds)
    await connection.execute(`DELETE FROM service_reports WHERE service_order_id IN (${found.placeholders})`, found.params)
    await connection.execute(`DELETE FROM service_order_engineers WHERE service_order_id IN (${found.placeholders})`, found.params)
    // 与单删 remove() 对齐：清理全部 edit 范围自报单草稿，避免孤儿草稿（草稿入口打开已删工单 404）
    await connection.execute(`DELETE FROM self_report_drafts WHERE draft_scope = 'edit' AND service_order_id IN (${found.placeholders})`, found.params)
    const installationDeviceCleanup = await cleanupInstallationDevicesForOrderIds(connection, foundIds, { backfillLegacyDevice: false })
    await connection.execute(`DELETE FROM service_orders WHERE id IN (${found.placeholders})`, found.params)

    for (const row of rows) {
      await writeAudit(connection, req.user.id, row.id, 'delete', {
        orderNo: row.order_no,
        deletedInstalledDeviceCount: installationDeviceCleanup.deletedDeviceIds.length,
        skippedInstalledDeviceCount: installationDeviceCleanup.skippedDeviceIds.length,
      })
    }
    return deletedFilePaths
  })
  cleanupStorageFiles(filePathsToCleanup)

  res.json({ deleted: foundIds.length })
}

module.exports = {
  list,
  statsOverview,
  timesheetMonthly,
  createTimesheetManualEntry,
  deleteTimesheetManualEntry,
  create,
  createSelfReport,
  updateSelfReport,
  createCustomerSignatureRequest,
  publicCustomerSignatureRequest,
  submitCustomerSignatureRequest,
  detail,
  exportPdf,
  exportPdfBatch,
  latestCustomerSignature,
  getSelfReportDraft,
  saveSelfReportDraft,
  deleteSelfReportDraft,
  cancelByEngineer,
  remove,
  assign,
  transition,
  confirmInspectionOrder,
  update,
  bulkDelete,
  // 仅供回归测试使用
  deletableOrderStatuses,
  validateReusableSignatureFile,
}
