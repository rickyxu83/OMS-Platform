const { query } = require('../../config/db')
const { ALL_ROLES } = require('../../permissions/catalog')

let userLoginColumnsReady = false
let userRoleEnumReady = false

const LEGACY_ROLES = Object.freeze(['supervisor'])

function roleEnumDefinition(roles) {
  return `ENUM(${roles.map((role) => `'${String(role).replace(/'/g, "''")}'`).join(', ')})`
}

async function runQuery(sql, params = {}, connection = null) {
  if (connection) {
    const [rows] = await connection.execute(sql, params)
    return rows
  }
  return query(sql, params)
}

async function ensureUserRoleEnum(connection = null) {
  if (!connection && userRoleEnumReady) return

  const rows = await runQuery(
    `SELECT column_type AS columnType
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'users'
       AND column_name = 'role'
     LIMIT 1`,
    {},
    connection,
  )
  const columnType = String(rows[0]?.columnType || '')
  const hasAllCurrentRoles = ALL_ROLES.every((role) => columnType.includes(`'${role}'`))
  const hasLegacyRoles = LEGACY_ROLES.some((role) => columnType.includes(`'${role}'`))

  if (!hasAllCurrentRoles || hasLegacyRoles) {
    const expandedRoles = [...new Set([...ALL_ROLES, ...LEGACY_ROLES])]
    await runQuery(
      `ALTER TABLE users
       MODIFY role ${roleEnumDefinition(expandedRoles)} NOT NULL`,
      {},
      connection,
    )
    await runQuery(
      `UPDATE users
       SET role = 'operations_director'
       WHERE role = 'supervisor'`,
      {},
      connection,
    )
    await runQuery(
      `ALTER TABLE users
       MODIFY role ${roleEnumDefinition(ALL_ROLES)} NOT NULL`,
      {},
      connection,
    )
  }

  if (!connection) userRoleEnumReady = true
}

async function ensureUserLoginColumns() {
  if (userLoginColumnsReady) return

  await ensureUserRoleEnum()

  const rows = await query(
    `SELECT column_name AS columnName
     FROM information_schema.columns
     WHERE table_schema = DATABASE()
       AND table_name = 'users'
       AND column_name IN ('email', 'login_alias', 'last_login_at', 'locked_until', 'assistant_user_id', 'page_effect', 'erp_empno', 'erp_zone', 'sidebar_collapsed')`,
  )
  const columns = new Set(rows.map((row) => row.columnName))

  if (!columns.has('email')) {
    await query('ALTER TABLE users ADD COLUMN email VARCHAR(128) NULL AFTER phone')
  }

  if (!columns.has('login_alias')) {
    await query('ALTER TABLE users ADD COLUMN login_alias VARCHAR(64) NULL AFTER email')
  }

  if (!columns.has('assistant_user_id')) {
    await query('ALTER TABLE users ADD COLUMN assistant_user_id BIGINT UNSIGNED NULL AFTER role')
  }

  if (!columns.has('last_login_at')) {
    const afterColumn = columns.has('locked_until') ? 'locked_until' : 'status'
    await query(`ALTER TABLE users ADD COLUMN last_login_at DATETIME NULL AFTER ${afterColumn}`)
  }

  // 页面风格偏好（2026-12-18 徐需求：主题跟随账号跨设备同步，不再只存 localStorage）
  if (!columns.has('page_effect')) {
    await query('ALTER TABLE users ADD COLUMN page_effect VARCHAR(32) NULL')
  }

  // ERP 工号映射（2026-12-21 徐拍板 CTL 回写：业务员 SALES/打单人员 EMPNO 取此工号，FK 到 COM_SEC）
  if (!columns.has('erp_empno')) {
    await query('ALTER TABLE users ADD COLUMN erp_empno VARCHAR(6) NULL')
  }

  // ERP 默认部门区码（2026-12-21 徐：部门做进个人设定，MR 提交弹窗只剩案别+案名）
  if (!columns.has('erp_zone')) {
    await query('ALTER TABLE users ADD COLUMN erp_zone VARCHAR(4) NULL')
  }

  // 左侧菜单栏收缩/展开偏好（2026-12-21 徐需求：账号级跨设备同步，localStorage 兜底）
  if (!columns.has('sidebar_collapsed')) {
    await query('ALTER TABLE users ADD COLUMN sidebar_collapsed TINYINT(1) NULL')
  }

  const indexRows = await query(
    `SELECT index_name AS indexName
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'users'
       AND index_name = 'idx_users_email'`,
  )
  if (!indexRows[0]) {
    await query('CREATE INDEX idx_users_email ON users (email)')
  }

  const assistantIndexRows = await query(
    `SELECT index_name AS indexName
     FROM information_schema.statistics
     WHERE table_schema = DATABASE()
       AND table_name = 'users'
       AND index_name = 'idx_users_assistant'`,
  )
  if (!assistantIndexRows[0]) {
    await query('CREATE INDEX idx_users_assistant ON users (assistant_user_id)')
  }

  await query(
    `UPDATE users
     SET email = LOWER(username)
     WHERE (email IS NULL OR email = '')
       AND username REGEXP '^[^[:space:]@]+@[^[:space:]@]+\\.[^[:space:]@]+$'`,
  )

  userLoginColumnsReady = true
}

module.exports = {
  ensureUserRoleEnum,
  ensureUserLoginColumns,
}
