// 技能包升级提示夹带中间件（2026-12-10 佬拍板）：在指定高频只读接口的 JSON 响应顶层
// 加 skillUpgrade 字段（latestVersion + message），让老技能包（无自检代码）也能收到升级提示。
// 仅当请求未带「我已是新版」标识时才加；服务端配置开关 SKILL_UPGRADE_NOTICE=on/off 默认 on。
const { getSkillUpgradePayload } = require('../modules/skill/upgrade-payload')

// 夹带目标接口（方法+路径前缀）：工单草稿列表、假勤 delegates、加班可申请列表
const TARGETS = [
  { method: 'GET', pattern: /^\/api\/v1\/service-orders\/draft\/self-report/ },
  { method: 'GET', pattern: /^\/api\/v1\/attendance\/delegates/ },
  { method: 'GET', pattern: /^\/api\/v1\/attendance\/overtime\/service-orders/ },
]

function skillUpgradeNotice(req, res, next) {
  if (process.env.SKILL_UPGRADE_NOTICE === 'off') return next()
  const method = String(req.method || '').toUpperCase()
  const pathname = String(req.originalUrl || `${req.baseUrl || ''}${req.path || ''}`).split('?')[0]
  const matched = TARGETS.some((target) => target.method === method && target.pattern.test(pathname))
  if (!matched) return next()

  // 「我已是新版」标识：新版 CLI 自检请求头 X-Skill-Version（有就不夹带，字段对新版 CLI 无害）
  const skillVersion = String(req.get('x-skill-version') || '').trim()
  if (skillVersion) return next()

  const payload = getSkillUpgradePayload()
  if (!payload) return next()

  const originalJson = res.json.bind(res)
  res.json = function (body) {
    if (body && typeof body === 'object' && !Array.isArray(body) && !body.skillUpgrade) {
      body.skillUpgrade = payload
    }
    return originalJson(body)
  }
  next()
}

module.exports = { skillUpgradeNotice }
