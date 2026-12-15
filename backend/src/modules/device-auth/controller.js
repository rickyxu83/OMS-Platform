// OMS 令牌设备码授权流程（OAuth device flow 式，2026-12-14 佬拍板）：
// AI 工具发起授权请求拿短码 → 用户点击网页链接（自动预填短码并查询）一键批准 → AI 工具轮询拿到令牌并写入本地 env。
// 令牌不进聊天，device_code 只存哈希，令牌明文只在轮询成功时返回一次。
// 短码防爆破：限流 + 过期（10 分钟）+ 一次性（轮询成功即失效）。
const crypto = require('crypto')
const env = require('../../config/env')
const { query, transaction } = require('../../config/db')
const { badRequest, forbidden, notFound } = require('../../utils/http-error')
const { createApiToken, DEFAULT_TTL_DAYS, MAX_TTL_DAYS } = require('../api-tokens/lib/store')
const { PHASE1_ISSUABLE_SCOPES } = require('../api-tokens/lib/scopes')

const DEVICE_CODE_TTL_SECONDS = 10 * 60 // 10 分钟
const USER_CODE_LENGTH = 8 // 短码 8 位（大写字母+数字，防爆破易读）
const MAX_PENDING_PER_IP = 5 // 每 IP 最多 5 个待批准请求（限流防爆破）

function normalizeApproveTtlDays(raw) {
  if (raw === undefined || raw === null || raw === '') return DEFAULT_TTL_DAYS
  const text = String(raw).trim().toLowerCase()
  if (text === 'never') return 'never'
  const num = Number(raw)
  if (!Number.isFinite(num) || num <= 0 || num > MAX_TTL_DAYS) {
    throw badRequest(`有效期天数必须在 1 到 ${MAX_TTL_DAYS} 之间，或传入 'never' 表示长期有效`)
  }
  return Math.round(num)
}

// 档位映射（与前端三档预设一致）：只读 / 编辑（推荐）/ 完全
const PRESET_SCOPES = {
  readonly: ['orders:read-submitted', 'attendance:read'],
  edit: ['orders:read-submitted', 'attendance:read', 'orders:draft', 'attendance:create', 'attendance:withdraw', 'devices:create', 'devices:update'],
  full: ['orders:read', 'orders:draft', 'orders:delete-draft', 'orders:read-submitted', 'attendance:create', 'attendance:read', 'attendance:withdraw', 'devices:create', 'devices:update'],
}

function generateUserCode() {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789' // 去掉易混淆字符（0/O/1/I）
  let code = ''
  const bytes = crypto.randomBytes(USER_CODE_LENGTH)
  for (const byte of bytes) code += chars[byte % chars.length]
  return code
}

function hashDeviceCode(code) {
  return crypto.createHash('sha256').update(String(code || '')).digest('hex')
}

function toIsoTimestamp(msValue, fallbackDateString) {
  const ms = Number(msValue)
  if (Number.isFinite(ms) && ms > 0) return new Date(ms).toISOString()
  if (fallbackDateString) {
    const parsed = new Date(fallbackDateString)
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString()
  }
  return ''
}

function buildVerifyLink(req, userCode) {
  const rawBasePath = req.body?.adminBasePath !== undefined
    ? String(req.body.adminBasePath || '')
    : String(env.adminBasePath || '')
  const normalizedBasePath = rawBasePath.trim().replace(/\/+$/, '')
  const prefix = normalizedBasePath
    ? (normalizedBasePath.startsWith('/') ? normalizedBasePath : `/${normalizedBasePath}`)
    : ''
  const verifyPath = `${prefix}/?deviceCode=${encodeURIComponent(userCode)}`

  const explicitOrigin = String(req.body?.publicBaseUrl || '').trim().replace(/\/+$/, '')
  if (explicitOrigin && /^https?:\/\//i.test(explicitOrigin)) {
    return { verifyPath, verifyUrl: `${explicitOrigin}${verifyPath}` }
  }
  const host = String(req.get?.('host') || '').trim()
  const protocol = req.protocol || 'https'
  return {
    verifyPath,
    verifyUrl: host ? `${protocol}://${host}${verifyPath}` : verifyPath,
  }
}

async function ensureDeviceAuthSchema() {
  await query(
    `CREATE TABLE IF NOT EXISTS device_auth_requests (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
      device_code_hash VARCHAR(64) NOT NULL UNIQUE KEY,
      user_code VARCHAR(16) NOT NULL UNIQUE KEY,
      client_name VARCHAR(128) NOT NULL,
      client_ip VARCHAR(64) NULL,
      status VARCHAR(16) NOT NULL DEFAULT 'pending',
      preset VARCHAR(16) NULL,
      approved_by BIGINT UNSIGNED NULL,
      approved_at DATETIME NULL,
      api_token_id BIGINT UNSIGNED NULL,
      api_token_plain TEXT NULL,
      expires_at DATETIME NOT NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      KEY idx_device_auth_status_expires (status, expires_at),
      KEY idx_device_auth_client_ip (client_ip)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
}

// 发起授权请求（AI 工具调，无需登录态但限流防爆破）：返回 device_code + user_code 短码 + 过期时间 + 快捷链接
async function start(req, res) {
  await ensureDeviceAuthSchema()
  const clientName = String(req.body?.clientName || 'AI 助手').trim().slice(0, 128) || 'AI 助手'
  const clientIp = req.ip || ''
  // 限流：每 IP 最多 5 个待批准请求
  const pending = await query(
    `SELECT COUNT(*) AS n FROM device_auth_requests WHERE client_ip = :clientIp AND status = 'pending' AND expires_at > NOW()`,
    { clientIp },
  )
  if (Number(pending[0]?.n || 0) >= MAX_PENDING_PER_IP) {
    throw forbidden('授权请求过多，请稍后再试')
  }

  const deviceCode = crypto.randomBytes(32).toString('base64url')
  const deviceCodeHash = hashDeviceCode(deviceCode)
  const userCode = generateUserCode()

  // 与 api-tokens 保持一致：用 MySQL DATE_ADD(NOW(), INTERVAL ...) 写入，避免 Node UTC 与 MySQL +08:00 时区错位
  const insertResult = await query(
    `INSERT INTO device_auth_requests (device_code_hash, user_code, client_name, client_ip, status, expires_at)
     VALUES (:deviceCodeHash, :userCode, :clientName, :clientIp, 'pending', DATE_ADD(NOW(), INTERVAL :ttlSeconds SECOND))`,
    { deviceCodeHash, userCode, clientName, clientIp, ttlSeconds: DEVICE_CODE_TTL_SECONDS },
  )
  const insertedRows = insertResult?.insertId
    ? await query(
      `SELECT expires_at, UNIX_TIMESTAMP(expires_at) * 1000 AS expires_at_ms FROM device_auth_requests WHERE id = :id LIMIT 1`,
      { id: insertResult.insertId },
    )
    : []
  const expiresAtIso = toIsoTimestamp(
    insertedRows[0]?.expires_at_ms,
    insertedRows[0]?.expires_at,
  ) || new Date(Date.now() + DEVICE_CODE_TTL_SECONDS * 1000).toISOString()

  // 审计日志（授权事件）
  await query(
    `INSERT INTO audit_logs (actor_id, target_type, target_id, action, detail_json)
     VALUES (0, 'device_auth', :requestId, 'create', :detailJson)`,
    {
      requestId: deviceCodeHash.slice(0, 16),
      detailJson: JSON.stringify({ event: 'device_auth_start', clientName, clientIp, userCode }),
    },
  ).catch(() => {})

  const { verifyPath, verifyUrl } = buildVerifyLink(req, userCode)

  res.status(201).json({
    deviceCode,
    userCode,
    verifyPath,
    verifyUrl,
    expiresAt: expiresAtIso,
    expiresIn: DEVICE_CODE_TTL_SECONDS,
  })
}

// 用户批准/拒绝（网页登录态，批准时选令牌档位与有效期）
async function approve(req, res) {
  await ensureDeviceAuthSchema()
  const userCode = String(req.body?.userCode || '').trim().toUpperCase()
  const action = String(req.body?.action || '').trim() // approve / reject
  const preset = String(req.body?.preset || 'edit').trim()
  if (!userCode) throw badRequest('请输入短码')
  if (!['approve', 'reject'].includes(action)) throw badRequest('操作不正确')
  if (!PRESET_SCOPES[preset]) throw badRequest('档位不正确')
  const ttlDays = action === 'approve' ? normalizeApproveTtlDays(req.body?.ttlDays) : DEFAULT_TTL_DAYS

  await transaction(async (connection) => {
    const [rows] = await connection.execute(
      `SELECT * FROM device_auth_requests WHERE user_code = :userCode AND status = 'pending' AND expires_at > NOW() FOR UPDATE`,
      { userCode },
    )
    const request = rows[0]
    if (!request) throw notFound('短码不存在、已过期或已处理')

    if (action === 'reject') {
      await connection.execute(
        `UPDATE device_auth_requests SET status = 'rejected', approved_by = :userId, approved_at = NOW() WHERE id = :id`,
        { userId: req.user.id, id: request.id },
      )
      await query(
        `INSERT INTO audit_logs (actor_id, target_type, target_id, action, detail_json)
         VALUES (:actorId, 'device_auth', :requestId, 'update', :detailJson)`,
        {
          actorId: req.user.id,
          requestId: request.device_code_hash.slice(0, 16),
          detailJson: JSON.stringify({ event: 'device_auth_reject', userCode, preset }),
        },
      ).catch(() => {})
      res.json({ ok: true, status: 'rejected' })
      return
    }

    // 批准：创建令牌（档位 scopes 过滤 PHASE1 可签发，按用户所选有效期落库）
    const scopes = PRESET_SCOPES[preset].filter((scope) => PHASE1_ISSUABLE_SCOPES.includes(scope))
    let token
    try {
      token = await createApiToken({
        userId: req.user.id,
        name: `设备授权-${request.client_name}`,
        scopes,
        ttlDays,
        createdBy: req.user.id,
        allowSubmit: false,
      })
    } catch (storeError) {
      throw badRequest(storeError.message)
    }
    await connection.execute(
      `UPDATE device_auth_requests
       SET status = 'approved', preset = :preset, approved_by = :userId, approved_at = NOW(),
           api_token_id = :tokenId, api_token_plain = :tokenPlain
       WHERE id = :id`,
      {
        preset,
        userId: req.user.id,
        tokenId: token.id,
        tokenPlain: token.plainToken,
        id: request.id,
      },
    )
    await query(
      `INSERT INTO audit_logs (actor_id, target_type, target_id, action, detail_json)
       VALUES (:actorId, 'device_auth', :requestId, 'update', :detailJson)`,
      {
        actorId: req.user.id,
        requestId: request.device_code_hash.slice(0, 16),
        detailJson: JSON.stringify({ event: 'device_auth_approve', userCode, preset, ttlDays, tokenId: token.id, expiresAt: token.expiresAt }),
      },
    ).catch(() => {})

    res.json({ ok: true, status: 'approved', preset, ttlDays, expiresAt: token.expiresAt })
  })
}

// 轮询（AI 工具调，一次性返回令牌后失效；未批准返回 pending；过期/拒绝返回明确错误）
async function poll(req, res) {
  await ensureDeviceAuthSchema()
  const deviceCode = String(req.body?.deviceCode || req.query?.deviceCode || '').trim()
  if (!deviceCode) throw badRequest('请提供 device_code')
  const deviceCodeHash = hashDeviceCode(deviceCode)

  // query() 直接返回 rows 数组（不是 [rows, fields]）
  const rows = await query(
    `SELECT *, (expires_at <= NOW()) AS is_expired, UNIX_TIMESTAMP(expires_at) * 1000 AS expires_at_ms
     FROM device_auth_requests WHERE device_code_hash = :deviceCodeHash LIMIT 1`,
    { deviceCodeHash },
  )
  const request = rows[0]
  if (!request) throw notFound('授权请求不存在')

  if (request.status === 'rejected') {
    throw forbidden('用户已拒绝授权')
  }
  if (request.status === 'consumed') {
    throw forbidden('令牌已领取，不可重复获取')
  }
  if (Number(request.is_expired) === 1) {
    throw forbidden('授权请求已过期，请重新发起')
  }
  if (request.status === 'pending') {
    return res.json({
      status: 'pending',
      expiresAt: toIsoTimestamp(request.expires_at_ms, request.expires_at),
    })
  }
  if (request.status !== 'approved') {
    throw forbidden('授权请求状态异常')
  }

  // 一次性返回令牌并标记 consumed（并清空明文）
  await query(
    `UPDATE device_auth_requests SET status = 'consumed', api_token_plain = NULL WHERE id = :id`,
    { id: request.id },
  )
  await query(
    `INSERT INTO audit_logs (actor_id, target_type, target_id, action, detail_json)
     VALUES (0, 'device_auth', :requestId, 'read', :detailJson)`,
    {
      requestId: deviceCodeHash.slice(0, 16),
      detailJson: JSON.stringify({ event: 'device_auth_poll', userCode: request.user_code, tokenId: request.api_token_id }),
    },
  ).catch(() => {})

  res.json({
    status: 'approved',
    token: request.api_token_plain,
    preset: request.preset,
  })
}

// 网页登录态查授权请求信息（显示工具名/时间给用户确认）
async function info(req, res) {
  await ensureDeviceAuthSchema()
  const userCode = String(req.query?.userCode || '').trim().toUpperCase()
  if (!userCode) throw badRequest('请提供短码')
  // query() 直接返回 rows 数组（不是 [rows, fields]）
  const rows = await query(
    `SELECT user_code, client_name, client_ip, status, preset, expires_at, created_at,
            (expires_at <= NOW()) AS is_expired,
            UNIX_TIMESTAMP(expires_at) * 1000 AS expires_at_ms,
            UNIX_TIMESTAMP(created_at) * 1000 AS created_at_ms
     FROM device_auth_requests WHERE user_code = :userCode LIMIT 1`,
    { userCode },
  )
  const request = rows[0]
  if (!request) throw notFound('短码不存在')
  const effectiveStatus = request.status === 'pending' && Number(request.is_expired) === 1
    ? 'expired'
    : request.status
  res.json({
    userCode: request.user_code,
    clientName: request.client_name,
    clientIp: request.client_ip,
    status: effectiveStatus,
    preset: request.preset,
    expiresAt: toIsoTimestamp(request.expires_at_ms, request.expires_at),
    createdAt: toIsoTimestamp(request.created_at_ms, request.created_at),
  })
}

module.exports = {
  ensureDeviceAuthSchema,
  start,
  approve,
  poll,
  info,
  PRESET_SCOPES,
}
