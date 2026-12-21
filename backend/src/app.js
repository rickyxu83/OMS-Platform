const express = require('express')
const cors = require('cors')
const helmet = require('helmet')
const path = require('path')
const env = require('./config/env')
const { pool } = require('./config/db')
const { authenticate, requireEngineerOnboardingComplete } = require('./middleware/auth')
const { auditLogger } = require('./middleware/audit')
const { errorHandler, notFoundHandler } = require('./middleware/error-handler')
const { simplifyInput } = require('./middleware/simplify-input')
const { skillUpgradeNotice } = require('./middleware/skill-upgrade-notice')

const authRoutes = require('./modules/auth/routes')
const apiTokenRoutes = require('./modules/api-tokens/routes')
const announcementRoutes = require('./modules/announcements/routes')
const attendanceRoutes = require('./modules/attendance/routes')
const auditLogRoutes = require('./modules/audit-logs/routes')
const approvalTaskRoutes = require('./modules/approval-tasks/routes')
const customerRoutes = require('./modules/customers/routes')
const deviceRoutes = require('./modules/devices/routes')
const deviceModelCatalogRoutes = require('./modules/device-model-catalog/routes')
const skillRoutes = require('./modules/skill/routes')
const deviceAuthRoutes = require('./modules/device-auth/routes')
const maintenancePartyRoutes = require('./modules/maintenance-parties/routes')
const fileRoutes = require('./modules/files/routes')
const geoRoutes = require('./modules/geo/routes')
const inspectionScheduleRoutes = require('./modules/inspection-schedules/routes')
const mrRoutes = require('./modules/mr/routes')
const reportRoutes = require('./modules/report/routes')
const { initializeDeviceModelCatalog } = require('./modules/device-model-catalog')
const roleRoutes = require('./modules/roles/routes')
const serviceOrderRoutes = require('./modules/service-orders/routes')
const customerSignatureRequestRoutes = require('./modules/service-orders/public-routes')
const settingsRoutes = require('./modules/settings/routes')
const userSignatureRequestRoutes = require('./modules/user-signature/public-routes')
const userRoutes = require('./modules/users/routes')
const techIntelRoutes = require('./modules/tech-intel/routes')
const erpIntegrationRoutes = require('./modules/erp-integration/routes')

const developmentOrigins = env.nodeEnv === 'production' ? [] : [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:5174',
  'http://127.0.0.1:5174',
]
const allowedOrigins = new Set([
  ...developmentOrigins,
  ...env.corsAllowedOrigins,
])

const corsOptions = {
  credentials: true,
  origin(origin, callback) {
    if (!origin || allowedOrigins.has(origin)) {
      callback(null, true)
      return
    }
    callback(null, false)
  },
}

const app = express()
const uploadRoot = path.isAbsolute(env.uploadDir) ? env.uploadDir : path.resolve(env.rootDir, env.uploadDir)

app.disable('x-powered-by')
// 信任最近 N 跳反向代理，避免伪造 X-Forwarded-For 绕过基于 IP 的限流。
// 生产为单层 Caddy → 默认 1；测试服为「外层 Caddy 网关 → 项目 Caddy」双层 → 设 TRUST_PROXY=2。
// 注意：审计日志中出现 Cloudflare IP（104.28.0.0/16）是访问者的 WARP 代理出口，
// 并非服务端多了 CF 代理层，不要据此调大 TRUST_PROXY。
const trustProxyHops = Number.parseInt(process.env.TRUST_PROXY || '', 10)
app.set('trust proxy', Number.isInteger(trustProxyHops) && trustProxyHops > 0 ? trustProxyHops : 1)
app.use(helmet())
app.use(cors(corsOptions))
app.use(express.json({ limit: '10mb' }))
app.use(express.urlencoded({ extended: true }))
app.use(simplifyInput)
app.use(skillUpgradeNotice)
app.use('/api/v1/avatars', express.static(path.join(uploadRoot, 'avatars'), {
  setHeaders(res) {
    // 防止历史遗留的非图片文件被浏览器嗅探/渲染为 HTML
    res.set('X-Content-Type-Options', 'nosniff')
    res.set('Content-Security-Policy', "default-src 'none'")
  },
}))

app.get('/api/v1/health', async (_req, res) => {
  await pool.query('SELECT 1')
  res.json({ ok: true })
})

pool
  .query('SELECT 1')
  .then(() => initializeDeviceModelCatalog())
  .catch((error) => {
    console.error('[device-model-catalog] Initialization failed', error)
  })

app.use('/api/v1/auth', authRoutes)
app.use('/api/v1/api-tokens', auditLogger, authenticate, apiTokenRoutes)
app.use('/api/v1/customer-signature-requests', customerSignatureRequestRoutes)
if (!env.featureModulesDisabled.has('user-signature')) app.use('/api/v1/user-signature', userSignatureRequestRoutes)
app.use('/api/v1/announcements', auditLogger, authenticate, announcementRoutes)
if (!env.featureModulesDisabled.has('attendance')) app.use('/api/v1/attendance', auditLogger, authenticate, requireEngineerOnboardingComplete, attendanceRoutes)
app.use('/api/v1/users', auditLogger, authenticate, userRoutes)
app.use('/api/v1/customers', auditLogger, authenticate, requireEngineerOnboardingComplete, customerRoutes)
app.use('/api/v1/tech-intel', auditLogger, authenticate, requireEngineerOnboardingComplete, techIntelRoutes)
app.use('/api/v1/erp', auditLogger, authenticate, requireEngineerOnboardingComplete, erpIntegrationRoutes)
app.use('/api/v1/devices', auditLogger, authenticate, requireEngineerOnboardingComplete, deviceRoutes)
app.use('/api/v1/device-model-catalog', authenticate, requireEngineerOnboardingComplete, deviceModelCatalogRoutes)
app.use('/api/v1/skill', auditLogger, authenticate, skillRoutes)
app.use('/api/v1/device-auth', auditLogger, deviceAuthRoutes)
app.use('/api/v1/maintenance-parties', auditLogger, authenticate, requireEngineerOnboardingComplete, maintenancePartyRoutes)
app.use('/api/v1/geo', auditLogger, authenticate, requireEngineerOnboardingComplete, geoRoutes)
app.use('/api/v1/inspection-schedules', auditLogger, authenticate, requireEngineerOnboardingComplete, inspectionScheduleRoutes)
if (!env.featureModulesDisabled.has('mr')) app.use('/api/v1/mr', auditLogger, authenticate, requireEngineerOnboardingComplete, mrRoutes)
if (!env.featureModulesDisabled.has('report')) app.use('/api/v1/report', auditLogger, authenticate, requireEngineerOnboardingComplete, reportRoutes)
if (!env.featureModulesDisabled.has('approval-tasks')) app.use('/api/v1/approval-tasks', auditLogger, authenticate, requireEngineerOnboardingComplete, approvalTaskRoutes)
app.use('/api/v1/service-orders', auditLogger, authenticate, requireEngineerOnboardingComplete, serviceOrderRoutes)
app.use('/api/v1/files', auditLogger, authenticate, requireEngineerOnboardingComplete, fileRoutes)
app.use('/api/v1/settings', auditLogger, authenticate, requireEngineerOnboardingComplete, settingsRoutes)
app.use('/api/v1/audit-logs', auditLogger, authenticate, requireEngineerOnboardingComplete, auditLogRoutes)
app.use('/api/v1/roles', auditLogger, authenticate, requireEngineerOnboardingComplete, roleRoutes)

app.use(notFoundHandler)
app.use(errorHandler)

module.exports = app
