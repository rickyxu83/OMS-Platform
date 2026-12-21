// 工号自动匹配核心（徐 2026-12-21 裁决：不用手动绑定，唯一匹配直接自动绑，个人设置只读显示）
// 独立成模块（只依赖 config/db + schema），供 erp-integration 与 users 两模块复用，避免交叉循环依赖。
// 自动绑定规则：仅填 users.erp_empno 为空且姓名（去全/半角空格）在 COM_SEC 镜像唯一匹配的用户；
// 多候选/无匹配不动（管理员在 ERP 速查「员工工号」页手工兜底）。镜像表不存在时静默降级（生产无 ERP 环境不炸）。
const { query } = require('../../config/db')

/** 姓名归一：ERP ENAME 常夹全/半角空格（如 "蒋  诚"），比对时全部剔除 */
function normEmpName(v) {
  return String(v || '').replace(/[\s　]+/g, '')
}

/** 员工镜像读取：raw_json 解析（采集器已剔除 PASSWD） */
async function loadEmployeeMirror() {
  const rows = await query(
    'SELECT raw_json AS rawJson, last_synced_at AS lastSyncedAt FROM erp_raw_employees',
  )
  const emps = []
  for (const r of rows) {
    let raw = null
    try { raw = JSON.parse(r.rawJson) } catch { raw = null }
    if (!raw || !raw.EMPNO) continue
    emps.push({
      empno: String(raw.EMPNO).trim(),
      name: String(raw.ENAME || '').trim(),
      deptNo: raw.EDEP_NO || null,
      deptName: raw.DEP_NAME || null,
      email: raw.EMAIL || null,
      lastSyncedAt: r.lastSyncedAt,
    })
  }
  return emps
}

/** 按归一化姓名分组的候选表 */
function groupEmpsByName(emps) {
  const byName = new Map()
  for (const e of emps) {
    const key = normEmpName(e.name)
    if (!key) continue
    const list = byName.get(key) || []
    list.push(e)
    byName.set(key, list)
  }
  return byName
}

const EMPNO_PATTERN = /^[A-Z0-9]{1,6}$/

/** OMS 在职用户 × 工号匹配视图 */
async function buildEmployeeMatch() {
  const emps = await loadEmployeeMirror()
  const byName = groupEmpsByName(emps)
  const users = await query(
    `SELECT id, username, real_name AS realName, role, erp_empno AS erpEmpno
     FROM users WHERE status = 'active' ORDER BY id`,
  )
  const items = users.map((u) => {
    const bound = u.erpEmpno || null
    const boundEmp = bound ? emps.find((e) => e.empno === bound) || null : null
    const candidates = bound ? [] : byName.get(normEmpName(u.realName)) || []
    let matchStatus
    if (bound) matchStatus = boundEmp ? 'bound' : 'bound_unknown'
    else if (candidates.length === 1) matchStatus = 'unique'
    else if (candidates.length > 1) matchStatus = 'multiple'
    else matchStatus = 'none'
    return {
      id: u.id, username: u.username, realName: u.realName, role: u.role,
      erpEmpno: bound, boundEmp, matchStatus,
      candidates: bound ? [] : candidates,
    }
  })
  const summary = { total: items.length, bound: 0, unique: 0, multiple: 0, none: 0, boundUnknown: 0 }
  for (const it of items) {
    if (it.matchStatus === 'bound') summary.bound++
    else if (it.matchStatus === 'bound_unknown') summary.boundUnknown++
    else summary[it.matchStatus]++
  }
  return { items, summary, dataAsOf: emps[0]?.lastSyncedAt || null, employeeRows: emps.length }
}

let lastAutoBindAt = 0
const AUTO_BIND_MIN_INTERVAL_MS = 30_000

/** 部门号 → 部门区码：取前两位字母（DA1/DA2/DA3→DA，ZA1→ZA；COM_CTL 实际口径以两位为准） */
function deriveZoneFromDeptNo(deptNo) {
  const m = String(deptNo || '').toUpperCase().match(/^[A-Z]{2}/)
  return m ? m[0] : null
}

/**
 * 已绑工号但 erp_zone 为空的在职用户：按镜像员工部门自动带出区码（徐 2026-12-21：能自动带出就带出）。
 * 只填 NULL 不覆盖——管理员手工改的特殊区码（如支援部门归集）不动。
 */
async function ensureDerivedZones() {
  const emps = await loadEmployeeMirror()
  const byEmpno = new Map(emps.map((e) => [e.empno, e]))
  const users = await query(
    `SELECT id, erp_empno AS erpEmpno FROM users
     WHERE status = 'active' AND erp_empno IS NOT NULL AND erp_zone IS NULL`,
  )
  let applied = 0
  for (const u of users) {
    const emp = byEmpno.get(u.erpEmpno)
    const zone = emp ? deriveZoneFromDeptNo(emp.deptNo) : null
    if (!zone) continue
    const result = await query(
      'UPDATE users SET erp_zone = :zone WHERE id = :id AND erp_zone IS NULL',
      { zone, id: u.id },
    )
    if (Number(result.affectedRows || 0) > 0) applied++
  }
  return applied
}

/**
 * 自动绑定唯一匹配 + 区码自动带出（erp_empno/erp_zone 只填空不覆盖）。
 * 读取路径上惰性调用（成员列表、个人设置、员工工号页），30 秒节流；镜像表不存在等异常静默吞掉。
 */
async function autoBindUniqueEmployees() {
  const now = Date.now()
  if (now - lastAutoBindAt < AUTO_BIND_MIN_INTERVAL_MS) return 0
  lastAutoBindAt = now
  try {
    const { items } = await buildEmployeeMatch()
    let applied = 0
    for (const it of items) {
      if (it.matchStatus !== 'unique') continue
      const empno = it.candidates[0].empno
      if (!EMPNO_PATTERN.test(empno)) continue
      const result = await query(
        'UPDATE users SET erp_empno = :empno WHERE id = :id AND erp_empno IS NULL',
        { empno, id: it.id },
      )
      if (Number(result.affectedRows || 0) > 0) applied++
    }
    await ensureDerivedZones()
    return applied
  } catch {
    return 0
  }
}

module.exports = {
  normEmpName,
  loadEmployeeMirror,
  buildEmployeeMatch,
  autoBindUniqueEmployees,
  deriveZoneFromDeptNo,
  ensureDerivedZones,
  EMPNO_PATTERN,
}
