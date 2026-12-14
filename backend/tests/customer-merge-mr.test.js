const assert = require('node:assert/strict')
const { _test } = require('../src/modules/customers/controller')
const { customerCoreKey } = require('../src/utils/chinese')
const { customerMatchesTextKeyword, customerMatchesPinyinKeyword } = require('../src/utils/pinyin-search')

async function testMergeMrCustomerReferences() {
  const executed = []
  const fakeConnection = {
    async execute(sql, params) {
      executed.push({ sql: sql.replace(/\s+/g, ' ').trim(), params })
      if (/SELECT id, customer_name FROM mr_orders WHERE customer_id IS NULL/.test(sql.replace(/\s+/g, ' '))) {
        return [[
          { id: 101, customer_name: '京隆科技（苏州）股份有限公司' }, // 全角括号，应命中
          { id: 102, customer_name: '其他无关客户' },
        ]]
      }
      if (/SELECT id, snapshot FROM mr_versions/.test(sql.replace(/\s+/g, ' '))) {
        return [[
          { id: 160, snapshot: JSON.stringify({ customerId: 104, customerName: '京隆科技(苏州)股份有限公司', ctrlNo: 'NBA2600162' }) },
          { id: 161, snapshot: JSON.stringify({ customerId: 999, customerName: 'other' }) },
        ]]
      }
      if (/SELECT id, salesperson_id, snapshot, use_count, last_used_at FROM mr_sales_customer_prefs/.test(sql.replace(/\s+/g, ' '))) {
        return [[
          { id: 166, salesperson_id: 5, snapshot: '{"deliveryLocation":"新地址"}', use_count: 8, last_used_at: '2026-12-08 14:24:15' },
          { id: 167, salesperson_id: 9, snapshot: '{"deliveryLocation":"九号地址"}', use_count: 3, last_used_at: '2026-12-01 10:00:00' },
        ]]
      }
      if (/SELECT id, snapshot, use_count, last_used_at FROM mr_sales_customer_prefs/.test(sql.replace(/\s+/g, ' '))) {
        if (params.salespersonId === 5) {
          return [[{ id: 19, snapshot: '{"deliveryLocation":"旧地址"}', use_count: 44, last_used_at: '2026-11-18 09:55:20' }]]
        }
        return [[]]
      }
      return [{ affectedRows: 1 }]
    },
  }

  await _test.mergeMrCustomerReferences(fakeConnection, {
    sourceCustomerId: 104,
    sourceCustomerName: '京隆科技(苏州)股份有限公司',
    targetCustomerId: 1,
  })

  // 1. 直接按 customer_id 迁移 mr_orders
  assert.ok(
    executed.some((c) => c.sql === 'UPDATE mr_orders SET customer_id = :targetCustomerId WHERE customer_id = :sourceCustomerId'
      && c.params.targetCustomerId === 1 && c.params.sourceCustomerId === 104),
  )

  // 2. customer_id IS NULL 且 customer_name 命中源客户名（含全半角括号差异）仅迁移 101，不误伤 102
  const nullFix = executed.find((c) => c.sql.startsWith('UPDATE mr_orders SET customer_id = :targetCustomerId WHERE id IN'))
  assert.ok(nullFix)
  assert.equal(nullFix.params.targetCustomerId, 1)
  assert.equal(nullFix.params.mrId0, 101)
  assert.equal(nullFix.params.mrId1, undefined)

  // 3. mr_versions 仅更新 customerId=104 的快照（id=160），保留原 customerName 不改写
  const versionUpdates = executed.filter((c) => c.sql === 'UPDATE mr_versions SET snapshot = :snapshot WHERE id = :id')
  assert.equal(versionUpdates.length, 1)
  assert.equal(versionUpdates[0].params.id, 160)
  const updatedSnap = JSON.parse(versionUpdates[0].params.snapshot)
  assert.equal(updatedSnap.customerId, 1)
  assert.equal(updatedSnap.customerName, '京隆科技(苏州)股份有限公司')

  // 4. mr_sales_customer_prefs：业务员 5 合并 use_count=52 并采用更新的 snapshot 且删除 166；业务员 9 无冲突直接改 customer_id=1
  const prefMerge = executed.find((c) => c.sql.startsWith('UPDATE mr_sales_customer_prefs SET use_count = :useCount'))
  assert.ok(prefMerge)
  assert.equal(prefMerge.params.id, 19)
  assert.equal(prefMerge.params.useCount, 52)
  assert.equal(prefMerge.params.lastUsedAt, '2026-12-08 14:24:15')
  assert.equal(prefMerge.params.snapshot, '{"deliveryLocation":"新地址"}')

  const prefDelete = executed.find((c) => c.sql === 'DELETE FROM mr_sales_customer_prefs WHERE id = :id')
  assert.ok(prefDelete && prefDelete.params.id === 166)

  const prefRebind = executed.find((c) => c.sql === 'UPDATE mr_sales_customer_prefs SET customer_id = :targetCustomerId WHERE id = :id')
  assert.ok(prefRebind && prefRebind.params.id === 167 && prefRebind.params.targetCustomerId === 1)
}

async function testMergeDuplicateContactsMigratesMrOrders() {
  const executed = []
  const fakeConnection = {
    async execute(sql, params) {
      executed.push({ sql: sql.replace(/\s+/g, ' ').trim(), params })
      if (/SELECT email FROM customer_contacts/.test(sql)) return [[]]
      if (/SELECT engineer_id/.test(sql)) return [[]]
      return [{ affectedRows: 1 }]
    },
  }
  await _test.mergeDuplicateContacts(fakeConnection, 10, [21, 22])
  const mrContactUpdate = executed.find((c) => c.sql.startsWith('UPDATE mr_orders SET customer_contact_id = :keeperId'))
  assert.ok(mrContactUpdate)
  assert.equal(mrContactUpdate.params.keeperId, 10)
  assert.equal(mrContactUpdate.params.duplicateId0, 21)
  assert.equal(mrContactUpdate.params.duplicateId1, 22)

  // 若 mr_orders 表尚未创建（ER_NO_SUCH_TABLE），应安全跳过不阻断联系人去重
  const noMrConn = {
    async execute(sql) {
      if (/UPDATE mr_orders/.test(sql)) {
        const err = new Error('Table mr_orders does not exist')
        err.code = 'ER_NO_SUCH_TABLE'
        err.errno = 1146
        throw err
      }
      if (/SELECT email FROM customer_contacts/.test(sql)) return [[]]
      if (/SELECT engineer_id/.test(sql)) return [[]]
      return [{ affectedRows: 1 }]
    },
  }
  await _test.mergeDuplicateContacts(noMrConn, 10, [21])
}

async function testMrListAndDetailRules() {
  const fs = require('node:fs')
  const path = require('node:path')
  const mrCtrlSource = fs.readFileSync(
    path.resolve(__dirname, '../src/modules/mr/lib/controller.js'),
    'utf8',
  )
  // 搜索支持命中最新客户档案名，但列表展示保留 o.customer_name 历史凭证快照，不被 c.name 覆写
  assert.match(mrCtrlSource, /o\.customer_name LIKE :q OR c\.name LIKE :q/)
  assert.doesNotMatch(mrCtrlSource, /order\.customerName\s*=\s*order\.currentCustomerName/)
  // 详情合并冻结快照后强制保留实时客户外键 ID
  assert.match(mrCtrlSource, /customerId: order\.customerId \?\? displayed\.customerId \?\? null/)
}

async function testFormerNamesAndCoreKey() {
  assert.equal(customerCoreKey('京隆科技(苏州)有限公司'), '京隆科技苏州')
  assert.equal(customerCoreKey('京隆科技(苏州)股份有限公司'), '京隆科技苏州')
  assert.equal(customerCoreKey('京隆科技（苏州）有限责任公司'), '京隆科技苏州')
  assert.notEqual(customerCoreKey('常熟精元电脑有限公司'), customerCoreKey('江苏精元电脑有限公司'))

  const row = {
    name: '京隆科技(苏州)股份有限公司',
    name_key: '京隆科技苏州股份有限公司',
    former_names: JSON.stringify(['京隆科技(苏州)有限公司', '京隆测试']),
  }
  assert.equal(customerMatchesTextKeyword(row, '京隆科技(苏州)有限公司'), true)
  assert.equal(customerMatchesTextKeyword(row, '京隆科技（苏州）有限公司'), true)
  assert.equal(customerMatchesTextKeyword(row, '京隆测试'), true)
  assert.equal(customerMatchesPinyinKeyword(row, '精龙测试'), true)

  const appended = _test.appendFormerNames(['京隆科技(苏州)有限公司'], ['京隆科技(苏州)股份有限公司', '京隆旧名'], '京隆科技(苏州)股份有限公司')
  assert.deepEqual(appended, ['京隆科技(苏州)有限公司', '京隆旧名'])
}

;(async () => {
  await testMergeMrCustomerReferences()
  await testMergeDuplicateContactsMigratesMrOrders()
  await testMrListAndDetailRules()
  await testFormerNamesAndCoreKey()
  console.log('customer merge mr tests OK')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
