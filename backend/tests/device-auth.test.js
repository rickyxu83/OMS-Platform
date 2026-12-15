const assert = require('node:assert/strict')
const db = require('../src/config/db')
const tokenStore = require('../src/modules/api-tokens/lib/store')

// 单元测试：验证 device-auth controller 正确消费 query() 返回的 rows 数组，以及 approve 按所选 ttlDays 签发令牌
const originalQuery = db.query
const originalTransaction = db.transaction
const originalCreateApiToken = tokenStore.createApiToken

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

const capturedCreateCalls = []

db.query = async (sql) => {
  if (/CREATE TABLE IF NOT EXISTS device_auth_requests/i.test(sql)) return []
  if (/FROM device_auth_requests WHERE user_code/i.test(sql)) return [mockRow]
  if (/FROM device_auth_requests WHERE device_code_hash/i.test(sql)) return [mockRow]
  if (/UPDATE device_auth_requests SET status = 'consumed'/i.test(sql)) return { affectedRows: 1 }
  if (/INSERT INTO audit_logs/i.test(sql)) return { insertId: 1 }
  return []
}

db.transaction = async (work) => {
  const connection = {
    async execute(sql) {
      if (/SELECT \* FROM device_auth_requests WHERE user_code/i.test(sql)) return [[mockRow], []]
      return [{ affectedRows: 1 }, []]
    },
  }
  return work(connection)
}

tokenStore.createApiToken = async (opts) => {
  capturedCreateCalls.push(opts)
  return {
    id: 99,
    plainToken: 'oms_pat_mock_token',
    expiresAt: opts.ttlDays === 'never' ? '9999-12-31 23:59:59' : '2027-03-15 23:40:00',
  }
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
    // 1. info() 正常返回短码信息
    const infoRes = makeRes()
    await controller.info({ query: { userCode: 'a3b7k9m2' } }, infoRes)
    assert.equal(infoRes.body.userCode, 'A3B7K9M2')
    assert.equal(infoRes.body.clientName, 'oms-skill')
    assert.equal(infoRes.body.status, 'pending')
    assert.equal(infoRes.body.expiresAt, '2026-12-15T14:50:00.000Z')

    // 2. poll() pending 返回状态
    const pollPendingRes = makeRes()
    await controller.poll({ body: { deviceCode: 'raw-device-code' } }, pollPendingRes)
    assert.equal(pollPendingRes.body.status, 'pending')
    assert.equal(pollPendingRes.body.expiresAt, '2026-12-15T14:50:00.000Z')

    // 3. approve() 分别验证默认 90 天、30 天、365 天与长期（never）
    for (const [input, expected] of [[undefined, 90], [30, 30], [365, 365], ['never', 'never']]) {
      capturedCreateCalls.length = 0
      const res = makeRes()
      await controller.approve(
        { user: { id: 4 }, body: { userCode: 'A3B7K9M2', action: 'approve', preset: 'edit', ...(input !== undefined ? { ttlDays: input } : {}) } },
        res,
      )
      assert.equal(capturedCreateCalls.length, 1)
      assert.equal(capturedCreateCalls[0].ttlDays, expected)
      assert.equal(res.body.status, 'approved')
      assert.equal(res.body.ttlDays, expected)
      assert.equal(res.body.expiresAt, expected === 'never' ? '9999-12-31 23:59:59' : '2027-03-15 23:40:00')
    }

    // 4. approve() 非法有效期被 400 拦截
    for (const badTtl of [0, -10, 999, 'abc']) {
      await assert.rejects(
        () => controller.approve({ user: { id: 4 }, body: { userCode: 'A3B7K9M2', action: 'approve', preset: 'edit', ttlDays: badTtl } }, makeRes()),
        (err) => err.status === 400,
      )
    }

    // 5. poll() approved 一次性返回令牌
    mockRow.status = 'approved'
    mockRow.preset = 'edit'
    mockRow.api_token_plain = 'oms_pat_test_secret_value'
    const pollApprovedRes = makeRes()
    await controller.poll({ body: { deviceCode: 'raw-device-code' } }, pollApprovedRes)
    assert.equal(pollApprovedRes.body.status, 'approved')
    assert.equal(pollApprovedRes.body.token, 'oms_pat_test_secret_value')
    assert.equal(pollApprovedRes.body.preset, 'edit')

    // 6. info() 过期时状态转成 expired
    mockRow.status = 'pending'
    mockRow.is_expired = 1
    const infoExpiredRes = makeRes()
    await controller.info({ query: { userCode: 'A3B7K9M2' } }, infoExpiredRes)
    assert.equal(infoExpiredRes.body.status, 'expired')

    console.log('device-auth.test.js passed')
  } finally {
    db.query = originalQuery
    db.transaction = originalTransaction
    tokenStore.createApiToken = originalCreateApiToken
  }
}

run().catch((err) => {
  console.error(err)
  process.exit(1)
})
