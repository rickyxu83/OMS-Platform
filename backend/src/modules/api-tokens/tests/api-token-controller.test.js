const assert = require('node:assert/strict')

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

const activeEngineer = {
  id: 4,
  username: 'ricky.xu@starkgrp.com',
  email: 'ricky.xu@starkgrp.com',
  login_alias: 'ricky',
  real_name: '徐坚',
  phone: '13800000000',
  role: 'engineer',
  status: 'active',
  engineer_signature: 'data:image/png;base64,abc',
  avatar_path: '',
  must_change_password: 0,
}

function loadController({ dbHandler }) {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-secret'
  clearBackendModuleCache()

  const dbCalls = []
  installMock(require.resolve('../../../config/db'), {
    query: async (sql, params = {}) => {
      dbCalls.push({ sql, params })
      const result = await dbHandler(sql, params)
      return result === undefined ? [] : result
    },
  })
  installMock(require.resolve('../../users/schema'), {
    ensureUserLoginColumns: async () => undefined,
  })

  const controller = require('../controller')
  return { controller, dbCalls }
}

function runMiddleware(middleware, req) {
  return new Promise((resolve) => {
    middleware(req, {}, (err) => resolve(err || null))
  })
}

async function invoke(handler, req) {
  const res = createResponse()
  let error = null
  const next = (err) => { error = err || null }
  await handler(req, res, next)
  return { res, error }
}

;(async () => {
  // 1. requireSessionAuth：网页会话放行，API 令牌 403
  {
    const { controller } = loadController({ dbHandler: async () => [] })
    const sessionErr = await runMiddleware(controller.requireSessionAuth, { authType: 'session' })
    assert.equal(sessionErr, null)
    const tokenErr = await runMiddleware(controller.requireSessionAuth, { authType: 'api_token' })
    assert.ok(tokenErr)
    assert.equal(tokenErr.status, 403)
    assert.match(tokenErr.message, /网页登录/)
  }

  // 2. createMine 成功：201 + plainToken 仅此一次；默认 90 天；createdBy 为本人
  {
    const { controller, dbCalls } = loadController({
      dbHandler: async (sql, params) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT COUNT\(\*\) AS active_count/.test(sql)) return [{ active_count: 0 }]
        if (/FROM users\s+WHERE id = :userId/.test(sql)) return [activeEngineer]
        if (/^INSERT INTO api_tokens/.test(sql)) return { insertId: 7 }
        if (/SELECT id, user_id, name, token_prefix, scopes_json, status, expires_at, created_at\s+FROM api_tokens/.test(sql)) {
          return [{
            id: 7,
            user_id: activeEngineer.id,
            name: params.name || 'Muse 填单',
            token_prefix: 'oms_pat_mock',
            scopes_json: JSON.stringify(['orders:read', 'orders:draft']),
            status: 'active',
            expires_at: '2099-01-01 00:00:00',
            created_at: '2026-11-19 10:00:00',
          }]
        }
        return undefined
      },
    })

    const { res, error } = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      body: { name: 'Muse 填单', scopes: ['orders:read', 'orders:draft'] },
    })
    assert.equal(error, null)
    assert.equal(res.statusCode, 201)
    assert.equal(res.body.ok, true)
    assert.equal(res.body.token.id, 7)
    assert.match(res.body.token.plainToken, /^oms_pat_/)
    assert.equal(res.body.token.name, 'Muse 填单')
    assert.deepEqual(res.body.token.scopes, ['orders:read', 'orders:draft'])

    const insert = dbCalls.find((c) => /^INSERT INTO api_tokens/.test(c.sql))
    assert.ok(insert)
    assert.equal(insert.params.userId, activeEngineer.id)
    assert.equal(insert.params.createdBy, activeEngineer.id)
    assert.equal(insert.params.ttlSeconds, 90 * 24 * 60 * 60)
    // 哈希入库，明文绝不出现在 SQL 参数里
    assert.match(insert.params.tokenHash, /^[0-9a-f]{64}$/)
    assert.ok(!Object.values(insert.params).some((v) => String(v).startsWith('oms_pat_') && String(v).length > 24))
  }

  // 2b. createMine 永不过期：ttlDays='never' 时写入 9999-12-31，不传 ttlSeconds
  {
    const { controller, dbCalls } = loadController({
      dbHandler: async (sql, params) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT COUNT\(\*\) AS active_count/.test(sql)) return [{ active_count: 0 }]
        if (/FROM users\s+WHERE id = :userId/.test(sql)) return [activeEngineer]
        if (/^INSERT INTO api_tokens/.test(sql)) return { insertId: 8 }
        if (/SELECT id, user_id, name, token_prefix, scopes_json, status, expires_at, created_at\s+FROM api_tokens/.test(sql)) {
          return [{
            id: 8,
            user_id: activeEngineer.id,
            name: 'Muse 长期令牌',
            token_prefix: 'oms_pat_mock',
            scopes_json: JSON.stringify(['orders:read']),
            status: 'active',
            expires_at: '9999-12-31 23:59:59',
            created_at: '2026-11-19 10:00:00',
          }]
        }
        return undefined
      },
    })

    const { res, error } = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      body: { name: 'Muse 长期令牌', scopes: ['orders:read'], ttlDays: 'never' },
    })
    assert.equal(error, null)
    assert.equal(res.statusCode, 201)
    const insert = dbCalls.find((c) => /^INSERT INTO api_tokens/.test(c.sql))
    assert.ok(insert)
    assert.match(insert.sql, /9999-12-31 23:59:59/)
    assert.equal(insert.params.ttlSeconds, undefined)
  }

  // 3. createMine 拒绝场景：10 枚上限 / orders:submit / 空名称
  {
    const { controller } = loadController({
      dbHandler: async (sql) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT COUNT\(\*\) AS active_count/.test(sql)) return [{ active_count: 10 }]
        return undefined
      },
    })
    const { error } = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      body: { name: 'x', scopes: ['orders:read'] },
    })
    assert.ok(error)
    assert.equal(error.status, 400)
    assert.match(error.message, /最多同时持有 10 枚/)
  }
  {
    const { controller } = loadController({
      dbHandler: async (sql) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT COUNT\(\*\) AS active_count/.test(sql)) return [{ active_count: 0 }]
        return undefined
      },
    })
    const submitScope = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      body: { name: 'x', scopes: ['orders:read', 'orders:submit'] },
    })
    assert.ok(submitScope.error)
    assert.equal(submitScope.error.status, 400)
    assert.match(submitScope.error.message, /当前阶段不允许签发权限范围：orders:submit/)

    const emptyName = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      body: { name: '  ', scopes: ['orders:read'] },
    })
    assert.ok(emptyName.error)
    assert.equal(emptyName.error.status, 400)
    assert.match(emptyName.error.message, /令牌名称不能为空/)
  }

  // 4. revokeMine：本人令牌吊销成功；他人令牌 404（不暴露存在性）；无效 ID 400
  {
    const { controller, dbCalls } = loadController({
      dbHandler: async (sql, params) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT id, user_id, status FROM api_tokens WHERE id = :id/.test(sql)) {
          return [{ id: params.id, user_id: activeEngineer.id, status: 'active' }]
        }
        if (/^UPDATE api_tokens\s+SET status = 'revoked'/.test(sql)) return { affectedRows: 1 }
        return undefined
      },
    })
    const { res, error } = await invoke(controller.revokeMine, {
      user: { id: activeEngineer.id },
      params: { id: '7' },
    })
    assert.equal(error, null)
    assert.deepEqual(res.body, { ok: true, revoked: true })
    assert.ok(dbCalls.some((c) => /^UPDATE api_tokens\s+SET status = 'revoked'/.test(c.sql)))
  }
  {
    const { controller } = loadController({
      dbHandler: async (sql, params) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT id, user_id, status FROM api_tokens WHERE id = :id/.test(sql)) {
          return [{ id: params.id, user_id: 999, status: 'active' }]
        }
        return undefined
      },
    })
    const { error } = await invoke(controller.revokeMine, {
      user: { id: activeEngineer.id },
      params: { id: '7' },
    })
    assert.ok(error)
    assert.equal(error.status, 404)

    const badId = await invoke(controller.revokeMine, {
      user: { id: activeEngineer.id },
      params: { id: 'abc' },
    })
    assert.ok(badId.error)
    assert.equal(badId.error.status, 400)
  }

  // 5. listMine：返回本人令牌 + 可签发 scope 与默认值
  {
    const { controller } = loadController({
      dbHandler: async (sql) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/FROM api_tokens t\s+JOIN users u/.test(sql)) {
          return [{
            id: 7,
            user_id: activeEngineer.id,
            username: activeEngineer.username,
            real_name: activeEngineer.real_name,
            role: activeEngineer.role,
            name: 'Muse 填单',
            token_prefix: 'oms_pat_mock',
            scopes_json: JSON.stringify(['orders:read', 'orders:draft']),
            status: 'active',
            expires_at: '2099-01-01 00:00:00',
            last_used_at: null,
            revoked_at: null,
            created_at: '2026-11-19 10:00:00',
          }]
        }
        return undefined
      },
    })
    const { res, error } = await invoke(controller.listMine, { user: { id: activeEngineer.id } })
    assert.equal(error, null)
    assert.equal(res.body.items.length, 1)
    assert.equal(res.body.items[0].name, 'Muse 填单')
    assert.equal(res.body.items[0].status, 'active')
    assert.deepEqual(res.body.issuableScopes, ['orders:read', 'orders:draft', 'orders:delete-draft', 'orders:read-submitted', 'attendance:create', 'attendance:read', 'attendance:withdraw', 'devices:create', 'devices:update'])
    assert.equal(res.body.submitScopeEnabled, false)
    assert.equal(res.body.defaults.ttlDays, 90)
  }

  // 5. 环境开关关闭（默认）：orders:submit / customers:create 禁发
  {
    delete process.env.OMS_TOKEN_SUBMIT_ENABLED
    const { controller } = loadController({
      dbHandler: async (sql) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT COUNT\(\*\) AS active_count/.test(sql)) return [{ active_count: 0 }]
        return []
      },
    })
    const { res, error } = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      body: { name: 'X', scopes: ['orders:read', 'orders:submit'] },
    })
    assert.equal(res.statusCode, 200)
    assert.ok(error)
    assert.equal(error.status, 400)
    assert.match(error.message, /不允许签发/)
  }

  // 6. 环境开关开启（OMS_TOKEN_SUBMIT_ENABLED=true）：orders:submit / customers:create 可签发，listMine 返回全量 issuableScopes
  {
    process.env.OMS_TOKEN_SUBMIT_ENABLED = 'true'
    let insertedScopesJson = ''
    const { controller } = loadController({
      dbHandler: async (sql, params) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT COUNT\(\*\) AS active_count/.test(sql)) return [{ active_count: 0 }]
        if (/FROM users\s+WHERE id = :userId/.test(sql)) return [activeEngineer]
        if (/^INSERT INTO api_tokens/.test(sql)) {
          insertedScopesJson = params.scopesJson
          return { insertId: 8 }
        }
        if (/SELECT id, user_id, name, token_prefix, scopes_json, status, expires_at, created_at\s+FROM api_tokens/.test(sql)) {
          return [{
            id: 8,
            user_id: activeEngineer.id,
            name: 'Muse 全量',
            token_prefix: 'oms_pat_mock',
            scopes_json: insertedScopesJson,
            status: 'active',
            expires_at: '2099-01-01 00:00:00',
            created_at: '2026-12-23 20:00:00',
          }]
        }
        if (/FROM api_tokens t\s+JOIN users u/.test(sql)) return []
        return undefined
      },
    })

    const created = await invoke(controller.createMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      body: { name: 'Muse 全量', scopes: ['orders:read', 'orders:submit', 'customers:create'] },
    })
    assert.equal(created.error, null)
    assert.equal(created.res.statusCode, 201)
    assert.deepEqual(created.res.body.token.scopes, ['orders:read', 'orders:submit', 'customers:create'])

    const listed = await invoke(controller.listMine, { user: { id: activeEngineer.id } })
    assert.equal(listed.error, null)
    assert.equal(listed.res.body.submitScopeEnabled, true)
    assert.ok(listed.res.body.issuableScopes.includes('orders:submit'))
    assert.ok(listed.res.body.issuableScopes.includes('customers:create'))
    delete process.env.OMS_TOKEN_SUBMIT_ENABLED
  }

  // 7. updateMine：本人有效令牌可改 scope（手动开启/关闭提交权限）；开关关闭时加 orders:submit 被拦
  {
    const { controller } = loadController({
      dbHandler: async (sql) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT id, user_id, status FROM api_tokens/.test(sql)) return [{ id: 7, user_id: activeEngineer.id, status: 'active' }]
        return []
      },
    })

    delete process.env.OMS_TOKEN_SUBMIT_ENABLED
    const denied = await invoke(controller.updateMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      params: { id: '7' },
      body: { scopes: ['orders:read', 'orders:submit'] },
    })
    assert.ok(denied.error)
    assert.equal(denied.error.status, 400)

    process.env.OMS_TOKEN_SUBMIT_ENABLED = 'true'
    const okRes = await invoke(controller.updateMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      params: { id: '7' },
      body: { scopes: ['orders:read', 'orders:submit'] },
    })
    assert.equal(okRes.error, null)
    assert.equal(okRes.res.body.ok, true)
    assert.deepEqual(okRes.res.body.scopes, ['orders:read', 'orders:submit'])
    delete process.env.OMS_TOKEN_SUBMIT_ENABLED
  }

  // 8. updateMine：他人令牌按不存在处理
  {
    const { controller } = loadController({
      dbHandler: async (sql) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/SELECT id, user_id, status FROM api_tokens/.test(sql)) return [{ id: 9, user_id: 999, status: 'active' }]
        return []
      },
    })
    const { error } = await invoke(controller.updateMine, {
      user: { id: activeEngineer.id },
      authType: 'session',
      params: { id: '9' },
      body: { scopes: ['orders:read'] },
    })
    assert.ok(error)
    assert.equal(error.status, 404)
  }

  console.log('api-token-controller.test.js OK')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
