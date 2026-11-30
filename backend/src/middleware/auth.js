const jwt = require('jsonwebtoken')
const env = require('../config/env')
const { query } = require('../config/db')
const { ROLE_GROUPS } = require('../permissions/roles')
const { hasAnyPermission } = require('../permissions/store')
const { forbidden, unauthorized } = require('../utils/http-error')
const { ensureUserLoginColumns } = require('../modules/users/schema')
const { isApiTokenFormat, verifyApiToken, matchApiTokenScope } = require('../modules/api-tokens')

function cookieToken(req) {
  const cookieHeader = req.get('cookie') || ''
  const cookieName = env.sessionCookieName || 'oms_platform_token'
  return cookieHeader
    .split(';')
    .map((part) => part.trim())
    .map((part) => {
      const separator = part.indexOf('=')
      return separator === -1 ? ['', ''] : [part.slice(0, separator), part.slice(separator + 1)]
    })
    .find(([name]) => name === cookieName)?.[1] || ''
}

function requiresOnboarding(user) {
  return ROLE_GROUPS.engineerWorkspace.includes(user?.role) && (Boolean(user.must_change_password) || !Boolean(user.engineer_signature))
}

async function authenticate(req, res, next) {
  try {
    const header = req.get('authorization') || ''
    const bearerToken = header.startsWith('Bearer ') ? header.slice(7).trim() : ''

    if (bearerToken && isApiTokenFormat(bearerToken)) {
      const { user, apiToken } = await verifyApiToken(bearerToken)
      req.user = user
      req.authType = 'api_token'
      req.apiToken = apiToken

      const scopeCheck = matchApiTokenScope(req.method, req.originalUrl || `${req.baseUrl || ''}${req.path || ''}`, apiToken.scopes)
      if (!scopeCheck.allowed) {
        throw forbidden(scopeCheck.reason)
      }

      next()
      return
    }

    const token = bearerToken || cookieToken(req)

    if (!token) {
      throw unauthorized()
    }

    const payload = jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] })
    await ensureUserLoginColumns()
    const users = await query(
      `SELECT id, username, email, login_alias, real_name, phone, role, status, engineer_signature, avatar_path, must_change_password
       FROM users
       WHERE id = :id
       LIMIT 1`,
      { id: payload.sub },
    )

    const user = users[0]
    if (!user || user.status !== 'active') {
      throw unauthorized()
    }

    req.user = user
    req.authType = 'session'
    next()
  } catch (error) {
    if (error.name === 'JsonWebTokenError' || error.name === 'TokenExpiredError') {
      next(unauthorized())
      return
    }

    next(error)
  }
}

function requireApiScope(...requiredScopes) {
  return (req, res, next) => {
    if (req.authType !== 'api_token') {
      next()
      return
    }
    const granted = new Set(req.apiToken?.scopes || [])
    if (requiredScopes.some((scope) => granted.has(scope))) {
      next()
      return
    }
    next(forbidden(`API 令牌缺少所需权限范围：${requiredScopes.join(' 或 ')}`))
  }
}

function requireRoles(...roles) {
  return (req, res, next) => {
    if (!req.user) {
      next(unauthorized())
      return
    }

    if (!roles.includes(req.user.role)) {
      next(forbidden())
      return
    }

    next()
  }
}

function requirePermission(...permissions) {
  return async (req, res, next) => {
    try {
      if (!req.user) {
        next(unauthorized())
        return
      }

      if (!await hasAnyPermission(req.user.role, permissions)) {
        next(forbidden())
        return
      }

      next()
    } catch (error) {
      next(error)
    }
  }
}

function requireEngineerOnboardingComplete(req, res, next) {
  if (!req.user) {
    next(unauthorized())
    return
  }

  if (req.user.must_change_password) {
    next(forbidden('请先修改初始密码'))
    return
  }

  if (ROLE_GROUPS.engineerWorkspace.includes(req.user.role) && !req.user.engineer_signature) {
    next(forbidden('请先补充手写签名'))
    return
  }

  next()
}

module.exports = {
  authenticate,
  requireApiScope,
  requireRoles,
  requirePermission,
  requireEngineerOnboardingComplete,
}
