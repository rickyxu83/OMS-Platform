const API_TOKEN_SCOPES = Object.freeze({
  ORDERS_READ: 'orders:read',
  ORDERS_DRAFT: 'orders:draft',
  ORDERS_SUBMIT: 'orders:submit',
  ATTENDANCE_CREATE: 'attendance:create',
  DEVICES_CREATE: 'devices:create',
})

const ALL_API_TOKEN_SCOPES = Object.freeze([
  API_TOKEN_SCOPES.ORDERS_READ,
  API_TOKEN_SCOPES.ORDERS_DRAFT,
  API_TOKEN_SCOPES.ORDERS_SUBMIT,
  API_TOKEN_SCOPES.ATTENDANCE_CREATE,
  API_TOKEN_SCOPES.DEVICES_CREATE,
])

// 第一期仅开放只读与草稿两档；orders:submit 预留在三档体系中，第二期按需解禁签发；
// attendance:create 为假勤「一句话请假」接入（2026-12-07 佬拍板），放行自助签发；
// devices:create 为设备新增接入（2026-12-10 佬拍板），放行自助签发
const PHASE1_ISSUABLE_SCOPES = Object.freeze([
  API_TOKEN_SCOPES.ORDERS_READ,
  API_TOKEN_SCOPES.ORDERS_DRAFT,
  API_TOKEN_SCOPES.ATTENDANCE_CREATE,
  API_TOKEN_SCOPES.DEVICES_CREATE,
])

const ALL_SCOPE_SET = new Set(ALL_API_TOKEN_SCOPES)
const PHASE1_SCOPE_SET = new Set(PHASE1_ISSUABLE_SCOPES)

// 显式白名单（默认拒绝）：仅放行与工单三档 scope 直接对应的端点与方法。
// 每条规则声明满足其中任意一个 scope 即可放行；未命中任何规则的端点对 API 令牌一律 403。
const API_SCOPE_RULES = Object.freeze([
  {
    method: 'GET',
    pattern: /^\/api\/v1\/auth\/me$/,
    anyOf: ALL_API_TOKEN_SCOPES,
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/customers$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/customers\/\d+$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/customers\/\d+\/devices$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/service-orders$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/service-orders\/\d+$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/service-orders\/customer-signature\/latest$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/service-orders\/draft\/self-report$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_READ, API_TOKEN_SCOPES.ORDERS_DRAFT],
  },
  {
    method: 'PUT',
    pattern: /^\/api\/v1\/service-orders\/draft\/self-report$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_DRAFT],
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/service-orders\/draft\/compose$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_DRAFT],
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/v1\/service-orders\/draft\/self-report$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_DRAFT],
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/service-orders\/self-report$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_SUBMIT],
  },
  {
    method: 'PUT',
    pattern: /^\/api\/v1\/service-orders\/\d+\/self-report$/,
    anyOf: [API_TOKEN_SCOPES.ORDERS_SUBMIT],
  },
  // 假勤「一句话请假」（2026-12-07 佬拍板）：创建草稿 + 提交进审批，两步分开
  {
    method: 'POST',
    pattern: /^\/api\/v1\/attendance\/requests$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/attendance\/requests\/\d+\/submit$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  // 加班申请与代理人名单放行（2026-12-09 佬拍板补全）：仅本人数据、不新增 scope
  {
    method: 'GET',
    pattern: /^\/api\/v1\/attendance\/delegates$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/attendance\/overtime\/service-orders$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/attendance\/overtime\/service-orders\/\d+\/apply$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  // 假勤二期（2026-12-10 佬拍板）：查我的申请 + 撤回 + 删除（仅草稿/已撤回状态可删）
  {
    method: 'GET',
    pattern: /^\/api\/v1\/attendance\/requests$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/attendance\/requests\/\d+$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  {
    method: 'POST',
    pattern: /^\/api\/v1\/attendance\/requests\/\d+\/withdraw$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  {
    method: 'DELETE',
    pattern: /^\/api\/v1\/attendance\/requests\/\d+$/,
    anyOf: [API_TOKEN_SCOPES.ATTENDANCE_CREATE],
  },
  // 技能包分发只读端点（2026-12-10 佬拍板）：任一有效令牌可读，不新增 scope
  {
    method: 'GET',
    pattern: /^\/api\/v1\/skill\/version$/,
    anyOf: ALL_API_TOKEN_SCOPES,
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/skill\/package$/,
    anyOf: ALL_API_TOKEN_SCOPES,
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/skill\/download$/,
    anyOf: ALL_API_TOKEN_SCOPES,
  },
  // 设备新增接入（2026-12-10 佬拍板）：新增设备 + 查重/查询 + 目录查询（近似匹配用）
  {
    method: 'POST',
    pattern: /^\/api\/v1\/devices$/,
    anyOf: [API_TOKEN_SCOPES.DEVICES_CREATE],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/devices$/,
    anyOf: [API_TOKEN_SCOPES.DEVICES_CREATE],
  },
  {
    method: 'GET',
    pattern: /^\/api\/v1\/device-model-catalog\/suggestions$/,
    anyOf: [API_TOKEN_SCOPES.DEVICES_CREATE],
  },
])

function normalizePathname(rawUrl = '') {
  const withoutQuery = String(rawUrl || '').split('?')[0].trim()
  if (!withoutQuery) return '/'
  if (withoutQuery.length > 1) {
    return withoutQuery.replace(/\/+$/, '') || '/'
  }
  return withoutQuery
}

function normalizeScopes(rawScopes, { allowSubmit = false } = {}) {
  const list = Array.isArray(rawScopes)
    ? rawScopes
    : String(rawScopes || '')
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean)

  const unique = [...new Set(list.map((item) => String(item || '').trim()).filter(Boolean))]
  if (!unique.length) {
    throw new Error('至少需要指定一个权限范围（scope）')
  }

  const allowedSet = allowSubmit ? ALL_SCOPE_SET : PHASE1_SCOPE_SET
  for (const scope of unique) {
    if (!ALL_SCOPE_SET.has(scope)) {
      throw new Error(`未知的 API 令牌权限范围：${scope}`)
    }
    if (!allowedSet.has(scope)) {
      throw new Error(`当前阶段不允许签发权限范围：${scope}`)
    }
  }

  return unique
}

function parseStoredScopes(scopesJson) {
  if (Array.isArray(scopesJson)) {
    return scopesJson.filter((scope) => ALL_SCOPE_SET.has(scope))
  }
  if (!scopesJson || typeof scopesJson !== 'string') return []
  try {
    const parsed = JSON.parse(scopesJson)
    if (!Array.isArray(parsed)) return []
    return [...new Set(parsed.filter((scope) => ALL_SCOPE_SET.has(scope)))]
  } catch {
    return []
  }
}

function matchApiTokenScope(method, originalUrl, grantedScopes = []) {
  const normalizedMethod = String(method || '').toUpperCase()
  const pathname = normalizePathname(originalUrl)
  const rule = API_SCOPE_RULES.find(
    (item) => item.method === normalizedMethod && item.pattern.test(pathname),
  )

  if (!rule) {
    return {
      allowed: false,
      reason: 'API 令牌无权访问该接口',
      requiredScopes: [],
    }
  }

  const granted = new Set(Array.isArray(grantedScopes) ? grantedScopes : [])
  const ok = rule.anyOf.some((scope) => granted.has(scope))
  if (ok) {
    return {
      allowed: true,
      reason: '',
      requiredScopes: [...rule.anyOf],
    }
  }

  return {
    allowed: false,
    reason: `API 令牌缺少所需权限范围：${rule.anyOf.join(' 或 ')}`,
    requiredScopes: [...rule.anyOf],
  }
}

module.exports = {
  API_TOKEN_SCOPES,
  ALL_API_TOKEN_SCOPES,
  PHASE1_ISSUABLE_SCOPES,
  normalizeScopes,
  parseStoredScopes,
  matchApiTokenScope,
}
