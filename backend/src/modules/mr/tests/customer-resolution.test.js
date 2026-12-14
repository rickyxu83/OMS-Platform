const assert = require('assert')
const { resolveSubmissionCustomer, _test } = require('../customer-resolution')

function fakeConnection(responses) {
  const calls = []
  return {
    calls,
    async execute(sql, params = {}) {
      calls.push({ sql, params })
      const response = responses.shift()
      assert(response, `unexpected SQL: ${sql}`)
      if (response.match) assert(sql.includes(response.match), `expected SQL containing ${response.match}`)
      return response.value
    },
  }
}

async function run() {
  // 1. 已有 customerId 直接返回
  {
    const connection = fakeConnection([])
    const order = { id: 10, customerId: 3, customerName: '现有客户' }
    assert.equal(await resolveSubmissionCustomer(connection, order, {}), order)
    assert.equal(connection.calls.length, 0)
  }

  // 2. 精确 name_key 命中，直接关联
  {
    const connection = fakeConnection([
      { match: 'FROM customers WHERE name_key', value: [[{ id: 7, name: '测试客户', salesperson: null }], []] },
      { match: 'UPDATE mr_orders', value: [{ affectedRows: 1 }, []] },
    ])
    const order = { id: 11, customerId: null, customerName: ' 测试客户 ' }
    await resolveSubmissionCustomer(connection, order, {})
    assert.equal(order.customerId, 7)
    assert.equal(order.customerName, '测试客户')
    assert.equal(connection.calls[0].params.nameKey, '测试客户')
  }

  // 3. 无精确命中且无相似老客户：按现流程自动建档
  {
    const connection = fakeConnection([
      { match: 'FROM customers WHERE name_key', value: [[], []] },
      { match: 'FROM customers c', value: [[{ id: 1, name: '京隆科技(苏州)有限公司', name_key: '京隆科技苏州有限公司', former_names: null, code: 'TS-CUST-0001', salesperson: '王俊斌', address: '苏州' }], []] },
      { match: 'MAX(', value: [[{ max_no: 9 }], []] },
      { match: 'INSERT INTO customers', value: [{ insertId: 12 }, []] },
      { match: 'UPDATE mr_orders', value: [{ affectedRows: 1 }, []] },
    ])
    const order = { id: 12, customerId: null, customerName: '新客户（上海）' }
    await resolveSubmissionCustomer(connection, order, {})
    assert.equal(order.customerId, 12)
    assert.equal(connection.calls[3].params.code, 'TS-CUST-0010')
    assert.equal(connection.calls[3].params.nameKey, '新客户上海')
  }

  // 4. 命中高相似老客户（有限公司 -> 股份有限公司）：不建档，抛 409 CUSTOMER_RENAME_CONFIRM_REQUIRED
  {
    const connection = fakeConnection([
      { match: 'FROM customers WHERE name_key', value: [[], []] },
      {
        match: 'FROM customers c',
        value: [[
          {
            id: 1,
            name: '京隆科技(苏州)有限公司',
            name_key: '京隆科技苏州有限公司',
            former_names: JSON.stringify(['京隆科技']),
            code: 'TS-CUST-0001',
            salesperson: '王俊斌',
            address: '方洲路183号',
          },
        ], []],
      },
      {
        match: 'service_order_count',
        value: [[{ service_order_count: 15, mr_order_count: 20, device_count: 8 }], []],
      },
    ])
    const order = { id: 13, customerId: null, customerName: '京隆科技(苏州)股份有限公司' }
    let thrown = null
    try {
      await resolveSubmissionCustomer(connection, order, { role: 'admin' })
    } catch (err) {
      thrown = err
    }
    assert(thrown, 'should throw 409 confirm error')
    assert.equal(thrown.status, 409)
    assert.equal(thrown.details?.code, 'CUSTOMER_RENAME_CONFIRM_REQUIRED')
    assert.equal(thrown.details?.inputName, '京隆科技(苏州)股份有限公司')
    assert.equal(thrown.details?.candidates?.length, 1)
    assert.equal(thrown.details.candidates[0].id, 1)
    assert.equal(thrown.details.candidates[0].serviceOrderCount, 15)
    assert.equal(thrown.details.candidates[0].mrOrderCount, 20)
    assert.equal(thrown.details.candidates[0].deviceCount, 8)
    assert.equal(order.customerId, null)
  }

  // 5. 用户选择「老客户更名」：保留原 id、改名+更新 name_key+记入曾用名+同步偏好快照，不改历史单
  {
    const connection = fakeConnection([
      {
        match: 'FOR UPDATE',
        value: [[{
          id: 1,
          name: '京隆科技(苏州)有限公司',
          name_key: '京隆科技苏州有限公司',
          former_names: JSON.stringify(['京隆科技']),
          salesperson: '王俊斌',
        }], []],
      },
      { match: 'AND id <> :id', value: [[], []] },
      { match: 'UPDATE customers', value: [{ affectedRows: 1 }, []] },
      {
        match: 'FROM mr_sales_customer_prefs',
        value: [[{ id: 19, snapshot: JSON.stringify({ customerName: '京隆科技(苏州)有限公司', deliveryLocation: '方洲路183号' }) }], []],
      },
      { match: 'UPDATE mr_sales_customer_prefs', value: [{ affectedRows: 1 }, []] },
      { match: 'UPDATE mr_orders', value: [{ affectedRows: 1 }, []] },
    ])
    const order = { id: 14, customerId: null, customerName: '京隆科技(苏州)股份有限公司' }
    await resolveSubmissionCustomer(connection, order, { role: 'admin' }, { action: 'rename', targetCustomerId: 1 })
    assert.equal(order.customerId, 1)
    assert.equal(order.customerName, '京隆科技(苏州)股份有限公司')
    const updateCust = connection.calls.find((c) => c.sql.includes('UPDATE customers'))
    assert.equal(updateCust.params.name, '京隆科技(苏州)股份有限公司')
    assert.equal(updateCust.params.nameKey, '京隆科技苏州股份有限公司')
    assert.deepEqual(JSON.parse(updateCust.params.formerNames), ['京隆科技', '京隆科技(苏州)有限公司'])
    const updatePref = connection.calls.find((c) => c.sql.includes('UPDATE mr_sales_customer_prefs'))
    assert.equal(JSON.parse(updatePref.params.snapshot).customerName, '京隆科技(苏州)股份有限公司')
  }

  // 6. 用户选择「新客户」：跳过相似检测直接新建档案
  {
    const connection = fakeConnection([
      { match: 'FROM customers WHERE name_key', value: [[], []] },
      { match: 'MAX(', value: [[{ max_no: 91 }], []] },
      { match: 'INSERT INTO customers', value: [{ insertId: 105 }, []] },
      { match: 'UPDATE mr_orders', value: [{ affectedRows: 1 }, []] },
    ])
    const order = { id: 15, customerId: null, customerName: '京隆科技(苏州)股份有限公司' }
    await resolveSubmissionCustomer(connection, order, { role: 'admin' }, { action: 'create_new' })
    assert.equal(order.customerId, 105)
    assert.equal(connection.calls[2].params.code, 'TS-CUST-0092')
  }

  // 7. 曾用名命中检测与不同地区不误判
  assert.ok(_test.classifySimilarCustomer(
    { name: '京隆科技(苏州)股份有限公司', name_key: '京隆科技苏州股份有限公司', former_names: JSON.stringify(['京隆科技(苏州)有限公司']) },
    '京隆科技苏州有限公司',
    '京隆科技苏州',
  ))
  assert.equal(_test.classifySimilarCustomer(
    { name: '常熟精元电脑有限公司', name_key: '常熟精元电脑有限公司', former_names: null },
    '江苏精元电脑有限公司',
    '江苏精元电脑',
  ), null)

  console.log('mr customer resolution OK')
}

run().catch((error) => {
  console.error(error)
  process.exitCode = 1
})
