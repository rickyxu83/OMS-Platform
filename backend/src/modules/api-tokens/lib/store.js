const crypto = require('crypto')
const { query } = require('../../../config/db')
const { unauthorized } = require('../../../utils/http-error')
const { ensureUserLoginColumns } = require('../../users/schema')
const { normalizeScopes, parseStoredScopes } = require('./scopes')

const API_TOKEN_PREFIX = 'oms_pat_'
const DEFAULT_TTL_DAYS = 90
const MAX_TTL_DAYS = 365
// 永不过期令牌：api_tokens.expires_at 为 NOT NULL DATETIME，用 MySQL 最大值兜底
const NEVER_EXPIRES_AT = '9999-12-31 23:59:59'

let apiTokensTableReady = false

function isApiTokenFormat(token) {
  return typeof token === 'string' && token.startsWith(API_TOKEN_PREFIX) && token.length > API_TOKEN_PREFIX.length
}

function hashApiToken(token) {
  return crypto.createHash('sha256').update(String(token || '')).digest('hex')
}

function generatePlainApiToken() {
  return `${API_TOKEN_PREFIX}${crypto.randomBytes(32).toString('base64url')}`
}

function tokenDisplayPrefix(plainToken) {
  return String(plainToken || '').slice(0, 16)
}

// MySQL 会话时区固定 +08:00，DATETIME 返回无时区标记字符串；容器时区为 UTC，
// 直接 new Date() 会偏移 8 小时（见 auth/controller.js 与 service-orders/controller.js 历史事故）。
function isMysqlDateTimeExpired(mysqlDateTime, nowMs = Date.now()) {
  if (!mysqlDateTime) return true
  const raw = String(mysqlDateTime).trim().replace(' ', 'T')
  const normalized = /[+-]\d{2}:\d{2}$|Z$/i.test(raw) ? raw : `${raw}+08:00`
  const expiresMs = new Date(normalized).getTime()
  if (!Number.isFinite(expiresMs)) return true
  return expiresMs <= nowMs
}

async function ensureApiTokensTable() {
  if (apiTokensTableReady) return
  await query(
    `CREATE TABLE IF NOT EXISTS api_tokens (
      id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
      user_id BIGINT UNSIGNED NOT NULL,
      name VARCHAR(128) NOT NULL,
      token_prefix VARCHAR(24) NOT NULL,
      token_hash CHAR(64) NOT NULL,
      scopes_json VARCHAR(512) NOT NULL,
      status ENUM('active', 'revoked', 'expired') NOT NULL DEFAULT 'active',
      expires_at DATETIME NOT NULL,
      last_used_at DATETIME NULL,
      revoked_at DATETIME NULL,
      created_by BIGINT UNSIGNED NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uq_api_tokens_token_hash (token_hash),
      KEY idx_api_tokens_user_status (user_id, status),
      KEY idx_api_tokens_expires_at (expires_at),
      CONSTRAINT fk_api_tokens_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE,
      CONSTRAINT fk_api_tokens_created_by FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )
  apiTokensTableReady = true
}

function resetTableReadyForTests() {
  apiTokensTableReady = false
}

async function createApiToken({
  userId,
  name,
  scopes = ['orders:read', 'orders:draft'],
  ttlDays = DEFAULT_TTL_DAYS,
  createdBy = null,
  allowSubmit = false,
}) {
  const normalizedUserId = Number(userId)
  if (!Number.isInteger(normalizedUserId) || normalizedUserId <= 0) {
    throw new Error('userId 必须为正整数')
  }

  const normalizedName = String(name || '').trim()
  if (!normalizedName) {
    throw new Error('令牌名称不能为空')
  }
  if (normalizedName.length > 128) {
    throw new Error('令牌名称不能超过 128 个字符')
  }

  const neverExpires = String(ttlDays || '').trim().toLowerCase() === 'never'
  let ttlSeconds = null
  if (!neverExpires) {
    const normalizedTtlDays = Number(ttlDays)
    if (!Number.isFinite(normalizedTtlDays) || normalizedTtlDays <= 0 || normalizedTtlDays > MAX_TTL_DAYS) {
      throw new Error(`有效期天数必须在 1 到 ${MAX_TTL_DAYS} 之间，或传入 'never' 表示永不过期`)
    }
    ttlSeconds = Math.round(normalizedTtlDays * 24 * 60 * 60)
  }

  const normalizedScopes = normalizeScopes(scopes, { allowSubmit })

  await ensureApiTokensTable()
  const users = await query(
    `SELECT id, username, real_name, role, status
     FROM users
     WHERE id = :userId
     LIMIT 1`,
    { userId: normalizedUserId },
  )
  const targetUser = users[0]
  if (!targetUser || targetUser.status !== 'active') {
    throw new Error('目标用户不存在或未启用')
  }

  const plainToken = generatePlainApiToken()
  const tokenHash = hashApiToken(plainToken)
  const prefix = tokenDisplayPrefix(plainToken)

  const insertResult = await query(
    `INSERT INTO api_tokens (
       user_id, name, token_prefix, token_hash, scopes_json, status, expires_at, created_by
     )
     VALUES (
       :userId, :name, :tokenPrefix, :tokenHash, :scopesJson, 'active',
       ${neverExpires ? `'${NEVER_EXPIRES_AT}'` : 'DATE_ADD(NOW(), INTERVAL :ttlSeconds SECOND)'}, :createdBy
     )`,
    {
      userId: normalizedUserId,
      name: normalizedName,
      tokenPrefix: prefix,
      tokenHash,
      scopesJson: JSON.stringify(normalizedScopes),
      ...(neverExpires ? {} : { ttlSeconds }),
      createdBy: createdBy || normalizedUserId,
    },
  )

  const rows = await query(
    `SELECT id, user_id, name, token_prefix, scopes_json, status, expires_at, created_at
     FROM api_tokens
     WHERE id = :id
     LIMIT 1`,
    { id: insertResult.insertId },
  )
  const row = rows[0]

  return {
    id: row.id,
    userId: row.user_id,
    username: targetUser.username,
    realName: targetUser.real_name,
    role: targetUser.role,
    name: row.name,
    tokenPrefix: row.token_prefix,
    scopes: parseStoredScopes(row.scopes_json),
    status: row.status,
    expiresAt: row.expires_at,
    createdAt: row.created_at,
    // 明文仅在签发返回这一次，绝不落库
    plainToken,
  }
}

async function verifyApiToken(plainToken) {
  if (!isApiTokenFormat(plainToken)) {
    throw unauthorized('API 令牌格式无效')
  }

  await ensureApiTokensTable()
  const tokenHash = hashApiToken(plainToken)
  const rows = await query(
    `SELECT id, user_id, name, token_prefix, scopes_json, status, expires_at, last_used_at
     FROM api_tokens
     WHERE token_hash = :tokenHash
     LIMIT 1`,
    { tokenHash },
  )

  const tokenRow = rows[0]
  if (!tokenRow) {
    throw unauthorized('API 令牌无效')
  }

  if (tokenRow.status === 'revoked') {
    throw unauthorized('API 令牌已吊销')
  }

  if (tokenRow.status === 'expired' || isMysqlDateTimeExpired(tokenRow.expires_at)) {
    if (tokenRow.status === 'active') {
      query(
        `UPDATE api_tokens
         SET status = 'expired', updated_at = CURRENT_TIMESTAMP
         WHERE id = :id AND status = 'active'`,
        { id: tokenRow.id },
      ).catch(() => {})
    }
    throw unauthorized('API 令牌已过期')
  }

  if (tokenRow.status !== 'active') {
    throw unauthorized('API 令牌不可用')
  }

  await ensureUserLoginColumns()
  const users = await query(
    `SELECT id, username, email, login_alias, real_name, phone, role, status, engineer_signature, avatar_path, must_change_password
     FROM users
     WHERE id = :id
     LIMIT 1`,
    { id: tokenRow.user_id },
  )
  const user = users[0]
  if (!user || user.status !== 'active') {
    throw unauthorized('API 令牌关联账号不存在或已停用')
  }

  query(
    `UPDATE api_tokens
     SET last_used_at = CURRENT_TIMESTAMP
     WHERE id = :id`,
    { id: tokenRow.id },
  ).catch(() => {})

  return {
    user,
    apiToken: {
      id: tokenRow.id,
      name: tokenRow.name,
      tokenPrefix: tokenRow.token_prefix,
      scopes: parseStoredScopes(tokenRow.scopes_json),
      expiresAt: tokenRow.expires_at,
    },
  }
}

async function revokeApiToken(tokenId) {
  const normalizedId = Number(tokenId)
  if (!Number.isInteger(normalizedId) || normalizedId <= 0) {
    throw new Error('tokenId 必须为正整数')
  }
  await ensureApiTokensTable()
  const result = await query(
    `UPDATE api_tokens
     SET status = 'revoked',
         revoked_at = CURRENT_TIMESTAMP,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = :id AND status <> 'revoked'`,
    { id: normalizedId },
  )
  return {
    id: normalizedId,
    revoked: Number(result.affectedRows || 0) > 0,
  }
}

// 更新令牌权限范围（2026-12-23 徐拍板：现有令牌不自动获得提交权限，需手动开启/关闭）
async function updateApiTokenScopes(tokenId, scopes, { allowSubmit = false } = {}) {
  const normalizedId = Number(tokenId)
  if (!Number.isInteger(normalizedId) || normalizedId <= 0) {
    throw new Error('tokenId 必须为正整数')
  }
  const normalizedScopes = normalizeScopes(scopes, { allowSubmit })
  await ensureApiTokensTable()
  await query(
    `UPDATE api_tokens
     SET scopes_json = :scopesJson,
         updated_at = CURRENT_TIMESTAMP
     WHERE id = :id AND status = 'active'`,
    { id: normalizedId, scopesJson: JSON.stringify(normalizedScopes) },
  )
  return { id: normalizedId, scopes: normalizedScopes }
}

async function listApiTokens({ userId = null } = {}) {
  await ensureApiTokensTable()
  const rows = await query(
    `SELECT t.id, t.user_id, u.username, u.real_name, u.role,
            t.name, t.token_prefix, t.scopes_json, t.status,
            t.expires_at, t.last_used_at, t.revoked_at, t.created_at
     FROM api_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE (:userId IS NULL OR t.user_id = :userId)
     ORDER BY t.id DESC`,
    { userId: userId ? Number(userId) : null },
  )
  return rows.map((row) => ({
    id: row.id,
    userId: row.user_id,
    username: row.username,
    realName: row.real_name,
    role: row.role,
    name: row.name,
    tokenPrefix: row.token_prefix,
    scopes: parseStoredScopes(row.scopes_json),
    status: row.status === 'active' && isMysqlDateTimeExpired(row.expires_at) ? 'expired' : row.status,
    expiresAt: row.expires_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
    createdAt: row.created_at,
  }))
}

module.exports = {
  API_TOKEN_PREFIX,
  DEFAULT_TTL_DAYS,
  MAX_TTL_DAYS,
  NEVER_EXPIRES_AT,
  isApiTokenFormat,
  hashApiToken,
  generatePlainApiToken,
  isMysqlDateTimeExpired,
  ensureApiTokensTable,
  resetTableReadyForTests,
  createApiToken,
  verifyApiToken,
  revokeApiToken,
  updateApiTokenScopes,
  listApiTokens,
}
