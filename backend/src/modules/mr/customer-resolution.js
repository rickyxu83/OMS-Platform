const {
  nextCustomerCode,
  parseFormerNames,
  appendFormerNames,
  formerNamesJson,
} = require('../customers')
const { INTERNAL_CUSTOMER_NAME, INTERNAL_CUSTOMER_NAME_KEY } = require('../customers/internal')
const { assertSalesCanAccessSalesperson, buildSalesCustomerScope } = require('../../permissions/sales-scope')
const { customerCoreKey, customerNameKey } = require('../../utils/chinese')
const { HttpError, badRequest, forbidden, notFound } = require('../../utils/http-error')

async function findCustomer(connection, nameKey) {
  const [rows] = await connection.execute(
    'SELECT id, name, salesperson FROM customers WHERE name_key = :nameKey LIMIT 1',
    { nameKey },
  )
  return rows[0] || null
}

function classifySimilarCustomer(row, targetNameKey, targetCoreKey) {
  const rowNameKey = row.name_key || customerNameKey(row.name)
  if (rowNameKey && rowNameKey === targetNameKey) return null
  const rowCoreKey = customerCoreKey(row.name)
  if (targetCoreKey && targetCoreKey.length >= 2 && rowCoreKey && rowCoreKey === targetCoreKey) {
    return '名称主体一致（仅组织后缀不同）'
  }
  const formerNames = parseFormerNames(row.former_names)
  for (const alias of formerNames) {
    const aliasNameKey = customerNameKey(alias)
    const aliasCoreKey = customerCoreKey(alias)
    if (aliasNameKey && aliasNameKey === targetNameKey) {
      return `命中曾用名「${alias}」`
    }
    if (targetCoreKey && targetCoreKey.length >= 2 && aliasCoreKey && aliasCoreKey === targetCoreKey) {
      return `与曾用名「${alias}」高度相似`
    }
  }
  return null
}

async function findSimilarCustomers(connection, { name, nameKey, user }) {
  const coreKey = customerCoreKey(name)
  if (!nameKey && (!coreKey || coreKey.length < 2)) return []
  const salesScope = buildSalesCustomerScope(user, 'c')
  const [rows] = await connection.execute(
    `SELECT c.id, c.name, c.name_key, c.former_names, c.code, c.salesperson, c.address
     FROM customers c
     WHERE NOT (c.name = :internalCustomerName OR c.name_key = :internalCustomerNameKey)
       ${salesScope.sql}
     ORDER BY c.id ASC`,
    {
      internalCustomerName: INTERNAL_CUSTOMER_NAME,
      internalCustomerNameKey: INTERNAL_CUSTOMER_NAME_KEY,
      ...salesScope.params,
    },
  )

  const matched = []
  for (const row of rows || []) {
    const reason = classifySimilarCustomer(row, nameKey, coreKey)
    if (!reason) continue
    matched.push({ row, reason })
  }
  if (!matched.length) return []

  const top = matched.slice(0, 5)
  const candidates = []
  for (const { row, reason } of top) {
    const [countRows] = await connection.execute(
      `SELECT
         (SELECT COUNT(*) FROM service_orders WHERE customer_id = :customerId) AS service_order_count,
         (SELECT COUNT(*) FROM mr_orders WHERE customer_id = :customerId) AS mr_order_count,
         (SELECT COUNT(*) FROM devices WHERE customer_id = :customerId) AS device_count`,
      { customerId: row.id },
    )
    const counts = countRows[0] || {}
    candidates.push({
      id: Number(row.id),
      name: row.name,
      code: row.code || null,
      salesperson: row.salesperson || null,
      address: row.address || null,
      formerNames: parseFormerNames(row.former_names),
      serviceOrderCount: Number(counts.service_order_count || 0),
      mrOrderCount: Number(counts.mr_order_count || 0),
      deviceCount: Number(counts.device_count || 0),
      matchReason: reason,
    })
  }

  candidates.sort((a, b) => (
    (b.serviceOrderCount + b.mrOrderCount + b.deviceCount) - (a.serviceOrderCount + a.mrOrderCount + a.deviceCount)
    || a.id - b.id
  ))
  return candidates
}

async function renameExistingCustomer(connection, { targetCustomerId, newName, newNameKey, user }) {
  const id = Number(targetCustomerId)
  if (!Number.isInteger(id) || id <= 0) {
    throw badRequest('请选择要更名的老客户')
  }
  const [rows] = await connection.execute(
    `SELECT id, name, name_key, former_names, salesperson
     FROM customers
     WHERE id = :id
     LIMIT 1
     FOR UPDATE`,
    { id },
  )
  const target = rows[0]
  if (!target) {
    throw notFound('要更名的客户档案不存在')
  }
  assertSalesCanAccessSalesperson(target.salesperson, user, forbidden)

  const [dupRows] = await connection.execute(
    'SELECT id, name FROM customers WHERE name_key = :nameKey AND id <> :id LIMIT 1',
    { nameKey: newNameKey, id },
  )
  if (dupRows[0]) {
    throw badRequest(`客户名称「${newName}」已存在（${dupRows[0].name}），请直接选择该客户或改用合并功能`)
  }

  const nextFormerNames = appendFormerNames(target.former_names, [target.name], newName)
  await connection.execute(
    `UPDATE customers
     SET name = :name,
         name_key = :nameKey,
         former_names = :formerNames
     WHERE id = :id`,
    {
      id,
      name: newName,
      nameKey: newNameKey,
      formerNames: formerNamesJson(nextFormerNames),
    },
  )

  // 同步更新销售偏好快照中的 customerName（如有），历史 MR 单/工单快照名保持不变
  const [prefRows] = await connection.execute(
    `SELECT id, snapshot
     FROM mr_sales_customer_prefs
     WHERE customer_id = :customerId
     FOR UPDATE`,
    { customerId: id },
  )
  for (const pref of prefRows || []) {
    let parsed
    try {
      parsed = typeof pref.snapshot === 'string' ? JSON.parse(pref.snapshot) : pref.snapshot
    } catch {
      continue
    }
    if (!parsed || typeof parsed !== 'object') continue
    if (Object.prototype.hasOwnProperty.call(parsed, 'customerName') && parsed.customerName !== newName) {
      parsed.customerName = newName
      await connection.execute(
        'UPDATE mr_sales_customer_prefs SET snapshot = :snapshot WHERE id = :id',
        { id: pref.id, snapshot: JSON.stringify(parsed) },
      )
    }
  }

  return { id, name: newName, salesperson: target.salesperson }
}

async function resolveSubmissionCustomer(connection, order, user, customerResolution = null) {
  if (order.customerId) return order

  const name = String(order.customerName || '').trim()
  if (!name) return order

  const nameKey = customerNameKey(name)
  const action = String(customerResolution?.action || '').trim()
  if (action && !['rename', 'create_new'].includes(action)) {
    throw badRequest('客户确认操作无效')
  }

  let customer = null

  if (action === 'rename') {
    customer = await renameExistingCustomer(connection, {
      targetCustomerId: customerResolution?.targetCustomerId,
      newName: name,
      newNameKey: nameKey,
      user,
    })
  } else {
    customer = await findCustomer(connection, nameKey)
    if (customer) {
      assertSalesCanAccessSalesperson(customer.salesperson, user, forbidden)
    } else {
      if (action !== 'create_new') {
        const candidates = await findSimilarCustomers(connection, { name, nameKey, user })
        if (candidates.length) {
          throw new HttpError(409, '检测到相似的已有客户，请确认是老客户更名还是新建客户', {
            code: 'CUSTOMER_RENAME_CONFIRM_REQUIRED',
            inputName: name,
            candidates,
          })
        }
      }

      const code = await nextCustomerCode(connection)
      const salesperson = ['sales', 'sales_supervisor'].includes(user?.role)
        ? user.real_name || user.realName || user.username || null
        : null
      try {
        const [result] = await connection.execute(
          `INSERT INTO customers (name, name_key, code, salesperson)
           VALUES (:name, :nameKey, :code, :salesperson)`,
          { name, nameKey, code, salesperson },
        )
        customer = { id: result.insertId, name, salesperson }
      } catch (error) {
        if (error?.code !== 'ER_DUP_ENTRY') throw error
        customer = await findCustomer(connection, nameKey)
        if (!customer) throw error
        assertSalesCanAccessSalesperson(customer.salesperson, user, forbidden)
      }
    }
  }

  order.customerId = Number(customer.id)
  order.customerName = customer.name
  await connection.execute(
    `UPDATE mr_orders
     SET customer_id = :customerId, customer_name = :customerName
     WHERE id = :id`,
    { id: order.id, customerId: order.customerId, customerName: order.customerName },
  )
  return order
}

module.exports = {
  resolveSubmissionCustomer,
  _test: {
    classifySimilarCustomer,
  },
}
