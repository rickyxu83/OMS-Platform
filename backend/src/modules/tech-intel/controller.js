const {
  listTechIntel,
  getTechIntelDetail,
  listSubscriptions,
  refreshTechIntel,
  updateSubscriptionReview,
  createManualSubscription,
} = require('../../services/tech-intel')
const { badRequest, notFound } = require('../../utils/http-error')

async function list(req, res) {
  const result = await listTechIntel({
    limit: req.query.limit,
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

async function subscriptions(_req, res) {
  const items = await listSubscriptions()
  res.json({ items })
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
  subscriptions,
  createSubscription,
  reviewSubscription,
  refresh,
}
