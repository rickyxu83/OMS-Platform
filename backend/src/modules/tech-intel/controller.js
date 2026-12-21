const {
  listTechIntel,
  getTechIntelDetail,
  listSubscriptions,
  listSourceHealth,
  refreshTechIntel,
  updateSubscriptionReview,
  createManualSubscription,
} = require('../../services/tech-intel')
const { query } = require('../../config/db')
const { badRequest, notFound } = require('../../utils/http-error')

async function list(req, res) {
  const result = await listTechIntel({
    limit: req.query.limit,
    page: req.query.page,
    pageSize: req.query.pageSize,
    sortBy: String(req.query.sortBy || '').trim(),
    sortDir: String(req.query.sortDir || '').trim(),
    preset: String(req.query.preset || '').trim(),
    severity: String(req.query.severity || '').trim(),
    category: String(req.query.category || '').trim(),
    vendor: String(req.query.vendor || '').trim(),
    onlyAffected: ['1', 'true', 'yes'].includes(String(req.query.onlyAffected || '').toLowerCase()),
  })
  res.json(result)
}

async function detail(req, res) {
  const item = await getTechIntelDetail(Number(req.params.id))
  if (!item) throw notFound('情报记录不存在')
  res.json({ item })
}

// 单条误报反馈（2026-12-17 佬拍板）：工程师在情报详情页点「误报/不适用」，沉淀排除词表
async function feedback(req, res) {
  const id = Number(req.params.id)
  const action = String(req.body?.action || '').trim()
  const note = String(req.body?.note || '').trim().slice(0, 500)
  if (!['false_positive', 'not_applicable'].includes(action)) throw badRequest('反馈类型不正确')
  const item = await getTechIntelDetail(id)
  if (!item) throw notFound('情报记录不存在')
  await query(
    `INSERT INTO tech_intel_feedback (item_id, user_id, action, note)
     VALUES (:id, :userId, :action, :note)
     ON DUPLICATE KEY UPDATE action = VALUES(action), note = VALUES(note), created_at = NOW()`,
    { id, userId: req.user.id, action, note },
  )
  res.json({ ok: true })
}

async function subscriptions(_req, res) {
  const items = await listSubscriptions()
  const sourceHealth = await listSourceHealth()
  res.json({ items, sourceHealth })
}

async function createSubscription(req, res) {
  try {
    const item = await createManualSubscription({
      displayName: req.body?.displayName,
      category: req.body?.category,
      aliases: req.body?.aliases,
    })
    res.status(201).json({ item })
  } catch (err) {
    throw badRequest(err.message || '新增监控关键词失败')
  }
}

async function reviewSubscription(req, res) {
  const action = String(req.body?.action || '').trim()
  if (!['confirm', 'block', 'enable'].includes(action)) {
    throw badRequest('action 仅支持 confirm / block / enable')
  }
  const item = await updateSubscriptionReview(Number(req.params.id), action)
  if (!item) throw notFound('订阅关键词不存在')
  res.json({ item })
}

async function refresh(_req, res) {
  const result = await refreshTechIntel()
  res.json({ ok: true, ...result })
}

module.exports = {
  list,
  detail,
  feedback,
  subscriptions,
  createSubscription,
  reviewSubscription,
  refresh,
}
