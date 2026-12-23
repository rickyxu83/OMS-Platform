const fs = require('fs')
const path = require('path')
const bcrypt = require('bcrypt')
const multer = require('multer')
const env = require('../../config/env')
const { query } = require('../../config/db')
const { badRequest, notFound, unauthorized } = require('../../utils/http-error')
const { isValidNormalizedPhone, normalizePhoneNumber } = require('../../utils/phone')
const { buildLikeSearch } = require('../../utils/chinese')
const { validateSignature } = require('../../utils/signature')
const { ALL_ROLES } = require('../../permissions/catalog')
const { ensureUserLoginColumns } = require('./schema')
const { autoBindUniqueEmployees } = require('../erp-integration/employee-match')

const engineerRoles = new Set(['engineer', 'engineering_supervisor'])
const salespersonRoles = new Set(['sales', 'sales_supervisor'])
const publicColumns = 'id, username, real_name, phone, email, login_alias, role, assistant_user_id, status, avatar_path, must_change_password, engineer_signature, last_login_at, created_at, updated_at'
const privateColumns = `${publicColumns}, page_effect, erp_empno, erp_zone, sidebar_collapsed`
const allowedRoles = new Set(ALL_ROLES)
const allowedStatuses = new Set(['active', 'disabled'])
const uploadRoot = path.isAbsolute(env.uploadDir) ? env.uploadDir : path.resolve(env.rootDir, env.uploadDir)
const avatarUploadDir = path.join(uploadRoot, 'avatars')
fs.mkdirSync(avatarUploadDir, { recursive: true })

const avatarExtensionByMime = {
  'image/jpeg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
}

// 用户补传/更新手写签名后，即时回填本人名下所有已 approve 但快照为空的 MR 签核步骤，
// 让打印页与归档 PDF 立刻带签名，不再等后端重启触发 workflow.js 里的兜底回填。
// mr_approvals 由 MR 模块惰性建表，表不存在时静默跳过。
async function backfillMrApprovalSignatureSnapshots(userId, signature) {
  if (!signature) return
  try {
    const tables = await query(
      `SELECT table_name AS tableName FROM information_schema.tables
       WHERE table_schema = DATABASE() AND table_name = 'mr_approvals'`,
    )
    if (!tables.length) return
    await query(
      `UPDATE mr_approvals
       SET approver_signature_snapshot = :signature
       WHERE approver_id = :userId
         AND action = 'approve'
         AND approver_signature_snapshot IS NULL`,
      { userId, signature },
    )
  } catch (error) {
    console.warn('[users] MR 签核签名快照回填失败', error?.message)
  }
}

const avatarUploadMiddleware = multer({
  storage: multer.diskStorage({
    destination(_req, _file, cb) {
      cb(null, avatarUploadDir)
    },
    filename(req, file, cb) {
      // 扩展名由 mimetype 白名单映射得出，不信任客户端文件名（防止 .html/.svg 落盘导致存储型 XSS）
      const extension = avatarExtensionByMime[file.mimetype] || '.jpg'
      cb(null, `user-${req.user.id}-${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`)
    },
  }),
  limits: {
    fileSize: 2 * 1024 * 1024,
  },
  fileFilter(_req, file, cb) {
    if (!Object.prototype.hasOwnProperty.call(avatarExtensionByMime, file.mimetype)) {
      cb(badRequest('头像仅支持 JPG、PNG 或 WebP'))
      return
    }
    cb(null, true)
  },
}).single('avatar')

function cleanupFile(filePath) {
  if (filePath) fs.rm(filePath, { force: true }, () => {})
}

function avatarUrl(avatarPath) {
  if (!avatarPath) return ''
  return `/api/v1/avatars/${path.basename(avatarPath)}`
}

function requiresOnboarding(row) {
  return Boolean(row.must_change_password) || (engineerRoles.has(row.role) && !Boolean(row.engineer_signature))
}

function normalizeEmail(value) {
  return String(value || '').trim().toLowerCase()
}

function normalizeAlias(value) {
  return String(value || '').trim().toLowerCase()
}

function validateEmail(email) {
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw badRequest('请输入有效的邮箱账号')
  }
}

function validateLoginAlias(alias) {
  if (!alias) return
  if (alias.includes('@')) {
    throw badRequest('别名不能使用邮箱格式')
  }
  if (!/^[A-Za-z0-9._-]{2,32}$/.test(alias)) {
    throw badRequest('别名仅支持 2-32 位字母、数字、点、下划线或短横线')
  }
}

function normalizeOptionalPhone(value) {
  if (value === undefined || value === null || String(value).trim() === '') return null
  const phone = normalizePhoneNumber(value)
  if (!isValidNormalizedPhone(phone)) {
    throw badRequest('联系电话格式不正确')
  }
  return phone
}

async function assertLoginIdentifierAvailable({ email, loginAlias, excludeId = null }) {
  const checks = []
  const params = { excludeId: excludeId || 0 }
  if (email) {
    checks.push('LOWER(email) = :email OR LOWER(login_alias) = :email')
    params.email = email
  }
  if (loginAlias) {
    checks.push('LOWER(email) = :loginAlias OR LOWER(login_alias) = :loginAlias')
    params.loginAlias = loginAlias
  }
  if (!checks.length) return

  const rows = await query(
    `SELECT id
     FROM users
     WHERE status = 'active'
       AND id <> :excludeId
       AND (${checks.map((check) => `(${check})`).join(' OR ')})
     LIMIT 1`,
    params,
  )
  if (rows[0]) {
    throw badRequest('邮箱账号或别名已被使用')
  }
}

function userPayload(row) {
  const hasAvatar = Boolean(row.avatar_path)
  return {
    id: row.id,
    username: String(row.username).replace(/__deleted_\d+$/, ''),
    loginAlias: row.login_alias || '',
    realName: row.real_name,
    phone: normalizePhoneNumber(row.phone) || row.phone,
    email: row.email,
    role: row.role,
    assistantUserId: row.assistant_user_id || null,
    status: row.status,
    engineerSignature: row.engineer_signature || '',
    hasEngineerSignature: Boolean(row.engineer_signature),
    mustChangePassword: Boolean(row.must_change_password),
    requiresOnboarding: requiresOnboarding(row),
    avatarUrl: avatarUrl(row.avatar_path),
    hasAvatar,
    lastLoginAt: row.last_login_at,
    pageEffect: row.page_effect || null,
    erpEmpno: row.erp_empno || '',
    erpZone: row.erp_zone || '',
    sidebarCollapsed: row.sidebar_collapsed === null || row.sidebar_collapsed === undefined ? null : Boolean(Number(row.sidebar_collapsed)),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function validatePassword(password) {
  if (!password) return
  if (String(password).length < 8) {
    throw badRequest('密码至少需要 8 位')
  }
  if (!/[a-z]/.test(password) || !/[A-Z]/.test(password) || !/\d/.test(password) || !/[^A-Za-z0-9]/.test(password)) {
    throw badRequest('密码需要包含大小写字母、数字和特殊符号')
  }
}

async function list(req, res) {
  await ensureUserLoginColumns()
  // 成员列表展示工号列：先惰性自动绑定唯一匹配（镜像缺失静默降级，不影响列表）
  await autoBindUniqueEmployees()
  const { role, status = 'active', keyword = '' } = req.query
  const keywordSearch = buildLikeSearch(keyword)
  const rows = await query(
    `SELECT ${publicColumns}, erp_empno, erp_zone
     FROM users
     WHERE (:role IS NULL OR role = :role)
       AND (:status IS NULL OR status = :status)
       AND (:keyword = '' OR ${keywordSearch.sql('username')} OR ${keywordSearch.sql('login_alias')} OR ${keywordSearch.sql('real_name')} OR ${keywordSearch.sql('phone')} OR ${keywordSearch.sql('email')})
     ORDER BY id DESC`,
    {
      role: role || null,
      status: status || null,
      keyword,
      ...keywordSearch.params,
    },
  )

  res.json({ items: rows.map(userPayload) })
}

function assertUserInput({ role, status }) {
  if (role && !allowedRoles.has(role)) {
    throw badRequest('角色不正确')
  }
  if (status && !allowedStatuses.has(status)) {
    throw badRequest('状态不正确')
  }
}

async function listEngineers(req, res) {
  await ensureUserLoginColumns()
  const rows = await query(
    `SELECT ${publicColumns}
     FROM users
     WHERE role IN ('engineer', 'engineering_supervisor') AND status = 'active'
     ORDER BY real_name ASC`,
  )
  res.json({ items: rows.map(userPayload) })
}

async function listSalespeople(req, res) {
  await ensureUserLoginColumns()
  const rows = await query(
    `SELECT ${publicColumns}
     FROM users
     WHERE role IN ('sales', 'sales_supervisor') AND status = 'active'
     ORDER BY real_name ASC, username ASC`,
  )
  res.json({ items: rows.map(userPayload).filter((user) => salespersonRoles.has(user.role)) })
}

async function listAssistants(_req, res) {
  await ensureUserLoginColumns()
  const rows = await query(
    `SELECT ${publicColumns}
     FROM users
     WHERE role = 'assistant' AND status = 'active'
     ORDER BY real_name ASC, username ASC`,
  )
  res.json({ items: rows.map(userPayload) })
}

async function create(req, res) {
  await ensureUserLoginColumns()
  const { username, password, realName, phone, email, loginAlias, role, status = 'active' } = req.body || {}
  const accountEmail = normalizeEmail(email || username)
  const normalizedAlias = normalizeAlias(loginAlias)
  const normalizedPhone = normalizeOptionalPhone(phone)

  if (!accountEmail || !password || !realName || !role) {
    throw badRequest('邮箱账号、密码、姓名和角色不能为空')
  }
  assertUserInput({ role, status })
  validateEmail(accountEmail)
  validateLoginAlias(normalizedAlias)
  validatePassword(password)
  await assertLoginIdentifierAvailable({ email: accountEmail, loginAlias: normalizedAlias })

  const passwordHash = await bcrypt.hash(password, 10)
  const result = await query(
    `INSERT INTO users (username, password_hash, real_name, phone, email, login_alias, role, status, must_change_password)
     VALUES (:username, :passwordHash, :realName, :phone, :email, :loginAlias, :role, :status, 1)`,
    {
      username: accountEmail,
      passwordHash,
      realName,
      phone: normalizedPhone,
      email: accountEmail,
      loginAlias: normalizedAlias || null,
      role,
      status,
    },
  )

  res.status(201).json({ id: result.insertId })
}

async function update(req, res) {
  await ensureUserLoginColumns()
  const { id } = req.params
  const { username, realName, phone, email, loginAlias, role, status, password, erpZone } = req.body || {}
  const accountEmail = email || username ? normalizeEmail(email || username) : ''
  const normalizedAlias = loginAlias === undefined ? undefined : normalizeAlias(loginAlias)
  const normalizedPhone = normalizeOptionalPhone(phone)
  // 请求体未携带 phone 时不覆盖(否则仅改角色/状态的调用会把手机号清空);显式传空串才表示清除
  const setPhone = phone !== undefined
  // erpZone：管理员给特殊部门手工改区码（自动带出只填 NULL 不覆盖）；显式传值才更新，传空串清除
  const setErpZone = erpZone !== undefined
  const normalizedErpZone = setErpZone ? String(erpZone || '').trim().toUpperCase() : undefined
  if (setErpZone && normalizedErpZone && !/^[A-Z0-9]{1,4}$/.test(normalizedErpZone)) {
    throw badRequest('ERP 部门区码须为 1~4 位字母数字（如 FA / BA / GA）')
  }
  assertUserInput({ role, status })

  const existing = await query('SELECT id, role, email, login_alias FROM users WHERE id = :id LIMIT 1', { id })
  if (!existing[0]) {
    throw notFound('用户不存在')
  }
  if (accountEmail) {
    validateEmail(accountEmail)
  }
  if (normalizedAlias !== undefined) {
    validateLoginAlias(normalizedAlias)
  }
  if (accountEmail || normalizedAlias !== undefined) {
    await assertLoginIdentifierAvailable({
      email: accountEmail || null,
      loginAlias: normalizedAlias || null,
      excludeId: id,
    })
  }

  if (password) {
    validatePassword(password)
    const passwordHash = await bcrypt.hash(password, 10)
    await query(
      `UPDATE users
       SET username = COALESCE(:username, username),
           real_name = COALESCE(:realName, real_name),
           phone = CASE WHEN :setPhone = 1 THEN :phone ELSE phone END,
           email = :email,
           login_alias = :loginAlias,
           role = COALESCE(:role, role),
           status = COALESCE(:status, status),
           erp_zone = CASE WHEN :setErpZone = 1 THEN :erpZone ELSE erp_zone END,
           password_hash = :passwordHash,
           must_change_password = 1,
           failed_login_count = 0,
           locked_until = NULL
       WHERE id = :id`,
      {
        id,
        username: accountEmail || null,
        realName: realName || null,
        setPhone: setPhone ? 1 : 0,
        phone: normalizedPhone,
        email: accountEmail || existing[0].email || null,
        loginAlias: normalizedAlias === undefined ? existing[0].login_alias || null : normalizedAlias || null,
        role: role || null,
        status: status || null,
        setErpZone: setErpZone ? 1 : 0,
        erpZone: setErpZone ? normalizedErpZone || null : null,
        passwordHash,
      },
    )
    await clearLoginRateLimitForUser(id)
    await syncAttendanceProfileName(id, realName)
  } else {
    await query(
      `UPDATE users
       SET username = COALESCE(:username, username),
           real_name = COALESCE(:realName, real_name),
           phone = CASE WHEN :setPhone = 1 THEN :phone ELSE phone END,
           email = :email,
           login_alias = :loginAlias,
           role = COALESCE(:role, role),
           status = COALESCE(:status, status),
           erp_zone = CASE WHEN :setErpZone = 1 THEN :erpZone ELSE erp_zone END
       WHERE id = :id`,
      {
        id,
        username: accountEmail || null,
        realName: realName || null,
        setPhone: setPhone ? 1 : 0,
        phone: normalizedPhone,
        email: accountEmail || existing[0].email || null,
        loginAlias: normalizedAlias === undefined ? existing[0].login_alias || null : normalizedAlias || null,
        role: role || null,
        status: status || null,
        setErpZone: setErpZone ? 1 : 0,
        erpZone: setErpZone ? normalizedErpZone || null : null,
      },
    )
  }

  await syncAttendanceProfileName(id, realName)
  res.status(204).end()
}

// 删除/恢复账号级联启停考勤员工档案（表不存在时容错，考勤未初始化的环境不影响用户管理）
async function syncAttendanceProfileEnabled(userId, enabled) {
  try {
    await query('UPDATE attendance_employee_profiles SET attendance_enabled = :enabled WHERE user_id = :userId', { enabled: enabled ? 1 : 0, userId })
  } catch (error) {
    if (!/doesn't exist/i.test(String(error?.message || ''))) throw error
  }
}

// 改名同步考勤员工档案（2026-11-12 事故：司机改名只改了 users.real_name，
// 假勤页面与审批邮件取 attendance_employee_profiles.employee_name 快照，仍显示旧名）
async function syncAttendanceProfileName(userId, realName) {
  if (!realName) return
  try {
    await query('UPDATE attendance_employee_profiles SET employee_name = :employeeName WHERE user_id = :userId', { employeeName: realName, userId })
  } catch (error) {
    // 考勤表可能尚未初始化（未启用考勤的环境），表不存在时跳过同步
    if (!/doesn't exist/i.test(String(error?.message || ''))) throw error
  }
}

async function me(req, res) {
  await ensureUserLoginColumns()
  // 惰性自动绑定唯一匹配工号（徐 2026-12-21：个人设置只读显示，不靠手动绑）；镜像缺失静默降级
  await autoBindUniqueEmployees()
  const rows = await query(`SELECT ${privateColumns} FROM users WHERE id = :id LIMIT 1`, { id: req.user.id })
  if (!rows[0]) {
    throw notFound('用户不存在')
  }
  res.json({ user: userPayload(rows[0]) })
}

async function updateMe(req, res) {
  await ensureUserLoginColumns()
  const { currentPassword = '', newPassword = '', engineerSignature = null, loginAlias, pageEffect, sidebarCollapsed } = req.body || {}
  const rows = await query('SELECT id, password_hash, role, email, login_alias, must_change_password FROM users WHERE id = :id LIMIT 1', { id: req.user.id })
  const user = rows[0]
  if (!user) {
    throw notFound('用户不存在')
  }

  const updates = []
  const params = { id: req.user.id }

  if (newPassword) {
    validatePassword(newPassword)
    // 首次登录强制改密（must_change_password=1）时不要求当前密码：用户刚用管理员设置的初始密码完成登录，
    // 再要求输入一遍没有安全收益还易卡住（2026-11-06 佬裁决）。登录后在设置里改密码仍必须验证当前密码。
    if (!user.must_change_password) {
      const passwordOk = await bcrypt.compare(currentPassword, user.password_hash)
      if (!passwordOk) {
        throw unauthorized('当前密码不正确')
      }
    }
    updates.push('password_hash = :passwordHash')
    updates.push('must_change_password = 0')
    updates.push('failed_login_count = 0')
    updates.push('locked_until = NULL')
    params.passwordHash = await bcrypt.hash(newPassword, 10)
  }

  if (engineerSignature !== null) {
    updates.push('engineer_signature = :engineerSignature')
    params.engineerSignature = validateSignature(engineerSignature)
  }

  if (loginAlias !== undefined) {
    const normalizedAlias = normalizeAlias(loginAlias)
    validateLoginAlias(normalizedAlias)
    await assertLoginIdentifierAvailable({
      email: null,
      loginAlias: normalizedAlias || null,
      excludeId: req.user.id,
    })
    updates.push('login_alias = :loginAlias')
    params.loginAlias = normalizedAlias || null
  }

  if (pageEffect !== undefined) {    // 页面风格偏好白名单（与前端 lib/theme PAGE_EFFECT_OPTIONS 六套一致）
    const allowedPageEffects = new Set(['baseline', 'frosted-glass', 'warm-pearl', 'nordic-slate', 'sage-tea', 'royal-obsidian'])
    const normalized = pageEffect === null ? null : String(pageEffect)
    if (normalized !== null && !allowedPageEffects.has(normalized)) {
      throw badRequest('pageEffect 不合法')
    }
    updates.push('page_effect = :pageEffect')
    params.pageEffect = normalized
  }

  // erpEmpno/erpZone 不再接受个人修改（徐 2026-12-21：工号自动匹配+区码自动带出，个人设置只读展示；
  // 例外处理走管理员：工号在「ERP 速查→员工工号」绑定，区码在成员管理编辑）

  if (sidebarCollapsed !== undefined) {
    if (sidebarCollapsed !== null && typeof sidebarCollapsed !== 'boolean') {
      throw badRequest('sidebarCollapsed 不合法')
    }
    updates.push('sidebar_collapsed = :sidebarCollapsed')
    params.sidebarCollapsed = sidebarCollapsed === null ? null : (sidebarCollapsed ? 1 : 0)
  }

  if (!updates.length) {
    res.status(204).end()
    return
  }

  await query(`UPDATE users SET ${updates.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = :id`, params)
  if (newPassword) await clearLoginRateLimitForUser(req.user.id)
  if (engineerSignature !== null && params.engineerSignature) {
    await backfillMrApprovalSignatureSnapshots(req.user.id, params.engineerSignature)
  }
  res.status(204).end()
}

async function uploadAvatar(req, res) {
  if (!req.file) throw badRequest('头像文件不能为空')

  const rows = await query('SELECT avatar_path FROM users WHERE id = :id LIMIT 1', { id: req.user.id })
  if (!rows[0]) {
    cleanupFile(req.file.path)
    throw notFound('用户不存在')
  }

  cleanupFile(rows[0].avatar_path)
  await query('UPDATE users SET avatar_path = :avatarPath, updated_at = CURRENT_TIMESTAMP WHERE id = :id', {
    id: req.user.id,
    avatarPath: req.file.path,
  })

  res.status(201).json({ avatarUrl: avatarUrl(req.file.path), hasAvatar: true })
}

async function removeAvatar(req, res) {
  const rows = await query('SELECT avatar_path FROM users WHERE id = :id LIMIT 1', { id: req.user.id })
  if (!rows[0]) throw notFound('用户不存在')

  cleanupFile(rows[0].avatar_path)
  await query('UPDATE users SET avatar_path = NULL, updated_at = CURRENT_TIMESTAMP WHERE id = :id', { id: req.user.id })
  res.status(204).end()
}

async function remove(req, res) {
  const { id } = req.params
  if (Number(id) === Number(req.user.id)) {
    throw badRequest('不能删除当前登录用户')
  }

  const existing = await query('SELECT id FROM users WHERE id = :id LIMIT 1', { id })
  if (!existing[0]) {
    throw notFound('用户不存在')
  }

  await query(
    `UPDATE users
     SET status = 'disabled',
         username = CONCAT(username, '__deleted_', id),
         updated_at = CURRENT_TIMESTAMP
     WHERE id = :id
       AND status <> 'disabled'
       AND username NOT LIKE '%__deleted_%'`,
    { id },
  )
  // 级联停用考勤员工档案（2026-11-12 事故：账号删除后档案仍 enabled，考勤设置/余额/团队日历残留显示）
  await syncAttendanceProfileEnabled(id, false)

  res.status(204).end()
}

async function restore(req, res) {
  const { id } = req.params
  await ensureUserLoginColumns()
  const existing = await query('SELECT id, username, email, login_alias FROM users WHERE id = :id LIMIT 1', { id })
  if (!existing[0]) {
    throw notFound('用户不存在')
  }

  const username = String(existing[0].username).replace(/__deleted_\d+$/, '')
  await assertLoginIdentifierAvailable({
    email: normalizeEmail(existing[0].email || username),
    loginAlias: normalizeAlias(existing[0].login_alias),
    excludeId: id,
  })
  await query(
    `UPDATE users
     SET username = :username,
         status = 'active',
         failed_login_count = 0,
         locked_until = NULL
     WHERE id = :id`,
    { id, username },
  )
  // 考勤档案不自动恢复启用：该员工可能本就处于管理员停用状态，误启用风险大于手动恢复成本；
  // 恢复账号后如需考勤，由管理员到考勤设置手动启用（remove 的级联停用是确定正确的，无此问题）

  res.status(204).end()
}

module.exports = {
  me,
  updateMe,
  list,
  listEngineers,
  listSalespeople,
  listAssistants,
  create,
  update,
  remove,
  restore,
  avatarUploadMiddleware,
  uploadAvatar,
  removeAvatar,
}
