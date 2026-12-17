const {
  listTechIntel,
  getTechIntelDetail,
  listSubscriptions,
  refreshTechIntel,
} = require('../../services/tech-intel')
const { notFound } = require('../../utils/http-error')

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

async function refresh(_req, res) {
  const result = await refreshTechIntel()
  res.json({ ok: true, ...result })
}

module.exports = {
  list,
  detail,
  subscriptions,
  refresh,
}
