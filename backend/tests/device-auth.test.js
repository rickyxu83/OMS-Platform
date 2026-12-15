const assert = require('node:assert/strict')
const db = require('../src/config/db')

// 单元测试：验证 device-auth controller 正确消费 query() 返回的 rows 数组（而非误解构 [rows]）
const originalQuery = db.query
const originalTransaction = db.transaction

const mockRow = {
  id: 1,
  device_code_hash: 'hash1234567890abcdef',
  user_code: 'A3B7K9M2',
  client_name: 'oms-skill',
  client_ip: '127.0.0.1',
  status: 'pending',
  preset: null,
  api_token_id: null,
  api_token_plain: null,
  is_expired: 0,
  expires_at: '2026-12-15 22:50:00',
  created_at: '2026-12-15 22:40:00',
  expires_at_ms: Date.parse('2026-12-15T14:50:00.000Z'),
  created_at_ms: Date.parse('2026-12-15T14:40:00.000Z'),
}

db.query = async (sql) => {
  if (/CREATE TABLE IF NOT EXISTS device_auth_requests/i.test(sql)) return []
  if (/FROM device_auth_requests WHERE user_code/i.test(sql)) return [mockRow]
  if (/FROM device_auth_requests WHERE device_code_hash/i.test(sql)) return [mockRow]
  if (/UPDATE device_auth_requests SET status = 'consumed'/i.test(sql)) return { affectedRows: 1 }
  if (/INSERT INTO audit_logs/i.test(sql)) return { insertId: 1 }
  return []
}

const controller = require('../src/modules/device-auth/controller')

function makeRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this },
    json(payload) { this.body = payload; return this },
  }
}

async function run() {
  try {
    // 1. info() 正常返回短码信息（之前因 const [rows] = await query() 解构错而恒报 404）
    const infoRes = makeRes()
    await controller.info({ query: { userCode: 'a3b7k9m2' } }, infoRes)
    assert.equal(infoRes.body.userCode, 'A3B7K9M2')
    assert.equal(infoRes.body.clientName, 'oms-skill')
    assert.equal(infoRes.body.status, 'pending')
    assert.equal(infoRes.body.expiresAt, '2026-12-15T14:50:00.000Z')

    // 2. poll() pending 返回状态（之前同样因解构错恒报 404）
    const pollPendingRes = makeRes()
    await controller.poll({ body: { deviceCode: 'raw-device-code' } }, pollPendingRes)
    assert.equal(pollPendingRes.body.status, 'pending')
    assert.equal(pollPendingRes.body.expiresAt, '2026-12-15T14:50:00.000Z')

    // 3. poll() approved 一次性返回令牌
    mockRow.status = 'approved'
    mockRow.preset = 'edit'
    mockRow.api_token_plain = 'oms_pat_test_secret_value'
    const pollApprovedRes = makeRes()
    await controller.poll({ body: { deviceCode: 'raw-device-code' } }, pollApprovedRes)
    assert.equal(pollApprovedRes.body.status, 'approved')
    assert.equal(pollApprovedRes.body.token, 'oms_pat_test_secret_value')
    assert.equal(pollApprovedRes.body.preset, 'edit')

    // 4. info() 过期时状态转成 expired
    mockRow.status = 'pending'
    mockRow.is_expired = 1
    const infoExpiredRes = makeRes()
    await controller.info({ query: { userCode: 'A3B7K9M2' } }, infoExpiredRes)
    assert.equal(infoExpiredRes.body.status, 'expired')

    console.log('device-auth.test.js passed')
  } finally {
    db.query = originalQuery
    db.transaction = originalTransaction
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
