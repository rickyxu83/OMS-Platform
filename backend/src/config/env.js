const fs = require('fs')
const path = require('path')

const rootDir = path.resolve(__dirname, '../..')
const localEnvPath = path.resolve(rootDir, '.env')

if (fs.existsSync(localEnvPath)) {
  const lines = fs.readFileSync(localEnvPath, 'utf8').split(/\r?\n/)
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed || trimmed.startsWith('#')) continue

    const separator = trimmed.indexOf('=')
    if (separator === -1) continue

    const key = trimmed.slice(0, separator).trim()
    const value = trimmed.slice(separator + 1).trim().replace(/^['"]|['"]$/g, '')
    if (key && process.env[key] === undefined) {
      process.env[key] = value
    }
  }
}

const jwtPlaceholderSecret = 'change-this-secret-in-production'
const nodeEnv = process.env.NODE_ENV || 'development'
const jwtSecret = process.env.JWT_SECRET || jwtPlaceholderSecret

// 只有显式声明 NODE_ENV=development/test 才允许占位密钥；
// 生产环境忘设 NODE_ENV 时不再静默回退到公开默认值（可被用于伪造 token）
const isExplicitDevEnv = ['development', 'test'].includes(process.env.NODE_ENV || '')
if (!isExplicitDevEnv && (!process.env.JWT_SECRET || jwtSecret === jwtPlaceholderSecret)) {
  throw new Error(
    'JWT_SECRET must be set to a non-placeholder value (or set NODE_ENV=development explicitly for local development)',
  )
}

const aiProvider = process.env.AI_PROVIDER || 'anthropic'
function parseCsv(value) {
  return String(value || '')
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean)
}

const env = {
  rootDir,
  nodeEnv,
  port: Number(process.env.PORT || 3000),
  host: process.env.HOST || '127.0.0.1',
  jwtSecret,
  sessionCookieName: process.env.SESSION_COOKIE_NAME || 'oms_platform_token',
  // 管理端前端基础路径（如测试服 /admin，生产留空），用于 API 合成草稿直达链接
  adminBasePath: String(process.env.ADMIN_BASE_PATH || '').trim().replace(/\/+$/, ''),
  // 陌生设备识别的长效设备标记 Cookie（002-login-security 新设备登录提醒）
  deviceCookieName: process.env.DEVICE_COOKIE_NAME || 'oms_device_id',
  sessionCookieDomain: process.env.SESSION_COOKIE_DOMAIN || '',
  corsAllowedOrigins: parseCsv(process.env.CORS_ALLOWED_ORIGINS),
  disableLoginIpRateLimit: process.env.DISABLE_LOGIN_IP_RATE_LIMIT === 'true',
  disableLoginAccountLockout: process.env.DISABLE_LOGIN_ACCOUNT_LOCKOUT === 'true',
  // 天眼查自动获取开关（额度有限，测试服可设 TYC_AUTO_REFRESH_DISABLED=true 关闭，手动点击查看不受影响）
  tycAutoRefreshDisabled: process.env.TYC_AUTO_REFRESH_DISABLED === 'true',
  mrApprovalEmailDomains: parseCsv(process.env.MR_APPROVAL_EMAIL_DOMAINS),
  // 通行密钥（WebAuthn）配置：rpId 为域名主体（如 example.com），origins 覆盖各环境完整 Origin；
  // 未配置 rpId 时通行密钥功能整体关闭（端点 404、前端入口隐藏），属可选增强不阻塞启动
  webauthnRpId: process.env.WEBAUTHN_RP_ID || '',
  webauthnRpName: process.env.WEBAUTHN_RP_NAME || 'OMS Platform',
  webauthnOrigins: parseCsv(process.env.WEBAUTHN_ORIGINS),
  // 暗启动：逗号分隔的禁用模块清单（对应 app.js 挂载点 key），用于生产对半成品模块（MR/考勤/审批/签名）零暴露。
  // 默认空（全挂载）；按需按模块关停，如 FEATURE_MODULES_DISABLED=mr,attendance
  // 考勤 2026-10-20 内测上线：生产已全挂载，backend.env 不再禁用 attendance
  featureModulesDisabled: new Set(parseCsv(process.env.FEATURE_MODULES_DISABLED)),
  uploadDir: process.env.UPLOAD_DIR || 'uploads',
  amapKey: process.env.AMAP_KEY || '',
  ai: {
    workSummaryEnabled: process.env.AI_WORK_SUMMARY_ENABLED === 'true',
    serviceDraftEnabled: process.env.AI_SERVICE_DRAFT_ENABLED === 'true',
    provider: process.env.AI_PROVIDER || 'custom',
    apiUrl: process.env.AI_API_URL || '',
    apiKey: process.env.AI_API_KEY || '',
    model: process.env.AI_MODEL || '',
    maxInputItems: Number(process.env.AI_MAX_INPUT_ITEMS || 200),
    maxWorkContentChars: Number(process.env.AI_MAX_WORK_CONTENT_CHARS || 600),
    summaryTimeoutMs: Number(process.env.AI_SUMMARY_TIMEOUT_MS || 120000),
    summaryRetryAttempts: Number(process.env.AI_SUMMARY_RETRY_ATTEMPTS || 5),
    summaryRetryDelayMs: Number(process.env.AI_SUMMARY_RETRY_DELAY_MS || 3000),
    quoteRecognitionEnabled: process.env.AI_QUOTE_RECOGNITION_ENABLED === 'true',
    quoteTimeoutMs: Number(process.env.AI_QUOTE_TIMEOUT_MS || 90000),
    // 部分模型（如 kimi-for-coding）只允许固定温度；未配置时不下发该参数
    quoteTemperature: process.env.AI_QUOTE_TEMPERATURE === undefined || process.env.AI_QUOTE_TEMPERATURE === ''
      ? null
      : Number(process.env.AI_QUOTE_TEMPERATURE),
    quoteMaxPages: Number(process.env.AI_QUOTE_MAX_PAGES || 3),
    // 智能报表数据集路由：默认启用；AI_REPORT_ROUTER_DISABLED=true 一键回退全量目录旧行为；
    // AI_REPORT_ROUTER_MODEL 可给路由单独配小模型（不配则沿用主模型）
    reportRouterDisabled: process.env.AI_REPORT_ROUTER_DISABLED === 'true',
    reportRouterModel: process.env.AI_REPORT_ROUTER_MODEL || '',
    // 智能报表专用模型（DB 系统设置 ai.reportModel 优先，此为兜底）；留空跟随主模型
    reportModel: process.env.AI_REPORT_MODEL || '',
    // 报表独立通道兜底（跨厂商时连地址+密钥一起配）
    reportApiUrl: process.env.AI_REPORT_API_URL || '',
    reportApiKey: process.env.AI_REPORT_API_KEY || '',
  },
  db: {
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT || 3306),
    user: process.env.DB_USER || 'root',
    password: process.env.DB_PASSWORD || '',
    database: process.env.DB_NAME || 'oms_platform',
    connectionLimit: Number(process.env.DB_CONNECTION_LIMIT || 10),
  },
}

// API 令牌「提交工单」权限总开关（2026-12-23 徐拍板）：默认关闭，仅测试/开发环境
// 在 compose/.env 显式设 OMS_TOKEN_SUBMIT_ENABLED=true 才开启；正式服不设即为关，
// 令牌侧任何配置都无法绕过（签发与运行时双重拦截）。getter 动态读取便于测试切换。
Object.defineProperty(env, 'tokenSubmitEnabled', {
  enumerable: true,
  get: () => process.env.OMS_TOKEN_SUBMIT_ENABLED === 'true',
})

module.exports = env
