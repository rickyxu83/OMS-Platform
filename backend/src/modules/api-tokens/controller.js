const { query } = require('../../config/db')
const env = require('../../config/env')
const { badRequest, forbidden, notFound } = require('../../utils/http-error')
const {
  ensureApiTokensTable,
  createApiToken,
  revokeApiToken,
  updateApiTokenScopes,
  listApiTokens,
  DEFAULT_TTL_DAYS,
  MAX_TTL_DAYS,
  ALL_API_TOKEN_SCOPES,
  PHASE1_ISSUABLE_SCOPES,
} = require('./index')

const MAX_ACTIVE_TOKENS_PER_USER = 10

// 令牌管理仅允许网页会话（JWT）认证：API 令牌不得用于生成/吊销令牌，防止令牌自我扩散与提权
function requireSessionAuth(req, res, next) {
  if (req.authType !== 'session') {
    next(forbidden('API 令牌不能用于管理令牌，请通过网页登录后操作'))
    return
  }
  next()
}

async function listMine(req, res, next) {
  try {
    const items = await listApiTokens({ userId: req.user.id })
    res.json({
      items,
      // 提交工单 scope 仅在环境开关开启时可签发（徐 2026-12-23 拍板：测试环境开、正式服关）
      issuableScopes: env.tokenSubmitEnabled ? ALL_API_TOKEN_SCOPES : PHASE1_ISSUABLE_SCOPES,
      submitScopeEnabled: env.tokenSubmitEnabled,
      defaults: { ttlDays: DEFAULT_TTL_DAYS, maxTtlDays: MAX_TTL_DAYS },
    })
  } catch (error) {
    next(error)
  }
}

async function createMine(req, res, next) {
  try {
    const { name, scopes, ttlDays } = req.body || {}

    await ensureApiTokensTable()
    const countRows = await query(
      `SELECT COUNT(*) AS active_count
       FROM api_tokens
       WHERE user_id = :userId AND status = 'active' AND expires_at > NOW()`,
      { userId: req.user.id },
    )
    if (Number(countRows[0]?.active_count || 0) >= MAX_ACTIVE_TOKENS_PER_USER) {
      throw badRequest(`每位用户最多同时持有 ${MAX_ACTIVE_TOKENS_PER_USER} 枚有效令牌，请先吊销不再使用的令牌`)
    }

    let token
    try {
      token = await createApiToken({
        userId: req.user.id,
        name,
        scopes,
        ttlDays: ttlDays === undefined || ttlDays === null ? DEFAULT_TTL_DAYS : ttlDays,
        createdBy: req.user.id,
        allowSubmit: env.tokenSubmitEnabled,
      })
    } catch (storeError) {
      // store 抛出的均为入参校验错误，映射为 400
      throw badRequest(storeError.message)
    }

    // plainToken 仅此一次随响应返回，绝不落库、不回显列表
    res.status(201).json({ ok: true, token })
  } catch (error) {
    next(error)
  }
}

async function revokeMine(req, res, next) {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      throw badRequest('令牌 ID 无效')
    }

    await ensureApiTokensTable()
    const rows = await query(
      `SELECT id, user_id, status FROM api_tokens WHERE id = :id LIMIT 1`,
      { id },
    )
    const row = rows[0]
    // 非本人令牌一律按不存在处理，不暴露他人令牌的存在性
    if (!row || Number(row.user_id) !== Number(req.user.id)) {
      throw notFound('令牌不存在')
    }

    const result = await revokeApiToken(id)
    res.json({ ok: true, revoked: result.revoked })
  } catch (error) {
    next(error)
  }
}

async function updateMine(req, res, next) {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id <= 0) {
      throw badRequest('令牌 ID 无效')
    }
    const { scopes } = req.body || {}

    await ensureApiTokensTable()
    const rows = await query(
      `SELECT id, user_id, status FROM api_tokens WHERE id = :id LIMIT 1`,
      { id },
    )
    const row = rows[0]
    // 非本人令牌一律按不存在处理，不暴露他人令牌的存在性
    if (!row || Number(row.user_id) !== Number(req.user.id)) {
      throw notFound('令牌不存在')
    }
    if (row.status !== 'active') {
      throw badRequest('只能修改有效令牌的权限范围')
    }

    try {
      const updated = await updateApiTokenScopes(id, scopes, { allowSubmit: env.tokenSubmitEnabled })
      res.json({ ok: true, id: updated.id, scopes: updated.scopes, submitScopeEnabled: env.tokenSubmitEnabled })
    } catch (storeError) {
      // store 抛出的均为入参校验错误，映射为 400
      throw badRequest(storeError.message)
    }
  } catch (error) {
    next(error)
  }
}

module.exports = {
  MAX_ACTIVE_TOKENS_PER_USER,
  requireSessionAuth,
  listMine,
  createMine,
  updateMine,
  revokeMine,
}
