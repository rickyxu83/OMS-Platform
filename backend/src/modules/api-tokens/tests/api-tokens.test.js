const assert = require('node:assert/strict')
const { EventEmitter } = require('node:events')
const jwt = require('jsonwebtoken')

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

function loadModules({ dbHandler }) {
  process.env.NODE_ENV = 'test'
  process.env.JWT_SECRET = 'test-secret'
  clearBackendModuleCache()

  const dbCalls = []
  installMock(require.resolve('../../../config/db'), {
    query: async (sql, params = {}) => {
      dbCalls.push({ sql, params })
      return dbHandler(sql, params)
    },
  })
  installMock(require.resolve('../../users/schema'), {
    ensureUserLoginColumns: async () => undefined,
  })

  const apiTokens = require('../index')
  const auth = require('../../../middleware/auth')
  const audit = require('../../../middleware/audit')
  return { apiTokens, auth, audit, dbCalls }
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

function makeReq({ method = 'GET', originalUrl = '/api/v1/customers', token = '', cookie = '' }) {
  const headers = {}
  if (token) headers.authorization = `Bearer ${token}`
  if (cookie) headers.cookie = cookie
  return {
    method,
    baseUrl: originalUrl.split('?')[0].split('/').slice(0, 4).join('/'),
    path: `/${originalUrl.split('?')[0].split('/').slice(4).join('/')}`,
    originalUrl,
    query: {},
    body: method === 'GET' ? undefined : { payload: { serviceMode: 'onsite' } },
    ip: '127.0.0.1',
    get(name) {
      return headers[String(name || '').toLowerCase()] || ''
    },
  }
}

function runMiddleware(middleware, req) {
  return new Promise((resolve) => {
    middleware(req, {}, (err) => resolve(err || null))
  })
}

;(async () => {
  // 1. 签发校验：第一期禁止签发 orders:submit，只允许 orders:read + orders:draft
  {
    const { apiTokens } = loadModules({ dbHandler: async () => [] })
    assert.deepEqual(
      apiTokens.normalizeScopes(['orders:read', 'orders:draft']),
      ['orders:read', 'orders:draft'],
    )
    assert.throws(
      () => apiTokens.normalizeScopes(['orders:read', 'orders:submit']),
      /当前阶段不允许签发权限范围：orders:submit/,
    )
    assert.throws(
      () => apiTokens.normalizeScopes(['orders:unknown']),
      /未知的 API 令牌权限范围/,
    )
    // 二期显式开启 allowSubmit 时可校验通过
    assert.deepEqual(
      apiTokens.normalizeScopes(['orders:read', 'orders:draft', 'orders:submit'], { allowSubmit: true }),
      ['orders:read', 'orders:draft', 'orders:submit'],
    )
  }

  // 2. 时区安全检查：MySQL +08:00 无时区后缀 DATETIME 在 UTC 环境下不应偏移 8 小时
  {
    const { apiTokens } = loadModules({ dbHandler: async () => [] })
    const nowMs = new Date('2026-12-01T10:00:00+08:00').getTime()
    // 未来 1 分钟（北京时间 10:01:00）→ 未过期
    assert.equal(apiTokens.isMysqlDateTimeExpired('2026-12-01 10:01:00', nowMs), false)
    // 过去 1 分钟（北京时间 09:59:00）→ 已过期
    assert.equal(apiTokens.isMysqlDateTimeExpired('2026-12-01 09:59:00', nowMs), true)
  }

  // 3. 三档 Scope 白名单与默认拒绝校验
  {
    const { apiTokens } = loadModules({ dbHandler: async () => [] })
    const readOnly = ['orders:read']
    const readDraft = ['orders:read', 'orders:draft']
    const submitAll = ['orders:read', 'orders:draft', 'orders:submit']

    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/customers?keyword=精元', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/customers/5', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/customers/5/devices', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/service-orders?mine=1', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/service-orders/12', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/service-orders/customer-signature/latest?customerId=5', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/service-orders/draft/self-report?all=1', readOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('PUT', '/api/v1/service-orders/draft/self-report', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/service-orders/draft/compose', readOnly).allowed, false)

    assert.equal(apiTokens.matchApiTokenScope('PUT', '/api/v1/service-orders/draft/self-report', readDraft).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/service-orders/draft/compose', readDraft).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/service-orders/draft/self-report?draftKey=abc', readDraft).allowed, true)
    // 核心红线：草稿令牌绝不能调自报提交/编辑/删除/其他模块
    const submitDeny = apiTokens.matchApiTokenScope('POST', '/api/v1/service-orders/self-report', readDraft)
    assert.equal(submitDeny.allowed, false)
    assert.match(submitDeny.reason, /orders:submit/)
    assert.equal(apiTokens.matchApiTokenScope('PUT', '/api/v1/service-orders/12/self-report', readDraft).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/service-orders/12', readDraft).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/customers', readDraft).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/users', readDraft).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/settings', readDraft).allowed, false)

    // 二期 orders:submit 仅开放自报提交/编辑，仍拒绝批量删除等管理写操作
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/service-orders/self-report', submitAll).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('PUT', '/api/v1/service-orders/12/self-report', submitAll).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/service-orders/bulk-delete', submitAll).allowed, false)
  }

  // 3b. attendance:create scope：创建草稿与提交放行；无该 scope 的令牌一律 403；签发与校验
  {
    const { apiTokens } = loadModules({ dbHandler: async () => [] })
    const attendanceOnly = ['attendance:create']
    const readOnly = ['orders:read']

    // 白名单放行：创建草稿 + 提交
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/submit', attendanceOnly).allowed, true)
    // 无 attendance scope 的令牌（含全量工单 scope）一律 403
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests', ['orders:read', 'orders:draft', 'orders:submit']).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/submit', readOnly).allowed, false)
    // 假勤其他端点（审批/设置）不在 attendance:create 射程内
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/me', attendanceOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/approve', attendanceOnly).allowed, false)
    // 加班申请与代理人名单放行（2026-12-09 补全）
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/delegates', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/overtime/service-orders', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/overtime/service-orders/123/apply', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/delegates', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/overtime/service-orders', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/overtime/service-orders/123/apply', readOnly).allowed, false)
    // 设备新增接入（2026-12-10 补全）
    const devicesOnly = ['devices:create']
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/devices', devicesOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/devices', devicesOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/device-model-catalog/suggestions', devicesOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/devices', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/devices', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/device-model-catalog/suggestions', readOnly).allowed, false)
    // 假勤二期（2026-12-10 补全）：查我的申请 + 撤回 + 删除
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests/123', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/withdraw', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/attendance/requests/123', attendanceOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests/123', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/withdraw', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/attendance/requests/123', readOnly).allowed, false)
    // 设备编辑接入（2026-12-10 补全）
    const devicesUpdateOnly = ['devices:update']
    assert.equal(apiTokens.matchApiTokenScope('PUT', '/api/v1/devices/123', devicesUpdateOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('PATCH', '/api/v1/devices/123', devicesUpdateOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('PUT', '/api/v1/devices/123', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('PATCH', '/api/v1/devices/123', readOnly).allowed, false)
    // 四项细化 scope（2026-12-10 追加）
    const attendanceReadOnly = ['attendance:read']
    const attendanceWithdrawOnly = ['attendance:withdraw']
    const ordersDeleteDraftOnly = ['orders:delete-draft']
    const ordersReadSubmittedOnly = ['orders:read-submitted']
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests', attendanceReadOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests/123', attendanceReadOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/withdraw', attendanceWithdrawOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/attendance/requests/123', attendanceWithdrawOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/service-orders/draft/self-report', ordersDeleteDraftOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/service-orders', ordersReadSubmittedOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/service-orders/123', ordersReadSubmittedOnly).allowed, true)
    assert.equal(apiTokens.matchApiTokenScope('GET', '/api/v1/attendance/requests', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('POST', '/api/v1/attendance/requests/123/withdraw', readOnly).allowed, false)
    assert.equal(apiTokens.matchApiTokenScope('DELETE', '/api/v1/service-orders/draft/self-report', readOnly).allowed, false)
    // 签发校验：attendance:create 在 PHASE1 可签发
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('attendance:create'))
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('devices:create'))
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('devices:update'))
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('attendance:read'))
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('attendance:withdraw'))
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('orders:delete-draft'))
    assert.ok(apiTokens.PHASE1_ISSUABLE_SCOPES.includes('orders:read-submitted'))
  }

  // 4. authenticate 中间件端到端：API 令牌通过 / 草稿令牌提交被 403 / 吊销与过期被 401 / 普通 JWT 零影响
  {
    const plainToken = 'oms_pat_test_valid_token_value_1234567890'
    const revokedToken = 'oms_pat_test_revoked_token_1234567890'
    const expiredToken = 'oms_pat_test_expired_token_1234567890'
    const tokenRows = new Map()

    const { apiTokens, auth, audit, dbCalls } = loadModules({
      dbHandler: async (sql, params) => {
        if (/^CREATE TABLE IF NOT EXISTS api_tokens/.test(sql)) return []
        if (/FROM api_tokens\s+WHERE token_hash = :tokenHash/.test(sql)) {
          const row = tokenRows.get(params.tokenHash)
          return row ? [row] : []
        }
        if (/FROM users\s+WHERE id = :id/.test(sql)) {
          return params.id === activeEngineer.id ? [activeEngineer] : []
        }
        return []
      },
    })

    tokenRows.set(apiTokens.hashApiToken(plainToken), {
      id: 101,
      user_id: activeEngineer.id,
      name: 'Muse 填单',
      token_prefix: 'oms_pat_test_val',
      scopes_json: JSON.stringify(['orders:read', 'orders:draft']),
      status: 'active',
      expires_at: '2099-12-31 23:59:59',
      last_used_at: null,
    })
    tokenRows.set(apiTokens.hashApiToken(revokedToken), {
      id: 102,
      user_id: activeEngineer.id,
      name: '已吊销令牌',
      token_prefix: 'oms_pat_test_rev',
      scopes_json: JSON.stringify(['orders:read']),
      status: 'revoked',
      expires_at: '2099-12-31 23:59:59',
      last_used_at: null,
    })
    tokenRows.set(apiTokens.hashApiToken(expiredToken), {
      id: 103,
      user_id: activeEngineer.id,
      name: '已过期令牌',
      token_prefix: 'oms_pat_test_exp',
      scopes_json: JSON.stringify(['orders:read']),
      status: 'active',
      expires_at: '2020-01-01 00:00:00',
      last_used_at: null,
    })

    // 4a. 合法草稿令牌访问存草稿 → 通过，挂 authType='api_token'
    const draftReq = makeReq({
      method: 'PUT',
      originalUrl: '/api/v1/service-orders/draft/self-report',
      token: plainToken,
    })
    const draftErr = await runMiddleware(auth.authenticate, draftReq)
    assert.equal(draftErr, null)
    assert.equal(draftReq.user.id, activeEngineer.id)
    assert.equal(draftReq.authType, 'api_token')
    assert.equal(draftReq.apiToken.id, 101)
    assert.equal(draftReq.apiToken.name, 'Muse 填单')

    // 4b. 草稿令牌调用自报提交端点 → 403 Forbidden（且 req.user 与 req.authType 已就位供审计落库）
    const submitReq = makeReq({
      method: 'POST',
      originalUrl: '/api/v1/service-orders/self-report',
      token: plainToken,
    })
    const submitErr = await runMiddleware(auth.authenticate, submitReq)
    assert.ok(submitErr)
    assert.equal(submitErr.status, 403)
    assert.equal(submitReq.authType, 'api_token')

    // 4c. 吊销与过期令牌 → 401
    const revErr = await runMiddleware(
      auth.authenticate,
      makeReq({ method: 'GET', originalUrl: '/api/v1/customers', token: revokedToken }),
    )
    assert.ok(revErr)
    assert.equal(revErr.status, 401)

    const expErr = await runMiddleware(
      auth.authenticate,
      makeReq({ method: 'GET', originalUrl: '/api/v1/customers', token: expiredToken }),
    )
    assert.ok(expErr)
    assert.equal(expErr.status, 401)
    assert.ok(dbCalls.some((c) => /UPDATE api_tokens\s+SET status = 'expired'/.test(c.sql)))

    // 4d. 普通 JWT 会话：仍可正常访问 POST /self-report，authType='session'
    const sessionJwt = jwt.sign({ sub: activeEngineer.id, role: activeEngineer.role, username: activeEngineer.username }, 'test-secret')
    const jwtReq = makeReq({
      method: 'POST',
      originalUrl: '/api/v1/service-orders/self-report',
      token: sessionJwt,
    })
    const jwtErr = await runMiddleware(auth.authenticate, jwtReq)
    assert.equal(jwtErr, null)
    assert.equal(jwtReq.authType, 'session')

    // 4e. 审计中间件：API 令牌写操作落 authType='api_token' + apiTokenId + apiTokenName
    const res = new EventEmitter()
    res.statusCode = 200
    audit.auditLogger(draftReq, res, () => {})
    res.emit('finish')
    await new Promise((r) => setTimeout(r, 15))
    const auditInsert = dbCalls.find((c) => /^INSERT INTO audit_logs/.test(c.sql))
    assert.ok(auditInsert)
    const detail = JSON.parse(auditInsert.params.detailJson)
    assert.equal(detail.authType, 'api_token')
    assert.equal(detail.apiTokenId, 101)
    assert.equal(detail.apiTokenName, 'Muse 填单')
  }

  console.log('api-tokens.test.js OK')
})().catch((error) => {
  console.error(error)
  process.exit(1)
})
