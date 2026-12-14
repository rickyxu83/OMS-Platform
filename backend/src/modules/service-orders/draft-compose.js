const crypto = require('crypto')
const env = require('../../config/env')
const { query, transaction } = require('../../config/db')
const { badRequest, notFound } = require('../../utils/http-error')
const { normalizePhoneNumber } = require('../../utils/phone')
const { ROLE_GROUPS } = require('../../permissions/roles')
const { buildSalesCustomerScope } = require('../../permissions/sales-scope')
const { ensureCustomerColumns } = require('../customers')
const { INTERNAL_CUSTOMER_NAME, INTERNAL_CUSTOMER_NAME_KEY } = require('../customers/internal')
const { customerMatchesTextKeyword, customerMatchesPinyinKeyword } = require('../../utils/pinyin-search')

const VALID_MODES = new Set(['onsite', 'remote', 'office'])
const VALID_RESULTS = new Set(['resolved', 'unresolved', 'follow_up_required'])
const VALID_PRIORITIES = new Set(['low', 'normal', 'high', 'urgent'])
const VALID_SIGNATURE_MODES = new Set(['onsite', 'electronic'])
const VALID_SERVICE_TYPES = new Set(['repair', 'install', 'maintain', 'inspect', 'training', 'other'])
const VALID_PART_ACTIONS = new Set(['replacement', 'installation', 'general'])

const MODE_ALLOWED_MODULES = Object.freeze({
  onsite: new Set(['repair', 'install', 'inspect', 'replacement']),
  remote: new Set(['repair', 'replacement']),
  office: new Set(['office_materials']),
})

const ENGINEER_SCOPED_ROLES = new Set(ROLE_GROUPS.serviceOrderEngineer)
const DRAFT_KEY_PATTERN = /^[a-zA-Z0-9_-]{1,64}$/

let draftsTableEnsured = false

async function ensureSelfReportDraftsTable(connection = null) {
  if (!connection && draftsTableEnsured) return
  const runner = connection
    ? (sql, params) => connection.execute(sql, params)
    : (sql, params) => query(sql, params)
  await runner(
    `CREATE TABLE IF NOT EXISTS self_report_drafts (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      engineer_id BIGINT UNSIGNED NOT NULL,
      draft_scope ENUM('create', 'edit') NOT NULL DEFAULT 'create',
      service_order_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
      draft_key VARCHAR(64) NOT NULL DEFAULT '',
      payload_json LONGTEXT NOT NULL,
      client_updated_at VARCHAR(40) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_self_report_drafts_owner_scope_order_key (engineer_id, draft_scope, service_order_id, draft_key),
      KEY idx_self_report_drafts_engineer_updated (engineer_id, updated_at),
      CONSTRAINT fk_self_report_drafts_engineer FOREIGN KEY (engineer_id) REFERENCES users (id) ON DELETE CASCADE
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  if (!connection) draftsTableEnsured = true
}

function normalizeDraftKey(rawKey) {
  const key = String(rawKey || '').trim()
  if (!key) return ''
  if (!DRAFT_KEY_PATTERN.test(key)) {
    throw badRequest('draftKey 格式不正确（仅允许字母、数字、短横线、下划线，最多 64 位）')
  }
  return key
}

function normalizeDateTimeInput(value, fieldLabel) {
  if (value === undefined) return undefined
  const raw = String(value ?? '').trim()
  if (!raw) return ''
  const match = raw.match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2})(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?$/)
  if (!match) {
    throw badRequest(`${fieldLabel}格式不正确，请使用 YYYY-MM-DD HH:mm 或 YYYY-MM-DDTHH:mm`)
  }
  return `${match[1]}T${match[2]}`
}

function validateChronology(times) {
  const ordered = [
    ['departureAt', '出发时间'],
    ['actualStartAt', '到达/开始时间'],
    ['actualEndAt', '完成/结束时间'],
    ['returnAt', '返回时间'],
  ]
  const present = ordered
    .map(([key, label]) => ({ key, label, value: times[key] }))
    .filter((item) => Boolean(item.value))

  for (let i = 1; i < present.length; i += 1) {
    const prev = present[i - 1]
    const curr = present[i]
    if (curr.value < prev.value) {
      throw badRequest(`${curr.label}（${curr.value}）不能早于${prev.label}（${prev.value}）`)
    }
  }
}

function deriveServiceType(mode, modules, explicitType) {
  if (explicitType) {
    const normalized = String(explicitType).trim()
    if (!VALID_SERVICE_TYPES.has(normalized)) {
      throw badRequest(`serviceType 无效：${normalized}，允许值：${[...VALID_SERVICE_TYPES].join(', ')}`)
    }
    return normalized
  }
  if (mode !== 'onsite') return 'other'
  if (modules.includes('install')) return 'install'
  if (modules.includes('inspect') && modules.length === 1) return 'inspect'
  if (modules.includes('repair') || modules.includes('replacement')) return 'repair'
  if (modules.includes('inspect')) return 'inspect'
  return 'repair'
}

function deriveTimesheetCategory(mode, modules, explicitCategory) {
  if (explicitCategory !== undefined && String(explicitCategory || '').trim()) {
    return String(explicitCategory).trim()
  }
  if (mode === 'remote') return modules.includes('replacement') ? '协调' : '排障'
  if (mode === 'office') return modules.includes('office_materials') ? '方案与资料' : '内部支持'
  return ''
}

function normalizeModulesInput(mode, rawModules) {
  if (rawModules === undefined) return undefined
  const list = Array.isArray(rawModules) ? rawModules : [rawModules]
  const cleaned = [...new Set(list.map((item) => String(item || '').trim()).filter(Boolean))]
  const allowed = MODE_ALLOWED_MODULES[mode]
  const invalid = cleaned.filter((item) => !allowed.has(item))
  if (invalid.length) {
    throw badRequest(
      `服务方式 ${mode} 不支持服务事项：${invalid.join('、')}（允许值：${[...allowed].join(', ')}）`,
    )
  }
  return cleaned
}

function normalizePartsInput(rawParts) {
  if (rawParts === undefined) return undefined
  if (!Array.isArray(rawParts)) {
    throw badRequest('parts 必须为数组')
  }
  return rawParts.map((part, index) => {
    const actionType = String(part?.actionType || 'replacement').trim()
    if (!VALID_PART_ACTIONS.has(actionType)) {
      throw badRequest(`parts[${index}].actionType 无效：${actionType}（允许值：${[...VALID_PART_ACTIONS].join(', ')}）`)
    }
    return {
      draftId: String(part?.draftId || `part-${Date.now()}-${index}`).trim(),
      deviceId: part?.deviceId ? String(part.deviceId) : '',
      installDeviceDraftId: String(part?.installDeviceDraftId || '').trim(),
      actionType,
      partName: String(part?.partName || '').trim(),
      partNo: String(part?.partNo || '').trim(),
      quantity: part?.quantity !== undefined && part?.quantity !== null && String(part.quantity).trim() !== ''
        ? String(part.quantity).trim()
        : '1',
      unit: String(part?.unit || '个').trim(),
      remark: String(part?.remark || '').trim(),
      deviceInputMode: part?.deviceInputMode === 'new' ? 'new' : 'existing',
      newDeviceRefDraftId: String(part?.newDeviceRefDraftId || '').trim(),
      newDeviceName: String(part?.newDeviceName || '').trim(),
      newDeviceModel: String(part?.newDeviceModel || '').trim(),
      newDeviceSerialNo: String(part?.newDeviceSerialNo || '').trim(),
      newDeviceRemark: String(part?.newDeviceRemark || '').trim(),
    }
  })
}

function normalizeDeviceRowsInput(rawRows, { prefix, fieldName }) {
  if (rawRows === undefined) return undefined
  if (!Array.isArray(rawRows)) {
    throw badRequest(`${fieldName} 必须为数组`)
  }
  return rawRows.map((row, index) => {
    const hasDeviceId = Boolean(row?.deviceId && Number(row.deviceId) > 0)
    const inputMode = row?.inputMode === 'existing' || (row?.inputMode !== 'manual' && hasDeviceId)
      ? 'existing'
      : 'manual'
    return {
      id: String(row?.id || `${prefix}-${Date.now()}-${index}`).trim(),
      inputMode,
      deviceId: inputMode === 'existing' && row?.deviceId ? String(row.deviceId).trim() : '',
      model: String(row?.model || '').trim(),
      pn: String(row?.pn || '').trim(),
      serialNo: String(row?.serialNo || '').trim(),
      remark: String(row?.remark || '').trim(),
    }
  })
}

function defaultFormPayload(mode, engineerId) {
  return {
    serviceMode: mode,
    customerId: '',
    customerName: '',
    customerAddress: '',
    customerLatitude: '',
    customerLongitude: '',
    customerMapProvider: '',
    customerMapPoiId: '',
    customerMapPoiName: '',
    customerMapAddress: '',
    contactName: '',
    contactPhone: '',
    deviceId: '',
    deviceName: '',
    deviceModel: '',
    devicePn: '',
    deviceSerialNo: '',
    deviceRemark: '',
    targetDeviceIds: [],
    targetDevices: [],
    installDeviceInputMode: 'manual',
    serviceModules: [],
    serviceType: mode === 'onsite' ? 'repair' : 'other',
    timesheetCategory: mode === 'remote' ? '排障' : mode === 'office' ? '内部支持' : '',
    timesheetSalesperson: '',
    priority: 'normal',
    issueDescription: '',
    departureAt: '',
    actualStartAt: '',
    actualEndAt: '',
    returnAt: '',
    workContent: '',
    result: mode === 'office' ? '' : 'resolved',
    resultDescription: '',
    customerConfirmName: '',
    customerSignatureMode: 'onsite',
    customerSignature: '',
    customerSignatureFileId: '',
    engineerIds: engineerId ? [String(engineerId)] : [],
    installDevices: [],
    parts: [],
  }
}

function computeMissingFields(payload) {
  const mode = VALID_MODES.has(payload.serviceMode) ? payload.serviceMode : 'onsite'
  const missing = []
  if (mode !== 'office' && !payload.customerId && !payload.customerName) {
    missing.push({ field: 'customerId', label: '客户名称' })
  }
  if (mode === 'onsite' && !String(payload.customerAddress || '').trim()) {
    missing.push({ field: 'customerAddress', label: '客户地址' })
  }
  if (mode !== 'office' && !String(payload.contactName || '').trim()) {
    missing.push({ field: 'contactName', label: '客户联系人' })
  }
  if (mode !== 'office' && !String(payload.contactPhone || '').trim()) {
    missing.push({ field: 'contactPhone', label: '联系人电话' })
  }
  if (mode === 'onsite' && !String(payload.serviceType || '').trim()) {
    missing.push({ field: 'serviceType', label: '服务类型' })
  }
  if (mode !== 'onsite' && !String(payload.timesheetCategory || '').trim()) {
    missing.push({ field: 'timesheetCategory', label: '月报类别' })
  }
  if (!String(payload.issueDescription || '').trim()) {
    missing.push({
      field: 'issueDescription',
      label: mode === 'onsite' ? '工单标题/问题描述' : mode === 'office' ? '内勤工作事项' : '月报工作内容',
    })
  }
  if (!String(payload.workContent || '').trim()) {
    missing.push({
      field: 'workContent',
      label: mode === 'onsite' ? '现场处理记录' : mode === 'office' ? '工作内容' : '处理记录',
    })
  }
  if (mode !== 'office' && !String(payload.result || '').trim()) {
    missing.push({ field: 'result', label: mode === 'onsite' ? '服务结果' : '处理进度' })
  }
  if (!String(payload.actualStartAt || '').trim()) {
    missing.push({ field: 'actualStartAt', label: mode === 'onsite' ? '到达时间' : '开始时间' })
  }
  if (!String(payload.actualEndAt || '').trim()) {
    missing.push({ field: 'actualEndAt', label: mode === 'onsite' ? '完成时间' : '结束时间' })
  }
  if (
    mode === 'onsite'
    && payload.customerSignatureMode !== 'electronic'
    && !String(payload.customerSignature || '').trim()
    && !String(payload.customerSignatureFileId || '').trim()
  ) {
    missing.push({ field: 'customerSignatureFileId', label: '客户手写签名（现场签字或切电子签）' })
  }

  const modules = Array.isArray(payload.serviceModules) ? payload.serviceModules : []
  const parts = Array.isArray(payload.parts) ? payload.parts : []
  const installDevices = Array.isArray(payload.installDevices) ? payload.installDevices : []
  const targetDevices = Array.isArray(payload.targetDevices) ? payload.targetDevices : []
  const isInstall = mode === 'onsite' && modules.includes('install')
  const hasReplacement = modules.includes('replacement')
  const showTargetDevices = ((mode === 'onsite' && modules.includes('repair')) || (mode === 'remote' && modules.includes('repair'))) && !hasReplacement

  if (isInstall) {
    const activeInstalls = installDevices.filter((d) => d && (d.deviceId || d.model || d.pn || d.serialNo || d.remark))
    const incompleteInstall = activeInstalls.some((d) => (d.inputMode === 'existing' ? !String(d.deviceId || '').trim() : !String(d.model || '').trim()))
    if (incompleteInstall) {
      missing.push({ field: 'installDevices', label: '安装设备明细（已有设备须填 deviceId，新设备须填 model 型号）' })
    }
  }

  if (showTargetDevices) {
    const activeTargets = targetDevices.filter((d) => d && (d.deviceId || d.model || d.pn || d.serialNo || d.remark))
    const incompleteTarget = activeTargets.some((d) => (
      d.inputMode === 'existing'
        ? !String(d.deviceId || '').trim()
        : (!String(d.model || '').trim() || !String(d.serialNo || '').trim())
    ))
    if (incompleteTarget) {
      missing.push({ field: 'targetDevices', label: '目标设备明细（已有设备须填 deviceId，手动登记须填 model 型号与 serialNo 序列号）' })
    }
  }

  if (hasReplacement) {
    const replacementParts = parts.filter((part) => (part?.actionType || 'replacement') === 'replacement')
    const hasValidPart = replacementParts.some((part) => String(part?.partName || '').trim() && Number(part?.quantity || 0) > 0)
    if (!hasValidPart) {
      missing.push({ field: 'parts', label: '备件更换明细（partName 备件名称、partNo 料号、quantity 数量）' })
    } else {
      const missingDevicePart = replacementParts.some((part) => {
        if (part?.deviceInputMode === 'new') {
          if (String(part?.newDeviceRefDraftId || '').trim()) return false
          return !String(part?.newDeviceModel || '').trim() || !String(part?.newDeviceSerialNo || '').trim()
        }
        return !String(part?.deviceId || '').trim() && !String(payload.deviceId || '').trim()
      })
      if (missingDevicePart) {
        missing.push({ field: 'parts[].deviceId', label: '备件更换关联设备（现有设备 deviceId，或新设备 newDeviceModel + newDeviceSerialNo）' })
      }
    }
  }
  const activeInstallParts = parts.filter((part) => part?.actionType === 'installation' && (part?.partName || part?.partNo || part?.remark))
  if (activeInstallParts.length) {
    const invalidInstallPart = activeInstallParts.some((part) => {
      if (!String(part?.partName || '').trim() || Number(part?.quantity || 0) <= 0) return true
      const linkedInstall = isInstall && part?.installDeviceDraftId
        ? installDevices.find((d) => d.id === part.installDeviceDraftId && (d.inputMode === 'existing' ? d.deviceId : d.model))
        : null
      const newDeviceReady = part?.deviceInputMode === 'new' && (Boolean(part?.newDeviceRefDraftId) || (Boolean(part?.newDeviceModel) && Boolean(part?.newDeviceSerialNo)))
      return !String(part?.deviceId || '').trim() && !linkedInstall && !newDeviceReady
    })
    if (invalidInstallPart) {
      missing.push({ field: 'parts', label: '硬件部件安装明细（partName、quantity 及关联设备）' })
    }
  }
  return missing
}

function buildDraftDeepLink(req, { mode, draftKey }) {
  const routePath = `/service-report/new?mode=${encodeURIComponent(mode)}&draft=1&draftKey=${encodeURIComponent(draftKey)}`
  const rawBasePath = req.body?.adminBasePath !== undefined
    ? String(req.body.adminBasePath || '')
    : String(env.adminBasePath || '')
  const normalizedBasePath = rawBasePath.trim().replace(/\/+$/, '')
  const prefixedPath = normalizedBasePath
    ? `${normalizedBasePath.startsWith('/') ? normalizedBasePath : `/${normalizedBasePath}`}${routePath}`
    : routePath

  const explicitOrigin = String(req.body?.publicBaseUrl || '').trim().replace(/\/+$/, '')
  if (explicitOrigin && /^https?:\/\//i.test(explicitOrigin)) {
    return {
      draftPath: prefixedPath,
      draftUrl: `${explicitOrigin}${prefixedPath}`,
    }
  }
  const host = String(req.get?.('host') || '').trim()
  const protocol = req.protocol || 'https'
  return {
    draftPath: prefixedPath,
    draftUrl: host ? `${protocol}://${host}${prefixedPath}` : prefixedPath,
  }
}

async function searchCustomersForCompose(user, keyword) {
  await ensureCustomerColumns()
  const salesScope = buildSalesCustomerScope(user, 'c')
  const rows = await query(
    `SELECT c.id, c.name, c.name_key, c.former_names, c.code, c.address, c.contact_name, c.contact_phone, c.salesperson,
            c.latitude, c.longitude, c.map_provider, c.map_poi_id, c.map_poi_name, c.map_address, c.remark,
            COALESCE(soc.service_order_count, 0) AS service_order_count,
            COALESCE(es.engineer_order_count, 0) AS engineer_order_count,
            es.last_used_at AS engineer_last_used_at
     FROM customers c
     LEFT JOIN (
       SELECT customer_id, COUNT(*) AS service_order_count
       FROM service_orders
       WHERE status <> 'cancelled'
       GROUP BY customer_id
     ) soc ON soc.customer_id = c.id
     LEFT JOIN (
       SELECT so.customer_id, COUNT(*) AS engineer_order_count, MAX(COALESCE(so.submitted_at, so.created_at)) AS last_used_at
       FROM service_orders so
       WHERE so.status <> 'cancelled'
         AND (
           so.assigned_engineer_id = :engineerId
           OR EXISTS (
             SELECT 1
             FROM service_order_engineers soe
             WHERE soe.service_order_id = so.id AND soe.engineer_id = :engineerId
           )
         )
       GROUP BY so.customer_id
     ) es ON es.customer_id = c.id
     WHERE NOT (c.name = :internalCustomerName OR c.name_key = :internalCustomerNameKey)
       ${salesScope.sql}
     ORDER BY COALESCE(es.engineer_order_count, 0) DESC, es.last_used_at DESC, COALESCE(soc.service_order_count, 0) DESC, c.id DESC`,
    {
      engineerId: user.id,
      internalCustomerName: INTERNAL_CUSTOMER_NAME,
      internalCustomerNameKey: INTERNAL_CUSTOMER_NAME_KEY,
      ...salesScope.params,
    },
  )

  const exactMatches = rows.filter((row) => customerMatchesTextKeyword(row, keyword))
  if (exactMatches.length) {
    return { matchMode: 'exact', rows: exactMatches }
  }
  const pinyinMatches = rows.filter((row) => customerMatchesPinyinKeyword(row, keyword))
  if (pinyinMatches.length) {
    return { matchMode: 'pinyin', rows: pinyinMatches }
  }
  return { matchMode: 'none', rows: [] }
}

async function loadCustomerById(user, customerId) {
  const salesScope = buildSalesCustomerScope(user, 'c')
  const rows = await query(
    `SELECT c.id, c.name, c.name_key, c.code, c.address, c.contact_name, c.contact_phone, c.salesperson,
            c.latitude, c.longitude, c.map_provider, c.map_poi_id, c.map_poi_name, c.map_address, c.remark
     FROM customers c
     WHERE c.id = :customerId
       ${salesScope.sql}
     LIMIT 1`,
    { customerId: Number(customerId), ...salesScope.params },
  )
  return rows[0] || null
}

async function loadCustomerContacts(customerId, engineerId) {
  const rows = await query(
    `SELECT cc.id, cc.name, cc.phone, cc.use_count, cc.last_used_at,
            COALESCE(ccu.use_count, 0) AS engineer_use_count,
            ccu.last_used_at AS engineer_last_used_at
     FROM customer_contacts cc
     LEFT JOIN customer_contact_usage ccu
       ON ccu.customer_contact_id = cc.id AND ccu.engineer_id = :engineerId
     WHERE cc.customer_id = :customerId
     ORDER BY ccu.last_used_at DESC, COALESCE(ccu.use_count, 0) DESC, cc.use_count DESC, cc.last_used_at DESC, cc.id ASC`,
    { customerId: Number(customerId), engineerId: Number(engineerId) },
  )
  return rows.map((row) => ({
    id: row.id,
    name: row.name,
    phone: normalizePhoneNumber(row.phone) || row.phone || '',
    useCount: Number(row.use_count || 0),
    engineerUseCount: Number(row.engineer_use_count || 0),
    engineerLastUsedAt: row.engineer_last_used_at || null,
  }))
}

async function loadCustomerDevices(customerId) {
  const rows = await query(
    `SELECT id, name, model, pn, serial_no, location, remark
     FROM devices
     WHERE customer_id = :customerId
     ORDER BY id DESC
     LIMIT 30`,
    { customerId: Number(customerId) },
  )
  return rows.map((row) => ({
    id: row.id,
    name: row.name || '',
    model: row.model || '',
    pn: row.pn || '',
    serialNo: row.serial_no || '',
    location: row.location || '',
    remark: row.remark || '',
  }))
}

async function findReusableCustomerSignature(user, customerId, contactName) {
  const params = { customerId: Number(customerId) }
  const signerMatchRank = contactName
    ? `CASE WHEN TRIM(sr.customer_name) = :contactName AND sig_file.owner_id = sr.service_order_id THEN 0
            WHEN TRIM(sr.customer_name) = :contactName THEN 1 ELSE 2 END,`
    : ''
  if (contactName) params.contactName = contactName

  let engineerScopeSql = ''
  if (ENGINEER_SCOPED_ROLES.has(user.role)) {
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

  const rows = await query(
    `SELECT sr.customer_signature_file_id AS file_id, sr.customer_name AS signer_name
     FROM service_reports sr
     JOIN service_orders so ON so.id = sr.service_order_id
     LEFT JOIN files sig_file ON sig_file.id = sr.customer_signature_file_id
     WHERE sr.customer_signature_file_id IS NOT NULL
       AND so.customer_id = :customerId${engineerScopeSql}
     ORDER BY ${signerMatchRank} COALESCE(sig_file.created_at, sr.updated_at, sr.created_at) DESC, sr.id DESC
     LIMIT 1`,
    params,
  )
  if (!rows[0]?.file_id) {
    return { matched: false, fileId: null, signerName: '' }
  }
  return {
    matched: true,
    fileId: Number(rows[0].file_id),
    signerName: String(rows[0].signer_name || '').trim(),
  }
}

async function loadExistingDraftPayload(engineerId, draftKey) {
  if (!draftKey) return null
  const rows = await query(
    `SELECT id, draft_key, payload_json
     FROM self_report_drafts
     WHERE engineer_id = :engineerId
       AND draft_scope = 'create'
       AND service_order_id = 0
       AND draft_key = :draftKey
     LIMIT 1`,
    { engineerId, draftKey },
  )
  if (!rows[0]) return null
  try {
    const parsed = JSON.parse(rows[0].payload_json)
    return parsed && typeof parsed === 'object' ? parsed : null
  } catch {
    return null
  }
}

function formatCandidate(row) {
  return {
    id: row.id,
    name: row.name,
    address: row.address || '',
    contactName: row.contact_name || '',
    contactPhone: normalizePhoneNumber(row.contact_phone) || row.contact_phone || '',
    serviceOrderCount: Number(row.service_order_count || 0),
    engineerServiceOrderCount: Number(row.engineer_order_count || 0),
    engineerLastServicedAt: row.engineer_last_used_at || null,
  }
}

async function composeSelfReportDraft(req, res) {
  const body = req.body || {}
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    throw badRequest('请求体必须为 JSON 对象')
  }

  await ensureSelfReportDraftsTable()
  const inputDraftKey = normalizeDraftKey(body.draftKey || body.draftId)
  const existingPayload = inputDraftKey ? await loadExistingDraftPayload(req.user.id, inputDraftKey) : null
  if (inputDraftKey && !existingPayload) {
    throw notFound('指定的草稿不存在或不属于当前账号')
  }

  const rawMode = body.serviceMode !== undefined
    ? String(body.serviceMode || '').trim()
    : (existingPayload?.serviceMode || 'onsite')
  if (!VALID_MODES.has(rawMode)) {
    throw badRequest(`serviceMode 无效：${rawMode}，允许值：onsite, remote, office`)
  }
  const serviceMode = rawMode

  const basePayload = {
    ...defaultFormPayload(serviceMode, req.user.id),
    ...(existingPayload && existingPayload.serviceMode === serviceMode ? existingPayload : {}),
    serviceMode,
  }

  const normalizedModules = normalizeModulesInput(serviceMode, body.serviceModules)
  if (normalizedModules !== undefined) {
    basePayload.serviceModules = normalizedModules
  }
  basePayload.serviceType = deriveServiceType(
    serviceMode,
    basePayload.serviceModules,
    body.serviceType !== undefined ? body.serviceType : (existingPayload ? basePayload.serviceType : undefined),
  )
  basePayload.timesheetCategory = deriveTimesheetCategory(
    serviceMode,
    basePayload.serviceModules,
    body.timesheetCategory !== undefined ? body.timesheetCategory : (existingPayload ? basePayload.timesheetCategory : undefined),
  )

  if (body.priority !== undefined) {
    const priority = String(body.priority || '').trim() || 'normal'
    if (!VALID_PRIORITIES.has(priority)) {
      throw badRequest(`priority 无效：${priority}，允许值：${[...VALID_PRIORITIES].join(', ')}`)
    }
    basePayload.priority = priority
  }
  if (body.result !== undefined) {
    const result = String(body.result || '').trim()
    if (result && !VALID_RESULTS.has(result)) {
      throw badRequest(`result 无效：${result}，允许值：${[...VALID_RESULTS].join(', ')}`)
    }
    basePayload.result = result
  }
  if (body.resultDescription !== undefined) {
    basePayload.resultDescription = String(body.resultDescription || '').trim()
  }
  if (body.issueDescription !== undefined) {
    basePayload.issueDescription = String(body.issueDescription || '').trim()
  }
  if (body.workContent !== undefined) {
    basePayload.workContent = String(body.workContent || '').trim()
  }
  if (body.customerSignatureMode !== undefined) {
    const sigMode = String(body.customerSignatureMode || '').trim() || 'onsite'
    if (!VALID_SIGNATURE_MODES.has(sigMode)) {
      throw badRequest(`customerSignatureMode 无效：${sigMode}，允许值：onsite, electronic`)
    }
    basePayload.customerSignatureMode = sigMode
  }

  const nextDepartureAt = normalizeDateTimeInput(body.departureAt, '出发时间')
  const nextActualStartAt = normalizeDateTimeInput(body.actualStartAt, serviceMode === 'onsite' ? '到达时间' : '开始时间')
  const nextActualEndAt = normalizeDateTimeInput(body.actualEndAt, serviceMode === 'onsite' ? '完成时间' : '结束时间')
  const nextReturnAt = normalizeDateTimeInput(body.returnAt, '返回时间')
  if (nextDepartureAt !== undefined) basePayload.departureAt = nextDepartureAt
  if (nextActualStartAt !== undefined) basePayload.actualStartAt = nextActualStartAt
  if (nextActualEndAt !== undefined) basePayload.actualEndAt = nextActualEndAt
  if (nextReturnAt !== undefined) basePayload.returnAt = nextReturnAt
  validateChronology(basePayload)

  const normalizedParts = normalizePartsInput(body.parts)
  if (normalizedParts !== undefined) {
    basePayload.parts = normalizedParts
  }
  const normalizedInstallDevices = normalizeDeviceRowsInput(body.installDevices, { prefix: 'install', fieldName: 'installDevices' })
  if (normalizedInstallDevices !== undefined) {
    basePayload.installDevices = normalizedInstallDevices
  }
  const normalizedTargetDevices = normalizeDeviceRowsInput(body.targetDevices, { prefix: 'target', fieldName: 'targetDevices' })
  if (normalizedTargetDevices !== undefined) {
    basePayload.targetDevices = normalizedTargetDevices
    basePayload.targetDeviceIds = normalizedTargetDevices
      .filter((row) => row.inputMode === 'existing' && row.deviceId)
      .map((row) => String(row.deviceId))
  }
  if (Array.isArray(body.engineerIds) && body.engineerIds.length) {
    const ids = [...new Set(body.engineerIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))].map(String)
    if (ids.length) basePayload.engineerIds = ids
  }

  // 解析客户：精确 customerId 优先；若仅传 customerKeyword 则走精确+拼音兜底，重名或同音命中均先返回候选确认。
  // office 模式客户为可选：若显式传了 customerId/customerKeyword（如给某客户写方案）也一并解析绑定。
  let resolvedCustomer = null
  const requestedCustomerId = Number(body.customerId || 0) || (body.customerKeyword ? 0 : Number(basePayload.customerId || 0))
  const customerKeyword = String(body.customerKeyword || '').trim()

  if (serviceMode !== 'office' || requestedCustomerId > 0 || customerKeyword) {
    if (requestedCustomerId > 0) {
      resolvedCustomer = await loadCustomerById(req.user, requestedCustomerId)
      if (!resolvedCustomer) {
        throw notFound(`未找到客户（id=${requestedCustomerId}）或无权访问`)
      }
    } else if (customerKeyword) {
      const search = await searchCustomersForCompose(req.user, customerKeyword)
      if (search.rows.length === 0) {
        res.json({
          status: 'needs_confirmation',
          reason: 'customer_not_found',
          matchMode: 'none',
          keyword: customerKeyword,
          message: `未找到与「${customerKeyword}」匹配的客户，请确认客户名称后重试`,
          candidates: [],
        })
        return
      }
      if (search.rows.length > 1 || search.matchMode === 'pinyin') {
        const candidates = search.rows.slice(0, 10).map(formatCandidate)
        res.json({
          status: 'needs_confirmation',
          reason: search.matchMode === 'pinyin' ? 'customer_pinyin_confirm' : 'customer_ambiguous',
          matchMode: search.matchMode,
          keyword: customerKeyword,
          message: search.matchMode === 'pinyin'
            ? `未精确匹配「${customerKeyword}」，按拼音找到 ${candidates.length} 个相近客户，请向用户确认具体 customerId 后再保存草稿`
            : `「${customerKeyword}」匹配到 ${candidates.length} 个客户，请向用户确认具体 customerId 后再保存草稿`,
          candidates,
        })
        return
      }
      resolvedCustomer = search.rows[0]
    }
  }

  let contacts = []
  let customerDevices = []
  let reusedCustomerSignature = { matched: false, fileId: null, signerName: '' }
  const warnings = []

  if (resolvedCustomer) {
    basePayload.customerId = String(resolvedCustomer.id)
    basePayload.customerName = resolvedCustomer.name || ''
    basePayload.customerAddress = body.customerAddress !== undefined
      ? String(body.customerAddress || '').trim()
      : (resolvedCustomer.address || basePayload.customerAddress || '')
    basePayload.customerLatitude = resolvedCustomer.latitude !== null && resolvedCustomer.latitude !== undefined
      ? String(resolvedCustomer.latitude)
      : ''
    basePayload.customerLongitude = resolvedCustomer.longitude !== null && resolvedCustomer.longitude !== undefined
      ? String(resolvedCustomer.longitude)
      : ''
    basePayload.customerMapProvider = resolvedCustomer.map_provider || ''
    basePayload.customerMapPoiId = resolvedCustomer.map_poi_id || ''
    basePayload.customerMapPoiName = resolvedCustomer.map_poi_name || ''
    basePayload.customerMapAddress = resolvedCustomer.map_address || ''

    ;[contacts, customerDevices] = await Promise.all([
      loadCustomerContacts(resolvedCustomer.id, req.user.id),
      loadCustomerDevices(resolvedCustomer.id),
    ])

    const topContact = contacts[0] || null
    if (body.contactName !== undefined) {
      const explicitName = String(body.contactName || '').trim()
      basePayload.contactName = explicitName
      const matchedContact = contacts.find((c) => c.name === explicitName)
      if (body.contactPhone !== undefined) {
        basePayload.contactPhone = normalizePhoneNumber(body.contactPhone) || String(body.contactPhone || '').trim()
      } else if (matchedContact?.phone) {
        basePayload.contactPhone = matchedContact.phone
      }
    } else if (!basePayload.contactName) {
      basePayload.contactName = topContact?.name || resolvedCustomer.contact_name || ''
      basePayload.contactPhone = topContact?.phone || normalizePhoneNumber(resolvedCustomer.contact_phone) || resolvedCustomer.contact_phone || ''
    }

    if (body.contactPhone !== undefined) {
      basePayload.contactPhone = normalizePhoneNumber(body.contactPhone) || String(body.contactPhone || '').trim()
    } else if (!basePayload.contactPhone) {
      basePayload.contactPhone = topContact?.phone || normalizePhoneNumber(resolvedCustomer.contact_phone) || resolvedCustomer.contact_phone || ''
    }

    if (body.customerConfirmName !== undefined) {
      basePayload.customerConfirmName = String(body.customerConfirmName || '').trim()
    } else if (!basePayload.customerConfirmName && basePayload.contactName) {
      basePayload.customerConfirmName = basePayload.contactName
    }

    if (body.targetDeviceIds !== undefined) {
      if (!Array.isArray(body.targetDeviceIds)) {
        throw badRequest('targetDeviceIds 必须为设备 ID 数组')
      }
      const deviceMap = new Map(customerDevices.map((d) => [Number(d.id), d]))
      const normalizedIds = [...new Set(body.targetDeviceIds.map((id) => Number(id)).filter((id) => Number.isInteger(id) && id > 0))]
      const foreignIds = normalizedIds.filter((id) => !deviceMap.has(id))
      if (foreignIds.length) {
        throw badRequest(`设备 ID 不属于当前客户：${foreignIds.join(', ')}`)
      }
      basePayload.targetDeviceIds = normalizedIds.map(String)
      basePayload.targetDevices = normalizedIds.map((id, idx) => {
        const device = deviceMap.get(id)
        return {
          id: `target-${Date.now()}-${idx}`,
          inputMode: 'existing',
          deviceId: String(device.id),
          model: device.model,
          pn: device.pn,
          serialNo: device.serialNo,
          remark: device.remark,
        }
      })
      if (normalizedIds[0]) {
        const primary = deviceMap.get(normalizedIds[0])
        basePayload.deviceId = String(primary.id)
        basePayload.deviceName = primary.name
        basePayload.deviceModel = primary.model
        basePayload.devicePn = primary.pn
        basePayload.deviceSerialNo = primary.serialNo
        basePayload.deviceRemark = primary.remark
      }
    }

    if (Array.isArray(basePayload.installDevices) && basePayload.installDevices.length) {
      const deviceMap = new Map(customerDevices.map((d) => [Number(d.id), d]))
      const foreignInstallIds = basePayload.installDevices
        .filter((d) => d.inputMode === 'existing' && Number(d.deviceId || 0) > 0)
        .map((d) => Number(d.deviceId))
        .filter((id) => !deviceMap.has(id))
      if (foreignInstallIds.length) {
        throw badRequest(`安装设备 ID 不属于当前客户：${[...new Set(foreignInstallIds)].join(', ')}`)
      }
      basePayload.installDevices = basePayload.installDevices.map((d) => {
        if (d.inputMode === 'existing' && Number(d.deviceId || 0) > 0) {
          const matched = deviceMap.get(Number(d.deviceId))
          return matched
            ? { ...d, deviceId: String(matched.id), model: d.model || matched.model, pn: d.pn || matched.pn, serialNo: d.serialNo || matched.serialNo }
            : d
        }
        return d
      })
    }

    if (Array.isArray(basePayload.targetDevices) && basePayload.targetDevices.length && body.targetDeviceIds === undefined) {
      const deviceMap = new Map(customerDevices.map((d) => [Number(d.id), d]))
      const foreignTargetIds = basePayload.targetDevices
        .filter((d) => d.inputMode === 'existing' && Number(d.deviceId || 0) > 0)
        .map((d) => Number(d.deviceId))
        .filter((id) => !deviceMap.has(id))
      if (foreignTargetIds.length) {
        throw badRequest(`目标设备 ID 不属于当前客户：${[...new Set(foreignTargetIds)].join(', ')}`)
      }
      basePayload.targetDevices = basePayload.targetDevices.map((d) => {
        if (d.inputMode === 'existing' && Number(d.deviceId || 0) > 0) {
          const matched = deviceMap.get(Number(d.deviceId))
          return matched
            ? { ...d, deviceId: String(matched.id), model: d.model || matched.model, pn: d.pn || matched.pn, serialNo: d.serialNo || matched.serialNo }
            : d
        }
        return d
      })
    }

    if (Array.isArray(basePayload.parts) && basePayload.parts.length) {
      const deviceIds = new Set(customerDevices.map((d) => Number(d.id)))
      const foreignPartDeviceIds = basePayload.parts
        .filter((part) => part.deviceInputMode !== 'new' && Number(part.deviceId || 0) > 0)
        .map((part) => Number(part.deviceId))
        .filter((id) => !deviceIds.has(id))
      if (foreignPartDeviceIds.length) {
        throw badRequest(`备件关联设备 ID 不属于当前客户：${[...new Set(foreignPartDeviceIds)].join(', ')}`)
      }
    }

    if (serviceMode === 'onsite' && body.reuseCustomerSignature !== false && !basePayload.customerSignatureFileId) {
      reusedCustomerSignature = await findReusableCustomerSignature(req.user, resolvedCustomer.id, basePayload.customerConfirmName || basePayload.contactName)
      if (reusedCustomerSignature.matched) {
        basePayload.customerSignatureFileId = String(reusedCustomerSignature.fileId)
      } else if (basePayload.customerSignatureMode !== 'electronic') {
        warnings.push('该客户暂无可复用的本人历史签名，提交前需现场签字或改用电子签字链接')
      }
    }
  } else if (body.contactName !== undefined) {
    basePayload.contactName = String(body.contactName || '').trim()
  }

  if (serviceMode === 'onsite' && !basePayload.departureAt) {
    warnings.push('未填写出发时间（departureAt），可按需补充')
  }
  if (serviceMode === 'onsite' && !basePayload.returnAt) {
    warnings.push('未填写返回时间（returnAt），可按需补充')
  }
  if (basePayload.serviceModules.includes('replacement') && (!basePayload.parts || !basePayload.parts.length)) {
    warnings.push('已勾选备件更换模块，请补充备件明细（parts：partName、partNo、quantity、unit 及关联设备 deviceId）')
  }
  const modulesSupportTargetDevice = basePayload.serviceModules.includes('repair')
    || (serviceMode === 'office' && basePayload.serviceModules.includes('office_materials'))
  if (
    serviceMode !== 'office'
    && modulesSupportTargetDevice
    && !basePayload.serviceModules.includes('replacement')
    && customerDevices.length > 0
    && (!basePayload.targetDeviceIds || !basePayload.targetDeviceIds.length)
  ) {
    warnings.push(`该客户档案下有 ${customerDevices.length} 台已登记设备，如涉及具体设备可从 customerDevices 中选择关联`)
  }

  const draftKey = inputDraftKey || crypto.randomUUID()
  const clientUpdatedAt = new Date().toISOString()

  let savedRow = null
  await transaction(async (connection) => {
    await ensureSelfReportDraftsTable(connection)
    await connection.execute(
      `INSERT INTO self_report_drafts (engineer_id, draft_scope, service_order_id, draft_key, payload_json, client_updated_at)
       VALUES (:engineerId, 'create', 0, :draftKey, :payloadJson, :clientUpdatedAt)
       ON DUPLICATE KEY UPDATE
         payload_json = VALUES(payload_json),
         client_updated_at = VALUES(client_updated_at),
         updated_at = CURRENT_TIMESTAMP`,
      {
        engineerId: req.user.id,
        draftKey,
        payloadJson: JSON.stringify(basePayload),
        clientUpdatedAt,
      },
    )
    const [rows] = await connection.execute(
      `SELECT id, engineer_id, draft_scope, service_order_id, draft_key, payload_json, client_updated_at, created_at, updated_at
       FROM self_report_drafts
       WHERE engineer_id = :engineerId
         AND draft_scope = 'create'
         AND service_order_id = 0
         AND draft_key = :draftKey
       LIMIT 1`,
      { engineerId: req.user.id, draftKey },
    )
    savedRow = rows[0] || null
  })

  const missingFields = computeMissingFields(basePayload)
  const { draftPath, draftUrl } = buildDraftDeepLink(req, { mode: serviceMode, draftKey })

  res.json({
    status: 'saved',
    draftId: savedRow?.id || null,
    draftKey,
    draftPath,
    draftUrl,
    readyForSubmit: missingFields.length === 0,
    missingFields,
    warnings,
    customer: resolvedCustomer
      ? {
          id: resolvedCustomer.id,
          name: resolvedCustomer.name,
          address: basePayload.customerAddress,
          contacts,
        }
      : null,
    customerDevices,
    reusedCustomerSignature,
    item: {
      id: savedRow?.id || null,
      draftKey,
      scope: 'create',
      serviceOrderId: null,
      payload: basePayload,
      clientUpdatedAt: savedRow?.client_updated_at || clientUpdatedAt,
      createdAt: savedRow?.created_at || null,
      updatedAt: savedRow?.updated_at || null,
    },
  })
}

module.exports = {
  composeSelfReportDraft,
  normalizeDateTimeInput,
  validateChronology,
  normalizeModulesInput,
  deriveServiceType,
  deriveTimesheetCategory,
  computeMissingFields,
  buildDraftDeepLink,
}
