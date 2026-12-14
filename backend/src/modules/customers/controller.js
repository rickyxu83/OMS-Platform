const fs = require('fs')
const { query, transaction } = require('../../config/db')
const { badRequest, forbidden, notFound } = require('../../utils/http-error')
const { customerNameKey, toSimplified, toTraditional } = require('../../utils/chinese')
const {
  hasChinese,
  pinyinSyllables,
  parseFormerNames,
  customerMatchesTextKeyword,
  customerMatchesPinyinKeyword,
} = require('../../utils/pinyin-search')
const { normalizePhoneNumber } = require('../../utils/phone')
const {
  assertSalesCanAccessSalesperson,
  assertSalesCanUseSalesperson,
  buildSalesCustomerScope,
} = require('../../permissions/sales-scope')
const { deleteSalesNotificationsForOrderIds } = require('../../services/sales-notifications')
const { deleteInstallSupervisorNotificationsForOrderIds } = require('../../services/install-supervisor-notifications')
const { INTERNAL_CUSTOMER_NAME, INTERNAL_CUSTOMER_NAME_KEY } = require('./internal')
const { ensureTables: ensureMrTables } = require('../mr/lib/tables')

const CUSTOMER_LEVELS = new Set(['key', 'normal', 'potential', 'vip'])
const CUSTOMER_FORCE_DELETE_ROLES = new Set(['admin', 'dispatcher', 'operations_director', 'engineering_supervisor', 'sales_supervisor', 'sales'])
const SALES_DELIVERY_ADDRESS_ROLES = new Set(['admin', 'assistant', 'operations_director', 'sales_supervisor', 'sales'])
let ensureCustomerColumnsPromise = null
let ensureCustomerContactEmailColumnPromise = null
let ensureCustomerProfileTablesPromise = null

function deviceDisplaySql(alias = 'd') {
  return `COALESCE(NULLIF(CONCAT_WS(' / ', NULLIF(${alias}.model, ''), NULLIF(${alias}.serial_no, '')), ''), NULLIF(${alias}.name, ''), '-')`
}

function customerMatchesKeyword(row, keyword) {
  return customerMatchesTextKeyword(row, keyword)
}

function normalizeFormerNames(raw, currentName = '') {
  const currentKey = customerNameKey(currentName)
  return parseFormerNames(raw).filter((item) => {
    const key = customerNameKey(item)
    return !currentKey || !key || key !== currentKey
  })
}

function appendFormerNames(existingRaw, additions = [], currentName = '') {
  const existing = parseFormerNames(existingRaw)
  const extra = Array.isArray(additions) ? additions : [additions]
  return normalizeFormerNames([...existing, ...extra], currentName)
}

function formerNamesJson(list) {
  return list.length ? JSON.stringify(list) : null
}

async function ensureCustomerColumns() {
  if (!ensureCustomerColumnsPromise) {
    ensureCustomerColumnsPromise = (async () => {
      const rows = await query(
        `SELECT COLUMN_NAME AS column_name
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'customers'
           AND COLUMN_NAME IN ('level', 'sales_delivery_address', 'former_names')`,
      )
      const columns = new Set(rows.map((row) => row.column_name))
      if (!columns.has('level')) {
        await query(
          `ALTER TABLE customers
           ADD COLUMN level ENUM('key', 'normal', 'potential', 'vip') NOT NULL DEFAULT 'normal'
           AFTER salesperson`,
        )
      }
      if (!columns.has('sales_delivery_address')) {
        await query(
          `ALTER TABLE customers
           ADD COLUMN sales_delivery_address VARCHAR(255) NULL
           AFTER address`,
        )
      }
      if (!columns.has('former_names')) {
        try {
          await query(
            `ALTER TABLE customers
             ADD COLUMN former_names JSON NULL
             AFTER name_key`,
          )
        } catch (error) {
          if (error?.code !== 'ER_DUP_FIELDNAME') throw error
        }
      }
    })().catch((error) => {
      ensureCustomerColumnsPromise = null
      throw error
    })
  }
  return ensureCustomerColumnsPromise
}

function canAccessSalesDeliveryAddress(user) {
  return SALES_DELIVERY_ADDRESS_ROLES.has(String(user?.role || ''))
}

function salesDeliveryAddressInput(req, fallback = null) {
  if (!canAccessSalesDeliveryAddress(req.user) || !Object.prototype.hasOwnProperty.call(req.body || {}, 'salesDeliveryAddress')) return fallback
  const input = req.body.salesDeliveryAddress
  if (input !== null && typeof input !== 'string') throw badRequest('销售交付地址格式不正确')
  const value = String(input || '').trim()
  if (value.length > 255) throw badRequest('销售交付地址不能超过 255 个字符')
  return value || null
}

async function ensureCustomerContactEmailColumn() {
  if (!ensureCustomerContactEmailColumnPromise) {
    ensureCustomerContactEmailColumnPromise = (async () => {
      const rows = await query(
        `SELECT COUNT(*) AS total
         FROM information_schema.COLUMNS
         WHERE TABLE_SCHEMA = DATABASE()
           AND TABLE_NAME = 'customer_contacts'
           AND COLUMN_NAME = 'email'`,
      )
      if (Number(rows[0]?.total || 0) === 0) {
        try {
          await query('ALTER TABLE customer_contacts ADD COLUMN email VARCHAR(255) NULL AFTER phone')
        } catch (error) {
          if (error?.code !== 'ER_DUP_FIELDNAME') throw error
        }
      }
    })()
  }
  return ensureCustomerContactEmailColumnPromise
}

// customer_profiles 由 customer-profiles 服务惰性建表，但客户列表 JOIN 了它，
// 必须在使用前确保存在（生产曾因表未建导致列表 500、首页地图无数据，2026-11-05）
async function ensureCustomerProfileTables() {
  if (!ensureCustomerProfileTablesPromise) {
    ensureCustomerProfileTablesPromise = (async () => {
      const { ensureTables } = require('../../services/customer-profiles')
      await ensureTables()
    })().catch((error) => {
      ensureCustomerProfileTablesPromise = null // 失败允许下次重试
      throw error
    })
  }
  return ensureCustomerProfileTablesPromise
}
function normalizeCustomerLevel(level) {
  return CUSTOMER_LEVELS.has(level) ? level : 'normal'
}

function normalizeContactEmail(value) {
  const email = String(value || '').trim()
  if (!email) return null
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw badRequest('联系人邮箱格式不正确')
  return email
}

function contactPayload(row) {
  return {
    id: row.id,
    customerId: row.customer_id,
    name: row.name,
    phone: normalizePhoneNumber(row.phone) || row.phone,
    email: row.email || null,
    useCount: row.use_count,
    lastUsedAt: row.last_used_at,
    engineerUseCount: Number(row.engineer_use_count || 0),
    engineerLastUsedAt: row.engineer_last_used_at,
  }
}

function firstVisibleCharacter(value) {
  return String(value || '').trim().charAt(0)
}

function normalizeAsciiSortText(value) {
  return String(value || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
}

function toMps2Syllable(syllable) {
  let text = String(syllable || '').toLowerCase()
  const syllabicInitials = {
    zhi: 'jr',
    chi: 'chr',
    shi: 'shr',
    ri: 'r',
    zi: 'tz',
    ci: 'ts',
    si: 's',
  }
  if (syllabicInitials[text]) return syllabicInitials[text]

  const replacements = [
    ['zh', 'jr'],
    ['ch', 'chr'],
    ['sh', 'shr'],
    ['q', 'ch'],
    ['x', 'sh'],
    ['z', 'tz'],
    ['c', 'ts'],
  ]
  for (const [source, target] of replacements) {
    if (text.startsWith(source)) {
      text = `${target}${text.slice(source.length)}`
      break
    }
  }
  return text
    .replace(/ao/g, 'au')
    .replace(/iong/g, 'yung')
    .replace(/ong/g, 'ung')
}

function customerSortPayload(name, locale = 'zh-CN') {
  const text = String(name || '').trim()
  const first = firstVisibleCharacter(text)
  if (!text) return { sortInitial: '#', sortKey: '#|' }
  if (/^[A-Za-z]$/u.test(first)) {
    const initial = first.toUpperCase()
    return { sortInitial: initial, sortKey: `${initial}|${normalizeAsciiSortText(text)}` }
  }
  if (!hasChinese(first)) {
    return { sortInitial: '#', sortKey: `#|${normalizeAsciiSortText(text)}` }
  }

  const syllables = pinyinSyllables(text)
  if (!syllables.length) return { sortInitial: '#', sortKey: `#|${normalizeAsciiSortText(text)}` }
  const romanized = locale === 'zh-TW' ? syllables.map(toMps2Syllable) : syllables
  const firstInitial = (romanized[0] || '').charAt(0).toUpperCase()
  const sortInitial = /^[A-Z]$/u.test(firstInitial) ? firstInitial : '#'
  return { sortInitial, sortKey: `${sortInitial}|${romanized.join(' ')}|${normalizeAsciiSortText(text)}` }
}

function normalizeSortLocale(value) {
  return value === 'zh-TW' ? 'zh-TW' : 'zh-CN'
}

function customerPayload(row, contacts = [], sortLocale = 'zh-CN', includeSalesDeliveryAddress = false) {
  const sort = customerSortPayload(row.name, sortLocale)
  return {
    id: row.id,
    name: row.name,
    nameKey: row.name_key,
    formerNames: normalizeFormerNames(row.former_names, row.name),
    code: row.code,
    address: row.address,
    ...(includeSalesDeliveryAddress ? { salesDeliveryAddress: row.sales_delivery_address } : {}),
    contactName: row.contact_name,
    contactPhone: normalizePhoneNumber(row.contact_phone) || row.contact_phone,
    salesperson: row.salesperson,
    level: normalizeCustomerLevel(row.level),
    latitude: row.latitude,
    longitude: row.longitude,
    mapProvider: row.map_provider,
    mapPoiId: row.map_poi_id,
    mapPoiName: row.map_poi_name,
    mapAddress: row.map_address,
    serviceOrderCount: Number(row.service_order_count || 0),
    ...(row.engineer_order_count !== undefined
      ? {
          engineerServiceOrderCount: Number(row.engineer_order_count || 0),
          engineerLastServicedAt: row.engineer_last_used_at || null,
        }
      : {}),
    // 客户资讯标记：有天眼查资料的客户（前端列表加角标）
    profileFetchedAt: row.profile_fetched_at || null,
    profileIndustry: row.profile_industry || null,
    profileChangedFields: typeof row.profile_changed_fields === 'string' ? JSON.parse(row.profile_changed_fields) : (row.profile_changed_fields || []),
    sortInitial: sort.sortInitial,
    sortKey: sort.sortKey,
    sortLocale,
    contacts,
    remark: row.remark,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function normalizeContactName(value) {
  return String(value || '').trim()
}

function normalizeContactPhone(value) {
  const normalized = normalizePhoneNumber(value)
  return normalized || (value ? String(value).trim() : null)
}

async function syncServiceOrderContactSnapshot(connection, customerId, previousContact, nextContact) {
  const oldName = normalizeContactName(previousContact?.name)
  const newName = normalizeContactName(nextContact?.name)
  if (!oldName || !newName) return

  const oldPhone = normalizeContactPhone(previousContact?.phone)
  const newPhone = normalizeContactPhone(nextContact?.phone)
  if (oldName === newName && oldPhone === newPhone) return

  await connection.execute(
    `UPDATE service_orders
     SET contact_name = :newName,
         contact_phone = :newPhone,
         updated_at = CURRENT_TIMESTAMP
     WHERE customer_id = :customerId
       AND TRIM(contact_name) = :oldName`,
    {
      customerId,
      oldName,
      newName,
      newPhone,
    },
  )
}

async function loadContacts(customerIds, engineerId = null) {
  if (!customerIds.length) return new Map()

  const params = customerIds.reduce((values, id, index) => {
    values[`customerId${index}`] = id
    return values
  }, { engineerId: Number(engineerId || 0) || null })
  const rows = await query(
    `SELECT cc.id, cc.customer_id, cc.name, cc.phone, cc.email, cc.use_count, cc.last_used_at,
            COALESCE(ccu.use_count, 0) AS engineer_use_count,
            ccu.last_used_at AS engineer_last_used_at
     FROM customer_contacts cc
     LEFT JOIN customer_contact_usage ccu
       ON ccu.customer_contact_id = cc.id AND ccu.engineer_id = :engineerId
     WHERE cc.customer_id IN (${customerIds.map((_, index) => `:customerId${index}`).join(',')})
     ORDER BY cc.customer_id ASC, engineer_last_used_at DESC, engineer_use_count DESC, cc.use_count DESC, cc.last_used_at DESC, cc.id DESC`,
    params,
  )

  return rows.reduce((groups, row) => {
    if (!groups.has(row.customer_id)) groups.set(row.customer_id, [])
    groups.get(row.customer_id).push(contactPayload(row))
    return groups
  }, new Map())
}

async function cleanupDuplicateContacts(customerIds) {
  if (!customerIds.length) return
  const params = customerIds.reduce((values, id, index) => {
    values[`customerId${index}`] = id
    return values
  }, {})
  const rows = await query(
    `SELECT id, customer_id, name, use_count
     FROM customer_contacts
     WHERE customer_id IN (${customerIds.map((_, index) => `:customerId${index}`).join(',')})
     ORDER BY customer_id ASC, name ASC, last_used_at DESC, id DESC`,
    params,
  )
  const grouped = rows.reduce((groups, row) => {
    const key = `${row.customer_id}:${row.name}`
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(row)
    return groups
  }, new Map())
  const duplicateGroups = [...grouped.values()].filter((group) => group.length > 1)
  if (!duplicateGroups.length) return

  await transaction(async (connection) => {
    for (const group of duplicateGroups) {
      const [keeper, ...duplicates] = group
      const duplicateUseCount = duplicates.reduce((total, row) => total + Number(row.use_count || 0), 0)
      await connection.execute(
        `UPDATE customer_contacts
         SET use_count = use_count + :duplicateUseCount,
             updated_at = CURRENT_TIMESTAMP
         WHERE id = :id`,
        { id: keeper.id, duplicateUseCount },
      )
      await mergeDuplicateContacts(
        connection,
        keeper.id,
        duplicates.map((row) => row.id),
      )
    }
  })
}

async function recordContact(connection, customerId, name, phone = null) {
  if (!name) return
  const normalizedPhone = normalizePhoneNumber(phone)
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
       SET phone = :phone,
           use_count = use_count + :duplicateUseCount + 1,
           last_used_at = CURRENT_TIMESTAMP,
           updated_at = CURRENT_TIMESTAMP
      WHERE id = :id`,
      { id: keeper.id, phone: normalizedPhone || null, duplicateUseCount },
    )
    if (duplicateIds.length) {
      await mergeDuplicateContacts(connection, keeper.id, duplicateIds)
    }
    return
  }

  await connection.execute(
    `INSERT INTO customer_contacts (customer_id, name, phone, use_count, last_used_at)
     VALUES (:customerId, :name, :phone, 1, CURRENT_TIMESTAMP)`,
    { customerId, name, phone: normalizedPhone || null },
  )
}

async function mergeDuplicateContacts(connection, keeperId, duplicateIds) {
  if (!duplicateIds.length) return
  const params = duplicateIds.reduce(
    (values, id, index) => {
      values[`duplicateId${index}`] = id
      return values
    },
    { keeperId },
  )
  const placeholders = duplicateIds.map((_, index) => `:duplicateId${index}`).join(',')
  const [emailRows] = await connection.execute(
    `SELECT email FROM customer_contacts
     WHERE id IN (${placeholders}) AND NULLIF(email, '') IS NOT NULL
     ORDER BY id DESC LIMIT 1`,
    params,
  )
  if (emailRows[0]?.email) {
    await connection.execute(
      `UPDATE customer_contacts SET email = COALESCE(NULLIF(email, ''), :email) WHERE id = :keeperId`,
      { keeperId, email: emailRows[0].email },
    )
  }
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
  try {
    await connection.execute(
      `UPDATE mr_orders
       SET customer_contact_id = :keeperId
       WHERE customer_contact_id IN (${placeholders})`,
      params,
    )
  } catch (error) {
    if (error?.code !== 'ER_NO_SUCH_TABLE' && error?.errno !== 1146) throw error
  }
  await connection.execute(`DELETE FROM customer_contact_usage WHERE customer_contact_id IN (${placeholders})`, params)
  await connection.execute(`DELETE FROM customer_contacts WHERE id IN (${placeholders})`, params)
}

async function mergeMrCustomerReferences(connection, { sourceCustomerId, sourceCustomerName, targetCustomerId }) {
  // 1. 已有 customer_id 指向源客户的 MR 单直接迁到目标客户（customer_name 历史快照保持不变）
  await connection.execute(
    'UPDATE mr_orders SET customer_id = :targetCustomerId WHERE customer_id = :sourceCustomerId',
    { targetCustomerId, sourceCustomerId },
  )

  // 2. customer_id 为空但 customer_name 命中源客户名（含简繁/全半角括号归一化）的 MR 单一并补挂到目标客户
  const sourceNameKey = customerNameKey(sourceCustomerName)
  if (sourceNameKey) {
    const [unlinkedOrders] = await connection.execute(
      `SELECT id, customer_name
       FROM mr_orders
       WHERE customer_id IS NULL
         AND NULLIF(TRIM(customer_name), '') IS NOT NULL`,
    )
    const matchedOrderIds = unlinkedOrders
      .filter((row) => customerNameKey(row.customer_name) === sourceNameKey)
      .map((row) => Number(row.id))
      .filter((id) => Number.isInteger(id) && id > 0)
    if (matchedOrderIds.length) {
      const { params, placeholders } = idParams(matchedOrderIds, 'mrId')
      await connection.execute(
        `UPDATE mr_orders
         SET customer_id = :targetCustomerId
         WHERE id IN (${placeholders.join(',')})`,
        { targetCustomerId, ...params },
      )
    }
  }

  // 3. 历史版本快照（mr_versions）中残留的源 customerId 同步指向目标客户，避免已批单据详情加载引用已删 ID 报 404
  const [versionRows] = await connection.execute(
    `SELECT id, snapshot
     FROM mr_versions
     WHERE JSON_EXTRACT(snapshot, '$.customerId') IS NOT NULL
       AND CAST(JSON_UNQUOTE(JSON_EXTRACT(snapshot, '$.customerId')) AS UNSIGNED) = :sourceCustomerId
     FOR UPDATE`,
    { sourceCustomerId },
  )
  for (const row of versionRows) {
    let parsed
    try {
      parsed = typeof row.snapshot === 'string' ? JSON.parse(row.snapshot) : row.snapshot
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object' || Number(parsed.customerId) !== Number(sourceCustomerId)) continue
    parsed.customerId = Number(targetCustomerId)
    await connection.execute(
      'UPDATE mr_versions SET snapshot = :snapshot WHERE id = :id',
      { id: row.id, snapshot: JSON.stringify(parsed) },
    )
  }

  // 4. 业务员常用客户偏好快照（mr_sales_customer_prefs）：同业务员冲突则合并频次并保留较新快照，否则直接改绑
  const [sourcePrefs] = await connection.execute(
    `SELECT id, salesperson_id, snapshot, use_count, last_used_at
     FROM mr_sales_customer_prefs
     WHERE customer_id = :sourceCustomerId
     FOR UPDATE`,
    { sourceCustomerId },
  )
  for (const src of sourcePrefs) {
    const [targetPrefs] = await connection.execute(
      `SELECT id, snapshot, use_count, last_used_at
       FROM mr_sales_customer_prefs
       WHERE salesperson_id = :salespersonId AND customer_id = :targetCustomerId
       LIMIT 1
       FOR UPDATE`,
      { salespersonId: src.salesperson_id, targetCustomerId },
    )
    const dst = targetPrefs[0]
    if (!dst) {
      await connection.execute(
        'UPDATE mr_sales_customer_prefs SET customer_id = :targetCustomerId WHERE id = :id',
        { targetCustomerId, id: src.id },
      )
      continue
    }
    const mergedUseCount = Number(dst.use_count || 0) + Number(src.use_count || 0)
    const srcTime = src.last_used_at ? new Date(String(src.last_used_at).replace(' ', 'T')).getTime() : 0
    const dstTime = dst.last_used_at ? new Date(String(dst.last_used_at).replace(' ', 'T')).getTime() : 0
    const useSrcSnapshot = srcTime >= dstTime
    await connection.execute(
      `UPDATE mr_sales_customer_prefs
       SET use_count = :useCount,
           last_used_at = :lastUsedAt,
           snapshot = :snapshot
       WHERE id = :id`,
      {
        id: dst.id,
        useCount: mergedUseCount,
        lastUsedAt: useSrcSnapshot ? src.last_used_at : dst.last_used_at,
        snapshot: useSrcSnapshot ? src.snapshot : dst.snapshot,
      },
    )
    await connection.execute('DELETE FROM mr_sales_customer_prefs WHERE id = :id', { id: src.id })
  }
}

async function replaceContacts(connection, customerId, contacts = []) {
  const normalized = contacts
    .map((contact) => ({
      id: Number(contact.id || 0) || null,
      name: String(contact.name || '').trim(),
      phone: normalizePhoneNumber(contact.phone) || null,
      email: normalizeContactEmail(contact.email),
    }))
    .filter((contact) => contact.name)

  const seenNames = new Set()
  const deduped = []
  for (const contact of normalized) {
    if (seenNames.has(contact.name)) continue
    seenNames.add(contact.name)
    deduped.push(contact)
  }

  const existingRows = await connection.execute('SELECT id, name, phone, email FROM customer_contacts WHERE customer_id = :customerId', { customerId })
  const existingById = new Map(existingRows[0].map((row) => [Number(row.id), row]))
  const existingIds = new Set(existingRows[0].map((row) => Number(row.id)))
  const keptIds = []

  for (const contact of deduped) {
    if (contact.id && existingIds.has(contact.id)) {
      const previousContact = existingById.get(contact.id)
      const [duplicateRows] = await connection.execute(
        `SELECT id
         FROM customer_contacts
         WHERE customer_id = :customerId AND name = :name AND id <> :id`,
        { id: contact.id, customerId, name: contact.name },
      )
      await mergeDuplicateContacts(
        connection,
        contact.id,
        duplicateRows.map((row) => row.id),
      )
      await connection.execute(
        `UPDATE customer_contacts
         SET name = :name, phone = :phone, email = :email, updated_at = CURRENT_TIMESTAMP
         WHERE id = :id AND customer_id = :customerId`,
        { id: contact.id, customerId, name: contact.name, phone: contact.phone, email: contact.email },
      )
      await syncServiceOrderContactSnapshot(connection, customerId, previousContact, contact)
      keptIds.push(contact.id)
    } else {
      const [sameNameRows] = await connection.execute(
        `SELECT id
         FROM customer_contacts
         WHERE customer_id = :customerId AND name = :name
         ORDER BY last_used_at DESC, id DESC`,
        { customerId, name: contact.name },
      )
      if (sameNameRows[0]) {
        await mergeDuplicateContacts(
          connection,
          sameNameRows[0].id,
          sameNameRows.slice(1).map((row) => row.id),
        )
        await connection.execute(
          `UPDATE customer_contacts
           SET phone = :phone, email = :email, updated_at = CURRENT_TIMESTAMP
           WHERE id = :id`,
          { id: sameNameRows[0].id, phone: contact.phone, email: contact.email },
        )
        keptIds.push(sameNameRows[0].id)
        continue
      }
      const [result] = await connection.execute(
        `INSERT INTO customer_contacts (customer_id, name, phone, email, use_count, last_used_at)
         VALUES (:customerId, :name, :phone, :email, 1, CURRENT_TIMESTAMP)`,
        { customerId, name: contact.name, phone: contact.phone, email: contact.email },
      )
      keptIds.push(result.insertId)
    }
  }

  const deleteIds = [...existingIds].filter((id) => !keptIds.includes(id))
  if (deleteIds.length) {
    const params = deleteIds.reduce((values, id, index) => {
      values[`deleteId${index}`] = id
      return values
    }, {})
    const placeholders = deleteIds.map((_, index) => `:deleteId${index}`).join(',')
    await connection.execute(`DELETE FROM customer_contact_usage WHERE customer_contact_id IN (${placeholders})`, params)
    await connection.execute(`DELETE FROM customer_contacts WHERE id IN (${placeholders})`, params)
  }
}

async function mergeCustomerContacts(connection, sourceCustomerId, targetCustomerId) {
  const [sourceContacts] = await connection.execute(
    `SELECT id, name, phone
     FROM customer_contacts
     WHERE customer_id = :sourceCustomerId
     ORDER BY use_count DESC, last_used_at DESC, id DESC`,
    { sourceCustomerId },
  )

  for (const contact of sourceContacts) {
    const [targetContacts] = await connection.execute(
      `SELECT id
       FROM customer_contacts
       WHERE customer_id = :targetCustomerId AND name = :name AND (phone <=> :phone)
       ORDER BY use_count DESC, last_used_at DESC, id DESC
       LIMIT 1`,
      { targetCustomerId, name: contact.name, phone: contact.phone || null },
    )

    if (targetContacts[0]) {
      await mergeDuplicateContacts(connection, targetContacts[0].id, [contact.id])
      continue
    }

    await connection.execute(
      `UPDATE customer_contacts
       SET customer_id = :targetCustomerId,
           updated_at = CURRENT_TIMESTAMP
       WHERE id = :id`,
      { targetCustomerId, id: contact.id },
    )
  }
}

async function nextCustomerCode(connection) {
  const [rows] = await connection.execute(
    `SELECT MAX(CAST(SUBSTRING(code, 9) AS UNSIGNED)) AS max_no
     FROM customers
     WHERE code LIKE 'TS-CUST-%'
     FOR UPDATE`,
    // issue #8：锁定读串行化并发客户编码生成（当前读,能看到最新已提交行）
  )
  const nextNo = Number(rows[0]?.max_no || 0) + 1
  return `TS-CUST-${String(nextNo).padStart(4, '0')}`
}

function duplicateCustomerError(error) {
  if (error?.code !== 'ER_DUP_ENTRY') return null
  const message = String(error.message || '')
  if (message.includes('uk_customers_code')) {
    return badRequest('客户编码已存在，请换一个编码')
  }
  if (message.includes('uk_customers_name_key')) {
    return badRequest('客户名称已存在，系统已按简繁/相似名称合并判断')
  }
  return badRequest('客户资料已存在，请检查客户名称或编码')
}

function idParams(ids, prefix) {
  return ids.reduce(
    (result, id, index) => {
      const key = `${prefix}${index}`
      result.params[key] = id
      result.placeholders.push(`:${key}`)
      return result
    },
    { params: {}, placeholders: [] },
  )
}

async function ensureInspectionScheduleDevicesForPreview() {
  const nameRows = await query(
    `SELECT COUNT(*) AS total
     FROM information_schema.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE()
       AND TABLE_NAME = 'inspection_schedules'
       AND COLUMN_NAME = 'name'`,
  )
  if (Number(nameRows[0]?.total || 0) === 0) {
    await query('ALTER TABLE inspection_schedules ADD COLUMN name VARCHAR(160) NULL AFTER id')
  }
  await query(
    `CREATE TABLE IF NOT EXISTS inspection_schedule_devices (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      schedule_id BIGINT UNSIGNED NOT NULL,
      device_id BIGINT UNSIGNED NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_schedule_device (schedule_id, device_id),
      KEY idx_schedule_devices_device (device_id),
      CONSTRAINT fk_customer_preview_schedule_devices_schedule FOREIGN KEY (schedule_id) REFERENCES inspection_schedules (id) ON DELETE CASCADE,
      CONSTRAINT fk_customer_preview_schedule_devices_device FOREIGN KEY (device_id) REFERENCES devices (id)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
}

function cleanupStorageFiles(filePaths = []) {
  for (const filePath of filePaths) {
    if (filePath) fs.rm(filePath, { force: true }, () => {})
  }
}

async function deleteFileRowsForOrderIds(connection, orderIds) {
  const ids = [...new Set((Array.isArray(orderIds) ? orderIds : [orderIds]).map(Number).filter(Boolean))]
  if (!ids.length) return []
  const { params, placeholders } = idParams(ids, 'fileOrderId')
  const list = placeholders.join(',')
  const [rows] = await connection.execute(
    `SELECT id, storage_path
     FROM files
     WHERE (owner_type = 'service_order' AND owner_id IN (${list}))
        OR (owner_type = 'service_report' AND owner_id IN (${list}))
        OR (
          owner_type = 'signature'
          AND owner_id IN (${list})
          AND NOT EXISTS (
            SELECT 1
            FROM service_reports sr
            WHERE sr.customer_signature_file_id = files.id
              AND sr.service_order_id NOT IN (${list})
          )
        )`,
    params,
  )
  if (!rows.length) return []
  const fileIds = idParams(rows.map((row) => row.id), 'deleteFileId')
  await connection.execute(`DELETE FROM files WHERE id IN (${fileIds.placeholders.join(',')})`, fileIds.params)
  return rows.map((row) => row.storage_path).filter(Boolean)
}

function isForceDeleteRequest(req) {
  return ['1', 'true', 'yes'].includes(String(req.query?.force || '').toLowerCase())
}

async function deleteCustomerContacts(connection, customerId) {
  const [contactRows] = await connection.execute('SELECT id FROM customer_contacts WHERE customer_id = :customerId', { customerId })
  const contactIds = contactRows.map((row) => Number(row.id)).filter(Boolean)
  if (!contactIds.length) return

  const { params, placeholders } = idParams(contactIds, 'contactId')
  await connection.execute(`DELETE FROM customer_contact_usage WHERE customer_contact_id IN (${placeholders.join(',')})`, params)
  await connection.execute(`DELETE FROM customer_contacts WHERE id IN (${placeholders.join(',')})`, params)
}

async function deleteFromOptionalTable(connection, sql, params) {
  try {
    await connection.execute(sql, params)
  } catch (error) {
    if (error?.code !== 'ER_NO_SUCH_TABLE') throw error
  }
}

async function deleteServiceOrders(connection, orderIds) {
  if (!orderIds.length) return []
  const { params, placeholders } = idParams(orderIds, 'orderId')
  const list = placeholders.join(',')

  await connection.execute(`UPDATE devices SET installation_source_service_order_id = NULL WHERE installation_source_service_order_id IN (${list})`, params)
  await connection.execute(`DELETE FROM service_report_work_entries WHERE service_order_id IN (${list})`, params)
  // 这两张子表由 service-orders 模块惰性建表并带外键(REFERENCES service_orders(id)),
  // 强删客户时必须先删,否则触发 FK 1451;表可能尚未建立,ER_NO_SUCH_TABLE 忽略。
  await deleteFromOptionalTable(connection, `DELETE FROM service_order_devices WHERE service_order_id IN (${list})`, params)
  await deleteFromOptionalTable(connection, `DELETE FROM service_order_customer_signature_requests WHERE service_order_id IN (${list})`, params)
  await connection.execute(`DELETE FROM service_parts WHERE service_order_id IN (${list})`, params)
  await connection.execute(`DELETE FROM self_report_drafts WHERE service_order_id IN (${list})`, params)
  await deleteSalesNotificationsForOrderIds(connection, orderIds)
  await deleteInstallSupervisorNotificationsForOrderIds(connection, orderIds)
  const deletedFilePaths = await deleteFileRowsForOrderIds(connection, orderIds)
  await connection.execute(`DELETE FROM service_reports WHERE service_order_id IN (${list})`, params)
  await connection.execute(`DELETE FROM service_order_engineers WHERE service_order_id IN (${list})`, params)
  await connection.execute(`DELETE FROM service_orders WHERE id IN (${list})`, params)
  return deletedFilePaths
}

async function forceDeleteCustomer(connection, customerId) {
  const [deviceRows] = await connection.execute('SELECT id FROM devices WHERE customer_id = :customerId', { customerId })
  const deviceIds = deviceRows.map((row) => Number(row.id)).filter(Boolean)

  let orderRows
  if (deviceIds.length) {
    const deviceIdParams = idParams(deviceIds, 'deviceId')
    orderRows = (await connection.execute(
      `SELECT id
       FROM service_orders
       WHERE customer_id = :customerId OR device_id IN (${deviceIdParams.placeholders.join(',')})`,
      { customerId, ...deviceIdParams.params },
    ))[0]
  } else {
    orderRows = (await connection.execute('SELECT id FROM service_orders WHERE customer_id = :customerId', { customerId }))[0]
  }
  const orderIds = orderRows.map((row) => Number(row.id)).filter(Boolean)

  let deletedFilePaths = []
  if (orderIds.length) {
    const orderIdParams = idParams(orderIds, 'linkedOrderId')
    await connection.execute(`UPDATE service_orders SET device_id = NULL WHERE id IN (${orderIdParams.placeholders.join(',')})`, orderIdParams.params)
    deletedFilePaths = await deleteServiceOrders(connection, orderIds)
  }

  // inspection_schedules 无 device_id 列,设备归属客户,只按 customer_id 删除
  await connection.execute('DELETE FROM inspection_schedules WHERE customer_id = :customerId', { customerId })
  if (deviceIds.length) {
    const deviceIdParams = idParams(deviceIds, 'deleteDeviceId')
    await connection.execute(`DELETE FROM devices WHERE id IN (${deviceIdParams.placeholders.join(',')})`, deviceIdParams.params)
  }

  await deleteCustomerContacts(connection, customerId)
  await connection.execute('DELETE FROM customers WHERE id = :customerId', { customerId })

  return { deviceCount: deviceIds.length, serviceOrderCount: orderIds.length, deletedFilePaths }
}

function relationPreviewPayload({ customer, counts, devices, serviceOrders, inspectionSchedules, contacts }) {
  return {
    customer: {
      id: customer.id,
      name: customer.name,
      code: customer.code,
    },
    counts: {
      devices: Number(counts.device_count || 0),
      serviceOrders: Number(counts.service_order_count || 0),
      inspectionSchedules: Number(counts.inspection_schedule_count || 0),
      contacts: Number(counts.contact_count || 0),
    },
    items: {
      devices: devices.map((row) => ({
        id: row.id,
        name: row.name,
        model: row.model,
        serialNo: row.serial_no,
        maintenanceType: row.maintenance_type,
        maintenanceEnd: row.maintenance_end,
      })),
      serviceOrders: serviceOrders.map((row) => ({
        id: row.id,
        orderNo: row.order_no,
        status: row.status,
        serviceMode: row.service_mode,
        serviceType: row.service_type,
        deviceName: row.device_name,
        engineerName: row.engineer_name || row.target_engineer_name || row.target_engineer_username,
        serviceAt: row.planned_start_at || row.submitted_at || row.created_at,
        createdAt: row.created_at,
      })),
      inspectionSchedules: inspectionSchedules.map((row) => ({
        id: row.id,
        name: row.name,
        cadence: row.cadence,
        active: Boolean(row.active),
        nextRunAnchor: row.next_run_anchor,
        targetEngineerName: row.target_engineer_name || row.target_engineer_username,
        deviceName: row.device_name,
      })),
      contacts: contacts.map((row) => ({
        id: row.id,
        name: row.name,
        phone: normalizePhoneNumber(row.phone) || row.phone,
        email: row.email || null,
        useCount: Number(row.use_count || 0),
      })),
    },
    previewLimit: 8,
  }
}

async function loadCustomerDeletePreview(customerId, user) {
  await ensureCustomerContactEmailColumn()
  await ensureInspectionScheduleDevicesForPreview()
  const customers = await query(
    `SELECT id, name, code, salesperson
     FROM customers
     WHERE id = :customerId
     LIMIT 1`,
    { customerId },
  )
  const customer = customers[0]
  if (!customer) throw notFound('客户不存在')
  assertSalesCanAccessSalesperson(customer.salesperson, user, forbidden)

  const counts = (await query(
    `SELECT
       (SELECT COUNT(*) FROM devices WHERE customer_id = :customerId) AS device_count,
       (SELECT COUNT(DISTINCT so.id)
        FROM service_orders so
        WHERE so.customer_id = :customerId
           OR so.device_id IN (SELECT id FROM devices WHERE customer_id = :customerId)) AS service_order_count,
       (SELECT COUNT(DISTINCT s.id)
        FROM inspection_schedules s
        WHERE s.customer_id = :customerId
           OR EXISTS (
             SELECT 1
             FROM inspection_schedule_devices sd
             JOIN devices d ON d.id = sd.device_id
             WHERE sd.schedule_id = s.id AND d.customer_id = :customerId
           )) AS inspection_schedule_count,
       (SELECT COUNT(*) FROM customer_contacts WHERE customer_id = :customerId) AS contact_count`,
    { customerId },
  ))[0] || {}

  const [devices, serviceOrders, inspectionSchedules, contacts] = await Promise.all([
    query(
      `SELECT id, name, model, serial_no, maintenance_type, maintenance_end
       FROM devices
       WHERE customer_id = :customerId
       ORDER BY updated_at DESC, id DESC
       LIMIT 8`,
      { customerId },
    ),
    query(
      `SELECT DISTINCT so.id, so.order_no, so.status, so.service_mode, so.service_type,
              ${deviceDisplaySql('d')} AS device_name,
              u.real_name AS engineer_name,
              target_u.real_name AS target_engineer_name,
              target_u.username AS target_engineer_username,
              so.planned_start_at, so.submitted_at, so.created_at
       FROM service_orders so
       LEFT JOIN devices d ON d.id = so.device_id
       LEFT JOIN users u ON u.id = so.assigned_engineer_id
       LEFT JOIN users target_u ON target_u.id = so.target_engineer_id
       WHERE so.customer_id = :customerId
          OR so.device_id IN (SELECT id FROM devices WHERE customer_id = :customerId)
       ORDER BY so.created_at DESC, so.id DESC
       LIMIT 8`,
      { customerId },
    ),
    query(
      `SELECT DISTINCT s.id, s.name, s.cadence, s.active, s.next_run_anchor,
              u.real_name AS target_engineer_name,
              u.username AS target_engineer_username,
              ${deviceDisplaySql('d')} AS device_name
       FROM inspection_schedules s
       JOIN users u ON u.id = s.target_engineer_id
       LEFT JOIN devices d ON d.id = (
         SELECT sd.device_id
         FROM inspection_schedule_devices sd
         WHERE sd.schedule_id = s.id
         ORDER BY sd.id ASC
         LIMIT 1
       )
       WHERE s.customer_id = :customerId
          OR EXISTS (
            SELECT 1
            FROM inspection_schedule_devices sd
            JOIN devices linked_d ON linked_d.id = sd.device_id
            WHERE sd.schedule_id = s.id AND linked_d.customer_id = :customerId
          )
       ORDER BY s.active DESC, s.next_run_anchor ASC, s.id DESC
       LIMIT 8`,
      { customerId },
    ),
    query(
      `SELECT id, name, phone, email, use_count
       FROM customer_contacts
       WHERE customer_id = :customerId
       ORDER BY use_count DESC, last_used_at DESC, id DESC
       LIMIT 8`,
      { customerId },
    ),
  ])

  return relationPreviewPayload({ customer, counts, devices, serviceOrders, inspectionSchedules, contacts })
}

async function deletePreview(req, res) {
  const item = await loadCustomerDeletePreview(Number(req.params.id), req.user)
  res.json({ item })
}

async function list(req, res) {
  await ensureCustomerColumns()
  await ensureCustomerContactEmailColumn()
  await ensureCustomerProfileTables()
  const { salesperson = '', mine = '' } = req.query
  const sortLocale = normalizeSortLocale(req.query.sortLocale || req.query.lang)
  const keyword = String(req.query.keyword ?? req.query.q ?? '').trim()
  const rawKeyword = String(req.rawQuery?.keyword ?? req.rawQuery?.q ?? keyword).trim()
  const shouldPostFilterKeyword = Boolean(rawKeyword)
  const sqlKeyword = shouldPostFilterKeyword ? '' : keyword
  const keywordKey = customerNameKey(keyword)
  const normalizedPageSize = Math.min(200, Math.max(1, Number(req.query.pageSize) || 200))
  const limitSql = shouldPostFilterKeyword ? '' : `LIMIT ${normalizedPageSize}`
  const mineQuery = mine === '1' || mine === 'true'
  const mineFirstParam = String(req.query.mineFirst ?? '').trim().toLowerCase()
  const mineFirst = mineFirstParam === '1' || mineFirstParam === 'true' || (req.authType === 'api_token' && mineFirstParam !== '0' && mineFirstParam !== 'false')
  const pinyinFallbackParam = String(req.query.pinyinFallback ?? '').trim().toLowerCase()
  const enablePinyinFallback = pinyinFallbackParam !== '0' && pinyinFallbackParam !== 'false'
  const effectiveEngineerId = mineQuery || mineFirst ? Number(req.user.id) : null
  const engineerCustomerWhere = mineQuery
    ? `AND EXISTS (
          SELECT 1
          FROM service_orders mine_so
          WHERE mine_so.customer_id = c.id
            AND mine_so.status <> 'cancelled'
            AND (
              mine_so.assigned_engineer_id = :effectiveEngineerId
              OR EXISTS (
                SELECT 1
                FROM service_order_engineers mine_soe
                WHERE mine_soe.service_order_id = mine_so.id
                  AND mine_soe.engineer_id = :effectiveEngineerId
              )
            )
        )`
    : ''
  const orderBy = mineFirst && !mineQuery
    ? 'COALESCE(es.engineer_order_count, 0) DESC, es.last_used_at DESC, COALESCE(soc.service_order_count, 0) DESC, c.id DESC'
    : effectiveEngineerId
      ? 'COALESCE(es.last_used_at, c.updated_at, c.created_at) DESC, COALESCE(es.engineer_order_count, 0) DESC, c.id DESC'
      : 'c.id DESC'
  const salesScope = buildSalesCustomerScope(req.user, 'c')
  const rows = await query(
      `SELECT c.id, c.name, c.name_key, c.former_names, c.code, c.address, c.sales_delivery_address, c.contact_name, c.contact_phone, c.salesperson,
            c.level,
            latitude, longitude, map_provider, map_poi_id, map_poi_name, map_address,
            remark, c.created_at, c.updated_at,
            COALESCE(soc.service_order_count, 0) AS service_order_count,
            ${effectiveEngineerId ? 'COALESCE(es.engineer_order_count, 0) AS engineer_order_count, es.last_used_at AS engineer_last_used_at,' : ''}
            cp.fetched_at AS profile_fetched_at,
            cp.industry AS profile_industry,
            cp.changed_fields AS profile_changed_fields
      FROM customers c
      LEFT JOIN (
        SELECT customer_id, COUNT(*) AS service_order_count
        FROM service_orders
        WHERE status <> 'cancelled'
        GROUP BY customer_id
      ) soc ON soc.customer_id = c.id
      LEFT JOIN customer_profiles cp ON cp.customer_id = c.id
      LEFT JOIN (
        SELECT so.customer_id, COUNT(*) AS engineer_order_count, MAX(COALESCE(so.submitted_at, so.created_at)) AS last_used_at
        FROM service_orders so
        WHERE so.status <> 'cancelled'
          AND (
            :effectiveEngineerId IS NULL
            OR so.assigned_engineer_id = :effectiveEngineerId
            OR EXISTS (
              SELECT 1
              FROM service_order_engineers soe
              WHERE soe.service_order_id = so.id
                AND soe.engineer_id = :effectiveEngineerId
            )
          )
        GROUP BY so.customer_id
      ) es ON es.customer_id = c.id
     WHERE (:salesperson = '' OR c.salesperson = :salesperson)
       AND NOT (c.name = :internalCustomerName OR c.name_key = :internalCustomerNameKey)
       ${salesScope.sql}
       ${engineerCustomerWhere}
       AND (
         :keyword = ''
         OR c.name LIKE :likeKeyword
         OR c.name_key LIKE :likeKeywordKey
         OR c.former_names LIKE :likeKeyword
         OR c.code LIKE :likeKeyword
         OR c.contact_name LIKE :likeKeyword
         OR c.contact_phone LIKE :likeKeyword
         OR c.salesperson LIKE :likeKeyword
         OR c.address LIKE :likeKeyword
         OR c.remark LIKE :likeKeyword
         OR c.map_poi_name LIKE :likeKeyword
         OR c.map_address LIKE :likeKeyword
       )
     ORDER BY ${orderBy}
     ${limitSql}`,
    {
      keyword: sqlKeyword,
      salesperson,
      effectiveEngineerId,
      likeKeyword: `%${sqlKeyword}%`,
      likeKeywordKey: `%${shouldPostFilterKeyword ? '' : keywordKey}%`,
      internalCustomerName: INTERNAL_CUSTOMER_NAME,
      internalCustomerNameKey: INTERNAL_CUSTOMER_NAME_KEY,
      ...salesScope.params,
    },
  )

  let matchMode = 'exact'
  let visibleRows = rows
  if (shouldPostFilterKeyword) {
    const exactRows = rows.filter((row) => customerMatchesKeyword(row, rawKeyword))
    if (exactRows.length || !enablePinyinFallback) {
      visibleRows = exactRows.slice(0, normalizedPageSize)
    } else {
      const pinyinRows = rows.filter((row) => customerMatchesPinyinKeyword(row, rawKeyword))
      if (pinyinRows.length) {
        matchMode = 'pinyin'
        visibleRows = pinyinRows.slice(0, normalizedPageSize)
      } else {
        visibleRows = []
      }
    }
  }
  const contactsByCustomer = await loadContacts(visibleRows.map((row) => row.id), req.user.id)
  res.json({
    items: visibleRows.map((row) => customerPayload(row, contactsByCustomer.get(row.id) || [], sortLocale, canAccessSalesDeliveryAddress(req.user))),
    ...(shouldPostFilterKeyword ? { matchMode } : {}),
  })
}

async function create(req, res) {
  await ensureCustomerColumns()
  await ensureCustomerContactEmailColumn()
  const {
    name,
    code,
    formerNames,
    address,
    contactName,
    contactPhone,
    contacts,
    salesperson,
    level,
    latitude,
    longitude,
    mapProvider,
    mapPoiId,
    mapPoiName,
    mapAddress,
    remark,
  } = req.body || {}
  if (!name) {
    throw badRequest('客户名称不能为空')
  }
  assertSalesCanUseSalesperson(salesperson, req.user, forbidden)
  const nameKey = customerNameKey(name)
  const normalizedFormerNames = normalizeFormerNames(formerNames, name)
  const normalizedContactPhone = normalizePhoneNumber(contactPhone)
  const salesDeliveryAddress = salesDeliveryAddressInput(req)

  let result
  try {
    result = await transaction(async (connection) => {
      const [existingRows] = await connection.execute(
        'SELECT id, code, salesperson, sales_delivery_address, contact_name, contact_phone FROM customers WHERE name_key = :nameKey LIMIT 1',
        { nameKey },
      )
      if (existingRows[0]) {
        assertSalesCanAccessSalesperson(existingRows[0].salesperson, req.user, forbidden)
        const effectiveCode = code || existingRows[0].code || (await nextCustomerCode(connection))
        await connection.execute(
          `UPDATE customers
           SET name = :name,
               code = :code,
               address = COALESCE(:address, address),
               sales_delivery_address = COALESCE(:salesDeliveryAddress, sales_delivery_address),
               contact_name = COALESCE(:contactName, contact_name),
               contact_phone = COALESCE(:contactPhone, contact_phone),
               salesperson = COALESCE(:salesperson, salesperson),
               level = :level,
               latitude = COALESCE(:latitude, latitude),
               longitude = COALESCE(:longitude, longitude),
               map_provider = COALESCE(:mapProvider, map_provider),
               map_poi_id = COALESCE(:mapPoiId, map_poi_id),
               map_poi_name = COALESCE(:mapPoiName, map_poi_name),
               map_address = COALESCE(:mapAddress, map_address),
               remark = COALESCE(:remark, remark)
           WHERE id = :id`,
          {
            id: existingRows[0].id,
            name,
            code: effectiveCode,
            address: address || null,
            salesDeliveryAddress,
            contactName: contactName || null,
            contactPhone: normalizedContactPhone || null,
            salesperson: salesperson || null,
            level: normalizeCustomerLevel(level),
            latitude: latitude || null,
            longitude: longitude || null,
            mapProvider: mapProvider || null,
            mapPoiId: mapPoiId || null,
            mapPoiName: mapPoiName || null,
            mapAddress: mapAddress || null,
            remark: remark || null,
          },
        )
        if (Array.isArray(contacts)) {
          await replaceContacts(connection, existingRows[0].id, contacts)
        } else {
          await recordContact(connection, existingRows[0].id, contactName, normalizedContactPhone)
        }
        await syncServiceOrderContactSnapshot(
          connection,
          existingRows[0].id,
          { name: existingRows[0].contact_name, phone: existingRows[0].contact_phone },
          { name: contactName, phone: normalizedContactPhone || contactPhone || null },
        )
        return { insertId: existingRows[0].id }
      }

      const [insertResult] = await connection.execute(
        `INSERT INTO customers (
           name, name_key, former_names, code, address, sales_delivery_address, contact_name, contact_phone, salesperson,
           level,
           latitude, longitude, map_provider, map_poi_id, map_poi_name, map_address, remark
         )
         VALUES (
           :name, :nameKey, :formerNames, :code, :address, :salesDeliveryAddress, :contactName, :contactPhone, :salesperson,
           :level,
           :latitude, :longitude, :mapProvider, :mapPoiId, :mapPoiName, :mapAddress, :remark
         )`,
        {
          name,
          nameKey,
          formerNames: formerNamesJson(normalizedFormerNames),
          code: code || (await nextCustomerCode(connection)),
          address: address || null,
          salesDeliveryAddress,
          contactName: contactName || null,
          contactPhone: normalizedContactPhone || null,
          salesperson: salesperson || null,
          level: normalizeCustomerLevel(level),
          latitude: latitude || null,
          longitude: longitude || null,
          mapProvider: mapProvider || null,
          mapPoiId: mapPoiId || null,
          mapPoiName: mapPoiName || null,
          mapAddress: mapAddress || null,
          remark: remark || null,
        },
      )
      if (Array.isArray(contacts)) {
        await replaceContacts(connection, insertResult.insertId, contacts)
      } else {
        await recordContact(connection, insertResult.insertId, contactName, normalizedContactPhone)
      }
      return insertResult
    })
  } catch (error) {
    throw duplicateCustomerError(error) || error
  }

  res.status(201).json({ id: result.insertId })
}

async function detail(req, res) {
  await ensureCustomerColumns()
  await ensureCustomerContactEmailColumn()
  const rows = await query(
    `SELECT id, name, name_key, former_names, code, address, sales_delivery_address, contact_name, contact_phone, salesperson,
            level,
            latitude, longitude, map_provider, map_poi_id, map_poi_name, map_address,
            remark, created_at, updated_at
     FROM customers
     WHERE id = :id
     LIMIT 1`,
    { id: req.params.id },
  )

  if (!rows[0]) {
    throw notFound('客户不存在')
  }
  assertSalesCanAccessSalesperson(rows[0].salesperson, req.user, forbidden)

  const contactsByCustomer = await loadContacts([rows[0].id], req.user.id)
  res.json({ item: customerPayload(rows[0], contactsByCustomer.get(rows[0].id) || [], 'zh-CN', canAccessSalesDeliveryAddress(req.user)) })
}

async function update(req, res) {
  await ensureCustomerColumns()
  await ensureCustomerContactEmailColumn()
  const {
    name,
    code,
    formerNames,
    address,
    contactName,
    contactPhone,
    contacts,
    salesperson,
    level,
    latitude,
    longitude,
    mapProvider,
    mapPoiId,
    mapPoiName,
    mapAddress,
    remark,
  } = req.body || {}
  const existing = await query(
    'SELECT id, name, name_key, former_names, code, salesperson, sales_delivery_address, contact_name, contact_phone FROM customers WHERE id = :id LIMIT 1',
    { id: req.params.id },
  )
  if (!existing[0]) {
    throw notFound('客户不存在')
  }
  assertSalesCanAccessSalesperson(existing[0].salesperson, req.user, forbidden)
  assertSalesCanUseSalesperson(salesperson, req.user, forbidden)
  const effectiveName = String(name || '').trim() || existing[0].name
  const nameKey = name ? customerNameKey(name) : null
  const renamed = Boolean(name && customerNameKey(name) && customerNameKey(name) !== existing[0].name_key)
  const hasFormerNamesInput = Object.prototype.hasOwnProperty.call(req.body || {}, 'formerNames')
  const baseFormerNames = hasFormerNamesInput ? normalizeFormerNames(formerNames, effectiveName) : parseFormerNames(existing[0].former_names)
  const nextFormerNames = renamed
    ? appendFormerNames(baseFormerNames, [existing[0].name], effectiveName)
    : normalizeFormerNames(baseFormerNames, effectiveName)
  const normalizedContactPhone = normalizePhoneNumber(contactPhone)
  const salesDeliveryAddress = salesDeliveryAddressInput(req, existing[0].sales_delivery_address || null)

  await ensureMrTables()
  try {
    await transaction(async (connection) => {
      await connection.execute(
        `UPDATE customers
         SET name = COALESCE(:name, name),
             name_key = COALESCE(:nameKey, name_key),
             former_names = :formerNames,
             code = :code,
             address = :address,
             sales_delivery_address = :salesDeliveryAddress,
             contact_name = :contactName,
             contact_phone = :contactPhone,
             salesperson = :salesperson,
             level = :level,
             latitude = :latitude,
             longitude = :longitude,
             map_provider = :mapProvider,
             map_poi_id = :mapPoiId,
             map_poi_name = :mapPoiName,
             map_address = :mapAddress,
             remark = :remark
         WHERE id = :id`,
        {
          id: req.params.id,
          name: name || null,
          nameKey,
          formerNames: formerNamesJson(nextFormerNames),
          code: code || existing[0].code || (await nextCustomerCode(connection)),
          address: address || null,
          salesDeliveryAddress,
          contactName: contactName || null,
          contactPhone: normalizedContactPhone || null,
          salesperson: salesperson || null,
          level: normalizeCustomerLevel(level),
          latitude: latitude || null,
          longitude: longitude || null,
          mapProvider: mapProvider || null,
          mapPoiId: mapPoiId || null,
          mapPoiName: mapPoiName || null,
          mapAddress: mapAddress || null,
          remark: remark || null,
        },
      )
      if (Array.isArray(contacts)) {
        await replaceContacts(connection, req.params.id, contacts)
      } else {
        await recordContact(connection, req.params.id, contactName, normalizedContactPhone)
      }
      await syncServiceOrderContactSnapshot(
        connection,
        req.params.id,
        { name: existing[0].contact_name, phone: existing[0].contact_phone },
        { name: contactName, phone: normalizedContactPhone || contactPhone || null },
      )
    })
  } catch (error) {
    throw duplicateCustomerError(error) || error
  }

  // 联系人写维护后收敛历史重复（issue #15）：读路径不再做写库，避免 GET 副作用与并发死锁/惊群
  await cleanupDuplicateContacts([req.params.id])

  res.status(204).end()
}

async function remove(req, res) {
  const forced = isForceDeleteRequest(req)
  if (forced && !CUSTOMER_FORCE_DELETE_ROLES.has(req.user?.role)) {
    throw forbidden('当前账号无权强制删除客户')
  }

  let forceDeleteResult = null
  await transaction(async (connection) => {
    const customerId = Number(req.params.id)
    const [customers] = await connection.execute('SELECT id, salesperson FROM customers WHERE id = :customerId LIMIT 1 FOR UPDATE', { customerId })
    if (!customers[0]) {
      throw notFound('客户不存在')
    }
    assertSalesCanAccessSalesperson(customers[0].salesperson, req.user, forbidden)

    const [relationRows] = await connection.execute(
      `SELECT
         (SELECT COUNT(*) FROM devices WHERE customer_id = :customerId) AS device_count,
         (SELECT COUNT(*) FROM service_orders WHERE customer_id = :customerId) AS service_order_count,
         (SELECT COUNT(*) FROM inspection_schedules WHERE customer_id = :customerId) AS inspection_schedule_count`,
      { customerId },
    )
    const deviceCount = Number(relationRows[0]?.device_count || 0)
    const serviceOrderCount = Number(relationRows[0]?.service_order_count || 0)
    const inspectionScheduleCount = Number(relationRows[0]?.inspection_schedule_count || 0)
    if (deviceCount > 0) {
      if (forced) {
        forceDeleteResult = await forceDeleteCustomer(connection, customerId)
        return
      }
      throw badRequest('该客户下还有关联设备，请先删除或转移设备后再删除客户')
    }
    if (serviceOrderCount > 0) {
      if (forced) {
        forceDeleteResult = await forceDeleteCustomer(connection, customerId)
        return
      }
      throw badRequest('该客户已有服务单关联，请先删除关联的服务单，再删除客户')
    }
    if (inspectionScheduleCount > 0) {
      if (forced) {
        forceDeleteResult = await forceDeleteCustomer(connection, customerId)
        return
      }
      throw badRequest('该客户已有巡检计划关联，请先删除关联的巡检计划，再删除客户')
    }

    await deleteCustomerContacts(connection, customerId)

    await connection.execute('DELETE FROM customers WHERE id = :customerId', { customerId })
  })

  if (forceDeleteResult) {
    cleanupStorageFiles(forceDeleteResult.deletedFilePaths)
    delete forceDeleteResult.deletedFilePaths
    res.json({ deleted: true, forced: true, ...forceDeleteResult })
    return
  }

  res.status(204).end()
}

async function loadMergeSideCounts(customerId, customerName = '') {
  const [counts] = await query(
    `SELECT
       (SELECT COUNT(*) FROM service_orders WHERE customer_id = :customerId) AS service_order_count,
       (SELECT COUNT(*) FROM mr_orders WHERE customer_id = :customerId) AS mr_order_count,
       (SELECT COUNT(*) FROM devices WHERE customer_id = :customerId) AS device_count,
       (SELECT COUNT(*) FROM inspection_schedules WHERE customer_id = :customerId) AS inspection_schedule_count,
       (SELECT COUNT(*) FROM customer_contacts WHERE customer_id = :customerId) AS contact_count`,
    { customerId },
  )
  let unlinkedMrCount = 0
  const nameKey = customerNameKey(customerName)
  if (nameKey) {
    const unlinkedRows = await query(
      `SELECT customer_name
       FROM mr_orders
       WHERE customer_id IS NULL
         AND NULLIF(TRIM(customer_name), '') IS NOT NULL`,
    )
    unlinkedMrCount = unlinkedRows.filter((row) => customerNameKey(row.customer_name) === nameKey).length
  }
  return {
    serviceOrders: Number(counts?.service_order_count || 0),
    mrOrders: Number(counts?.mr_order_count || 0),
    unlinkedMrOrders: unlinkedMrCount,
    devices: Number(counts?.device_count || 0),
    inspectionSchedules: Number(counts?.inspection_schedule_count || 0),
    contacts: Number(counts?.contact_count || 0),
  }
}

async function mergePreview(req, res) {
  await ensureCustomerColumns()
  await ensureMrTables()
  const targetCustomerId = Number(req.params.id)
  const sourceCustomerId = Number(req.query.sourceCustomerId)

  if (!targetCustomerId || !sourceCustomerId) {
    throw badRequest('请选择要合并的客户')
  }
  if (targetCustomerId === sourceCustomerId) {
    throw badRequest('不能合并同一个客户')
  }

  const customers = await query(
    `SELECT id, name, code, address, salesperson, former_names
     FROM customers
     WHERE id = :targetCustomerId OR id = :sourceCustomerId`,
    { targetCustomerId, sourceCustomerId },
  )
  const targetCustomer = customers.find((customer) => Number(customer.id) === targetCustomerId)
  const sourceCustomer = customers.find((customer) => Number(customer.id) === sourceCustomerId)

  if (!targetCustomer || !sourceCustomer) {
    throw notFound('客户不存在')
  }
  assertSalesCanAccessSalesperson(targetCustomer.salesperson, req.user, forbidden)
  assertSalesCanAccessSalesperson(sourceCustomer.salesperson, req.user, forbidden)

  const [sourceCounts, targetCounts] = await Promise.all([
    loadMergeSideCounts(sourceCustomerId, sourceCustomer.name),
    loadMergeSideCounts(targetCustomerId, targetCustomer.name),
  ])

  res.json({
    item: {
      source: {
        id: Number(sourceCustomer.id),
        name: sourceCustomer.name,
        code: sourceCustomer.code || null,
        salesperson: sourceCustomer.salesperson || null,
        address: sourceCustomer.address || null,
        formerNames: normalizeFormerNames(sourceCustomer.former_names, sourceCustomer.name),
        counts: sourceCounts,
      },
      target: {
        id: Number(targetCustomer.id),
        name: targetCustomer.name,
        code: targetCustomer.code || null,
        salesperson: targetCustomer.salesperson || null,
        address: targetCustomer.address || null,
        formerNames: normalizeFormerNames(targetCustomer.former_names, targetCustomer.name),
        counts: targetCounts,
      },
    },
  })
}

async function merge(req, res) {
  await ensureCustomerColumns()
  await ensureCustomerContactEmailColumn()
  const targetCustomerId = Number(req.params.id)
  const sourceCustomerId = Number(req.body?.sourceCustomerId)

  if (!targetCustomerId || !sourceCustomerId) {
    throw badRequest('请选择要合并的客户')
  }
  if (targetCustomerId === sourceCustomerId) {
    throw badRequest('不能合并同一个客户')
  }

  const customers = await query(
    `SELECT id, name, former_names, code, address, sales_delivery_address, contact_name, contact_phone, salesperson,
            level,
            latitude, longitude, map_provider, map_poi_id, map_poi_name, map_address, remark
     FROM customers
     WHERE id = :targetCustomerId OR id = :sourceCustomerId`,
    { targetCustomerId, sourceCustomerId },
  )
  const targetCustomer = customers.find((customer) => Number(customer.id) === targetCustomerId)
  const sourceCustomer = customers.find((customer) => Number(customer.id) === sourceCustomerId)

  if (!targetCustomer || !sourceCustomer) {
    throw notFound('客户不存在')
  }
  assertSalesCanAccessSalesperson(targetCustomer.salesperson, req.user, forbidden)
  assertSalesCanAccessSalesperson(sourceCustomer.salesperson, req.user, forbidden)

  // 提前在事务外确保 MR 表存在，避免事务内 DDL 触发隐式提交
  await ensureMrTables()

  await transaction(async (connection) => {
    await connection.execute('UPDATE service_orders SET customer_id = :targetCustomerId WHERE customer_id = :sourceCustomerId', {
      targetCustomerId,
      sourceCustomerId,
    })
    await connection.execute('UPDATE devices SET customer_id = :targetCustomerId WHERE customer_id = :sourceCustomerId', {
      targetCustomerId,
      sourceCustomerId,
    })
    await mergeMrCustomerReferences(connection, {
      sourceCustomerId,
      sourceCustomerName: sourceCustomer.name,
      targetCustomerId,
    })
    await connection.execute(
      `UPDATE inspection_schedules source_schedule
       JOIN inspection_schedules target_schedule
         ON target_schedule.customer_id = :targetCustomerId
        AND target_schedule.target_engineer_id = source_schedule.target_engineer_id
        AND target_schedule.cadence = source_schedule.cadence
        AND target_schedule.active = 1
       SET source_schedule.active = 0,
           source_schedule.updated_by = COALESCE(:updatedBy, source_schedule.updated_by)
       WHERE source_schedule.customer_id = :sourceCustomerId
         AND source_schedule.active = 1`,
      {
        targetCustomerId,
        sourceCustomerId,
        updatedBy: req.user?.id || null,
      },
    )
    await connection.execute(
      `UPDATE inspection_schedules
       SET customer_id = :targetCustomerId,
           updated_by = COALESCE(:updatedBy, updated_by)
       WHERE customer_id = :sourceCustomerId`,
      {
        targetCustomerId,
        sourceCustomerId,
        updatedBy: req.user?.id || null,
      },
    )
    await recordContact(
      connection,
      sourceCustomerId,
      sourceCustomer.contact_name,
      normalizePhoneNumber(sourceCustomer.contact_phone) || sourceCustomer.contact_phone || null,
    )
    await mergeCustomerContacts(connection, sourceCustomerId, targetCustomerId)

    const aliases = new Set()
    for (const value of [targetCustomer.remark, sourceCustomer.remark]) {
      if (value) aliases.add(value)
    }
    aliases.add(`合并来源：${sourceCustomer.name}${sourceCustomer.code ? `（${sourceCustomer.code}）` : ''}`)
    const mergedFormerNames = appendFormerNames(
      targetCustomer.former_names,
      [sourceCustomer.name, ...parseFormerNames(sourceCustomer.former_names)],
      targetCustomer.name,
    )

    await connection.execute(
      `UPDATE customers
       SET former_names = :formerNames,
           address = COALESCE(NULLIF(address, ''), :address),
           sales_delivery_address = COALESCE(NULLIF(sales_delivery_address, ''), :salesDeliveryAddress),
           salesperson = COALESCE(NULLIF(salesperson, ''), :salesperson),
           level = COALESCE(level, :level),
           latitude = COALESCE(latitude, :latitude),
           longitude = COALESCE(longitude, :longitude),
           map_provider = COALESCE(NULLIF(map_provider, ''), :mapProvider),
           map_poi_id = COALESCE(NULLIF(map_poi_id, ''), :mapPoiId),
           map_poi_name = COALESCE(NULLIF(map_poi_name, ''), :mapPoiName),
           map_address = COALESCE(NULLIF(map_address, ''), :mapAddress),
           remark = :remark
       WHERE id = :targetCustomerId`,
      {
        targetCustomerId,
        formerNames: formerNamesJson(mergedFormerNames),
        address: sourceCustomer.address || null,
        salesDeliveryAddress: sourceCustomer.sales_delivery_address || null,
        salesperson: sourceCustomer.salesperson || null,
        level: normalizeCustomerLevel(sourceCustomer.level),
        latitude: sourceCustomer.latitude || null,
        longitude: sourceCustomer.longitude || null,
        mapProvider: sourceCustomer.map_provider || null,
        mapPoiId: sourceCustomer.map_poi_id || null,
        mapPoiName: sourceCustomer.map_poi_name || null,
        mapAddress: sourceCustomer.map_address || null,
        remark: Array.from(aliases).filter(Boolean).join('\n'),
      },
    )
    await connection.execute('DELETE FROM customers WHERE id = :sourceCustomerId', { sourceCustomerId })
  })

  res.status(204).end()
}

async function devices(req, res) {
  const customerRows = await query('SELECT id, salesperson FROM customers WHERE id = :customerId LIMIT 1', { customerId: req.params.id })
  if (!customerRows[0]) {
    throw notFound('客户不存在')
  }
  assertSalesCanAccessSalesperson(customerRows[0].salesperson, req.user, forbidden)

  const rows = await query(
    `SELECT d.id, d.customer_id, d.name, d.model, d.pn, d.serial_no, d.remark, d.maintenance_type,
            d.maintenance_party_id, mp.name AS maintenance_party_name, mp.phone AS maintenance_party_phone,
            d.maintenance_start, d.maintenance_end, d.installation_source_service_order_id, d.location,
            d.created_at, d.updated_at
     FROM devices d
     LEFT JOIN maintenance_parties mp ON mp.id = d.maintenance_party_id
     WHERE d.customer_id = :customerId
     ORDER BY d.id DESC`,
    { customerId: req.params.id },
  )

  res.json({
    items: rows.map((row) => ({
      id: row.id,
      customerId: row.customer_id,
      name: row.name,
      model: row.model,
      pn: row.pn,
      serialNo: row.serial_no,
      remark: row.remark,
      maintenanceType: row.maintenance_type,
      maintenancePartyId: row.maintenance_party_id,
      maintenancePartyName: row.maintenance_party_name,
      maintenancePartyPhone: row.maintenance_party_phone,
      maintenanceStart: row.maintenance_start,
      maintenanceEnd: row.maintenance_end,
      installationSourceServiceOrderId: row.installation_source_service_order_id,
      location: row.location,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    })),
  })
}

async function createContact(req, res) {
  await ensureCustomerContactEmailColumn()
  const customerId = Number(req.params.id)
  const name = String(req.body?.name || '').trim()
  const phone = normalizePhoneNumber(req.body?.phone) || null
  const email = normalizeContactEmail(req.body?.email)
  if (!customerId || !name) throw badRequest('联系人姓名不能为空')
  const contact = await transaction(async (connection) => {
    const [customers] = await connection.execute('SELECT id FROM customers WHERE id = :id LIMIT 1', { id: customerId })
    if (!customers[0]) throw notFound('客户不存在')
    const [existing] = await connection.execute(
      'SELECT id, name, phone, email FROM customer_contacts WHERE customer_id = :customerId AND name = :name AND (phone <=> :phone) LIMIT 1',
      { customerId, name, phone },
    )
    if (existing[0]) {
      await connection.execute(
        `UPDATE customer_contacts
         SET email = COALESCE(:email, email), use_count = use_count + 1, last_used_at = CURRENT_TIMESTAMP
         WHERE id = :id`,
        { id: existing[0].id, email },
      )
      return { ...existing[0], email: email || existing[0].email || null }
    }
    const [result] = await connection.execute(
      `INSERT INTO customer_contacts (customer_id, name, phone, email, use_count, last_used_at)
       VALUES (:customerId, :name, :phone, :email, 1, CURRENT_TIMESTAMP)`,
      { customerId, name, phone, email },
    )
    return { id: result.insertId, name, phone, email }
  })

  // 联系人写入口收敛历史重复（issue #15）：替代原读路径（list/get 内）的写库清扫
  await cleanupDuplicateContacts([customerId])
  res.status(201).json({ id: contact.id, name: contact.name, phone: contact.phone || null, email: contact.email || null })
}

// 客户动态（新闻/公告）列表：首页卡片用
async function newsList(req, res) {
  const { ensureTables } = require('../../services/customer-news')
  await ensureTables()
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 30))
  const limit = Math.min(50, Math.max(1, Number(req.query.limit) || 20))
  const customerId = Number(req.query.customerId) || null
  const params = { days }
  let where = 'n.published_at >= DATE_SUB(NOW(), INTERVAL :days DAY)'
  if (customerId) {
    where += ' AND n.customer_id = :customerId'
    params.customerId = customerId
  }
  // 按 URL 去重（同篇文章在多个子公司下只显示一次，合并关联客户名）
  const rows = await query(
    `SELECT MIN(n.id) AS id, MIN(n.customer_id) AS customerId,
            GROUP_CONCAT(DISTINCT c.name ORDER BY c.name SEPARATOR '、') AS customerNames,
            MIN(c.name) AS customerName, MIN(c.level) AS customerLevel,
            n.title, n.url, n.source, MIN(n.source_name) AS sourceName,
            MIN(n.summary) AS summary, MAX(n.published_at) AS publishedAt
     FROM customer_news n
     LEFT JOIN customers c ON c.id = n.customer_id
     WHERE ${where}
     GROUP BY COALESCE(n.url, n.title)
     ORDER BY publishedAt DESC, id DESC
     LIMIT ${limit}`,
    params,
  )
  res.json({ items: rows })
}

// 手动触发刷新（管理员/编辑权限）
async function newsRefresh(req, res) {
  const { refreshCustomerNews } = require('../../services/customer-news')
  const result = await refreshCustomerNews()
  res.json(result)
}

// 客户资讯详情
async function profileDetail(req, res) {
  const { getProfile } = require('../../services/customer-profiles')
  const profile = await getProfile(Number(req.params.id))
  res.json({ profile })
}

// 刷新客户资讯
// body: { mode?: 'risk' | 'full' } —— risk 只刷风险总览（1 次调用），full 工商+简介+风险（3 次调用）
async function profileRefresh(req, res) {
  const { getTycToken } = require('../../services/tyc-mcp')
  const { refreshCustomerProfile } = require('../../services/customer-profiles')
  const token = await getTycToken()
  if (!token) return res.status(400).json({ error: { message: '天眼查 API token 未配置（系统设置 → news.tianyanchaToken）' } })
  const mode = req.body?.mode === 'risk' ? 'risk' : 'full'
  try {
    const profile = await refreshCustomerProfile(Number(req.params.id), token, { mode })
    res.json({ ok: true, mode, profile })
  } catch (err) {
    const msg = err.message || '刷新失败'
    // 免费额度每日 10 次：额度用完 / 权益不足单独成 429/403，前端据此禁用按钮
    if (/quota|额度/.test(msg)) return res.status(429).json({ error: { message: '天眼查今日免费额度已用完，明日 0 点重置', code: 'quota_exhausted' } })
    if (/VIP|权益|entitlement/i.test(msg)) return res.status(403).json({ error: { message: '该接口需要天眼查 VIP 权益', code: 'insufficient_entitlement' } })
    res.status(500).json({ error: { message: msg } })
  }
}

module.exports = {
  list,
  create,
  detail,
  update,
  deletePreview,
  mergePreview,
  remove,
  merge,
  devices,
  nextCustomerCode,
  ensureCustomerColumns,
  parseFormerNames,
  normalizeFormerNames,
  appendFormerNames,
  formerNamesJson,
  createContact,
  newsList,
  newsRefresh,
  profileDetail,
  profileRefresh,
  _test: {
    canAccessSalesDeliveryAddress,
    customerPayload,
    salesDeliveryAddressInput,
    mergeDuplicateContacts,
    mergeMrCustomerReferences,
    normalizeFormerNames,
    appendFormerNames,
  },
}
