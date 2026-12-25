// 特休档位表（spec 005 v2）：方案（陆籍/台籍·常规/台籍·特批）× 满 N 年 → 年度天数，
// 支持「每年加 X 天、封顶 Y 天」递增尾档；行政可配，规则变化不改代码。
// 档位年限 = 当前年份 − 入职年份 − 1（满年对齐自然年底，佬 2026-09-02 裁决）。
const { query, transaction } = require('../../config/db')
const { badRequest } = require('../../utils/http-error')

// 方案清单（佬 2026-09-02 提供规则图）；员工方案存 attendance_employee_profiles.annual_leave_rule
const SCHEMES = Object.freeze([
  { code: 'mainland', label: '陆籍', note: '所有陆籍员工' },
  { code: 'taiwan', label: '台籍·常规', note: '除特批外的台籍员工' },
  { code: 'taiwan_special', label: '台籍·特批', note: '个别台籍员工，由行政在员工档案手工指定' },
])
const SCHEME_CODES = new Set(SCHEMES.map((scheme) => scheme.code))

function schemeOf(value) {
  const code = String(value || '').trim()
  return SCHEME_CODES.has(code) ? code : 'mainland'
}

function schemeLabelOf(value) {
  const code = schemeOf(value)
  return SCHEMES.find((scheme) => scheme.code === code)?.label || '陆籍'
}

// seed：佬 2026-09-02 提供的现行规则
const SEED_TIERS = Object.freeze([
  { schemeCode: 'mainland', minYears: 1, days: 5 },
  { schemeCode: 'mainland', minYears: 3, days: 7 },
  { schemeCode: 'mainland', minYears: 5, days: 10 },
  { schemeCode: 'mainland', minYears: 10, days: 15 },
  { schemeCode: 'mainland', minYears: 20, days: 15, plusPerYear: 1, maxDays: 30 },
  { schemeCode: 'taiwan', minYears: 1, days: 15 },
  { schemeCode: 'taiwan', minYears: 20, days: 15, plusPerYear: 1, maxDays: 30 },
  { schemeCode: 'taiwan_special', minYears: 0, days: 15 },
  { schemeCode: 'taiwan_special', minYears: 3, days: 18 },
  { schemeCode: 'taiwan_special', minYears: 5, days: 22 },
  { schemeCode: 'taiwan_special', minYears: 10, days: 22, plusPerYear: 1, maxDays: 30 },
])

async function seedTiers() {
  for (const tier of SEED_TIERS) {
    await query(
      `INSERT INTO attendance_annual_leave_tiers (scheme_code, min_years, days, plus_per_year, max_days, note)
       VALUES (:schemeCode, :minYears, :days, :plusPerYear, :maxDays, :note)`,
      {
        schemeCode: tier.schemeCode,
        minYears: tier.minYears,
        days: tier.days,
        plusPerYear: tier.plusPerYear ?? null,
        maxDays: tier.maxDays ?? null,
        note: tier.note ?? null,
      },
    )
  }
}

async function ensureAnnualLeaveTierSchema() {
  await query(
    `CREATE TABLE IF NOT EXISTS attendance_annual_leave_tiers (
      id INT UNSIGNED NOT NULL AUTO_INCREMENT,
      scheme_code VARCHAR(32) NOT NULL DEFAULT 'mainland',
      min_years INT NOT NULL,
      days DECIMAL(4,1) NOT NULL,
      plus_per_year DECIMAL(3,1) NULL,
      max_days DECIMAL(4,1) NULL,
      note VARCHAR(200) NULL,
      created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
      PRIMARY KEY (id),
      UNIQUE KEY uk_attendance_annual_leave_tiers_scheme_years (scheme_code, min_years)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
  )

  // 既有表升级（v1 单表法定 seed → v2 方案化）：条件加列 + 换唯一键
  const columns = await query(
    `SELECT COLUMN_NAME AS columnName FROM INFORMATION_SCHEMA.COLUMNS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_annual_leave_tiers'`,
  )
  const existing = new Set(columns.map((row) => row.columnName || row.COLUMN_NAME))
  if (!existing.has('scheme_code')) {
    await query(`ALTER TABLE attendance_annual_leave_tiers ADD COLUMN scheme_code VARCHAR(32) NOT NULL DEFAULT 'mainland' AFTER id`)
  }
  if (!existing.has('plus_per_year')) {
    await query(`ALTER TABLE attendance_annual_leave_tiers ADD COLUMN plus_per_year DECIMAL(3,1) NULL AFTER days`)
  }
  if (!existing.has('max_days')) {
    await query(`ALTER TABLE attendance_annual_leave_tiers ADD COLUMN max_days DECIMAL(4,1) NULL AFTER plus_per_year`)
  }

  const indexes = await query(
    `SELECT INDEX_NAME AS indexName FROM INFORMATION_SCHEMA.STATISTICS
     WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'attendance_annual_leave_tiers'`,
  )
  const indexNames = new Set(indexes.map((row) => row.indexName || row.INDEX_NAME))
  if (indexNames.has('uk_attendance_annual_leave_tiers_years') && !indexNames.has('uk_attendance_annual_leave_tiers_scheme_years')) {
    await query('ALTER TABLE attendance_annual_leave_tiers DROP INDEX uk_attendance_annual_leave_tiers_years, ADD UNIQUE KEY uk_attendance_annual_leave_tiers_scheme_years (scheme_code, min_years)')
  }

  // v1 旧 seed（3 行法定口径、无递增档）整表换成 v2 seed；行政已自定义过的表不动
  const rows = await query('SELECT COUNT(*) AS n, SUM(plus_per_year IS NOT NULL) AS progressive FROM attendance_annual_leave_tiers')
  const total = Number(rows[0]?.n || 0)
  if (total === 0 || (total === 3 && !Number(rows[0]?.progressive || 0))) {
    await query('DELETE FROM attendance_annual_leave_tiers')
    await seedTiers()
  }
}

function hireYearOf(hireDate) {
  if (!hireDate) return null
  const match = String(hireDate).match(/(\d{4})/)
  return match ? Number(match[1]) : null
}

// 档位年限：满年对齐自然年底（当前年 − 入职年 − 1，负值按 0）
function tierYearsOf(hireDate, today = new Date()) {
  const hireYear = hireYearOf(hireDate)
  if (!hireYear) return null
  return Math.max(0, today.getFullYear() - hireYear - 1)
}

// 建议额度：方案内 min_years ≤ 档位年限 的最大档；days + plus×(年限−起点)，封顶 max_days
function suggestedDaysOf(tierYears, tiers, schemeCode = 'mainland') {
  if (tierYears === null || tierYears === undefined) return null
  const scheme = schemeOf(schemeCode)
  let best = null
  for (const tier of tiers) {
    if (schemeOf(tier.scheme_code) !== scheme) continue
    if (Number(tier.min_years) <= tierYears && (!best || Number(tier.min_years) > Number(best.min_years))) best = tier
  }
  if (!best) return 0
  const plus = best.plus_per_year === null || best.plus_per_year === undefined ? 0 : Number(best.plus_per_year)
  let days = Number(best.days) + plus * (tierYears - Number(best.min_years))
  if (best.max_days !== null && best.max_days !== undefined) days = Math.min(days, Number(best.max_days))
  return Math.round(days * 100) / 100
}

// ===== 年末折算 / 季末清零 / 特殊规则（spec 005 v3 + spec 023） =====

function roundDays(value) {
  return Math.round(Number(value || 0) * 100) / 100
}

function normalizeDateKey(value) {
  if (!value) return null
  if (value instanceof Date) {
    if (!Number.isFinite(value.getTime())) return null
    const pad = (n) => String(n).padStart(2, '0')
    return `${value.getFullYear()}-${pad(value.getMonth() + 1)}-${pad(value.getDate())}`
  }
  const match = String(value).trim().match(/^(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : null
}

// 特休权益生效判定（spec 023 需求 4）：
// 默认 entitled=true；若设为无（0/false），当 effectiveDate 为空或 refDate >= effectiveDate 时生效（返回 false）
function isAnnualLeaveEntitledOn(profile, refDate) {
  if (!profile) return true
  const raw = profile.annual_leave_entitled !== undefined ? profile.annual_leave_entitled : profile.annualLeaveEntitled
  const entitled = raw === undefined || raw === null ? true : Boolean(raw)
  if (entitled) return true
  const eff = normalizeDateKey(
    profile.annual_leave_entitled_effective_date !== undefined
      ? profile.annual_leave_entitled_effective_date
      : profile.annualLeaveEntitledEffectiveDate,
  )
  if (!eff) return false
  const ref = normalizeDateKey(refDate)
  if (!ref) return false
  return ref < eff
}

// 年末结转方式生效判定（spec 023 需求 4）：
// 默认 'normal'；若设为 'zero'，当 effectiveDate 为空或 refDate >= effectiveDate 时生效（返回 'zero'）
function effectiveCarryoverModeOn(profile, refDate) {
  if (!profile) return 'normal'
  const raw = profile.annual_leave_carryover_mode !== undefined
    ? profile.annual_leave_carryover_mode
    : profile.annualLeaveCarryoverMode
  if (String(raw || 'normal').trim() !== 'zero') return 'normal'
  const eff = normalizeDateKey(
    profile.annual_leave_carryover_effective_date !== undefined
      ? profile.annual_leave_carryover_effective_date
      : profile.annualLeaveCarryoverEffectiveDate,
  )
  if (!eff) return 'zero'
  const ref = normalizeDateKey(refDate)
  if (!ref) return 'zero'
  return ref >= eff ? 'zero' : 'normal'
}

// 特休年末折算率：台籍（常规/特批）0.6，陆籍 0.5（陆籍仅用于旧口径回退与年额一半基准）
function carryoverRateOf(schemeCode) {
  return schemeOf(schemeCode) !== 'mainland' ? 0.6 : 0.5
}

// 向下取整到 0.5（特休最小请休单位为半天：零头不足半天抹掉，超过半天算半天；四位小数预舍入防 IEEE-754 精度误差）
function floorHalfDay(days) {
  const safe = Math.round(Number(days || 0) * 10000) / 10000
  return Math.floor(safe * 2) / 2
}

// 当年年度额度（年额）：按收件人方案与入职年限查档位表的全年额度（与年初自动发放口径一致）
function annualEntitledDaysOf(hireDate, year, tiers, schemeCode = 'mainland') {
  const tierYears = tierYearsOf(hireDate, new Date(Number(year), 11, 31))
  return suggestedDaysOf(tierYears, tiers, schemeCode)
}

// 特休年末结转计算（spec 023 需求 1 + 需求 4）：
// 1. 无特休权益：跳过（mode='no_entitlement'）
// 2. 结转方式为清零（mode='zero'）：整笔余额归零，不走 vintage + 折算率
// 3. 正常模式（mode='normal'）：FIFO 先扣除上年及以前发放未用完的 vintage，剩余（当年部分）参与结转
//    结转口径（佬 2026-12-25 裁决）：陆籍 = min(当年剩余, 当年额度×0.5) 向下取整 0.5 天——
//    以「当年额度的 0.5」为封顶基准（如当年 15 天 → 基准 7.5，年终剩 7 天不再打折全结 7 天）；
//    台籍（常规/特批）= 当年剩余 × 0.6 向下取整 0.5 天（陆籍 entitledDays 缺失时回退旧口径 剩余×0.5）
function calculateVintageCarryover({
  totalBalance = 0,
  priorBalance = 0,
  leaveUsedInYear = 0,
  leaveVoidInYear = 0,
  otherDeductInYear = 0,
  schemeCode = 'mainland',
  carryoverMode = 'normal',
  entitled = true,
  settled = false,
  entitledDays = null,
} = {}) {
  const balanceDays = roundDays(Math.max(0, Number(totalBalance || 0)))
  const scheme = schemeOf(schemeCode)
  const isMainland = scheme === 'mainland'
  const rate = carryoverRateOf(scheme)
  const hasEntitledBasis = isMainland && entitledDays !== null && entitledDays !== undefined
    && Number.isFinite(Number(entitledDays)) && Number(entitledDays) >= 0
  const basisDays = hasEntitledBasis ? roundDays(Number(entitledDays)) : null
  const carryoverCapDays = hasEntitledBasis ? roundDays(basisDays * rate) : null
  if (!entitled) {
    return {
      balanceDays,
      priorBalanceDays: roundDays(Math.max(0, Number(priorBalance || 0))),
      priorExpiredDays: 0,
      remainingDays: 0,
      rate,
      entitledDays: basisDays,
      carryoverCapDays,
      resultDays: 0,
      mode: 'no_entitlement',
      settled: Boolean(settled),
    }
  }
  if (carryoverMode === 'zero') {
    return {
      balanceDays,
      priorBalanceDays: roundDays(Math.max(0, Number(priorBalance || 0))),
      priorExpiredDays: 0,
      remainingDays: balanceDays,
      rate: 0,
      entitledDays: basisDays,
      carryoverCapDays,
      resultDays: 0,
      mode: 'zero',
      settled: Boolean(settled),
    }
  }
  const prior = roundDays(Math.max(0, Number(priorBalance || 0)))
  const netLeaveUsed = roundDays(Math.max(0, Number(leaveUsedInYear || 0) - Number(leaveVoidInYear || 0)))
  const consumedInYear = roundDays(netLeaveUsed + Math.max(0, Number(otherDeductInYear || 0)))
  const priorExpiredDays = roundDays(Math.min(balanceDays, Math.max(0, prior - consumedInYear)))
  const remainingDays = roundDays(Math.max(0, balanceDays - priorExpiredDays))
  const resultDays = (isMainland && hasEntitledBasis)
    ? floorHalfDay(Math.min(remainingDays, carryoverCapDays))
    : floorHalfDay(remainingDays * rate)
  return {
    balanceDays,
    priorBalanceDays: prior,
    priorExpiredDays,
    remainingDays,
    rate,
    entitledDays: basisDays,
    carryoverCapDays,
    resultDays,
    mode: 'normal',
    settled: Boolean(settled),
  }
}

// 兼容旧签名的简化预览（无历史 vintage 拆分时回退）
function carryoverPreviewOf(balanceDays, schemeCode) {
  return calculateVintageCarryover({ totalBalance: balanceDays, schemeCode })
}

// 下一年跨档升级计算（spec 023 需求 2）：基于满年对齐自然年底公式，跨档生效日为 (year+1)-01-01
function calculateNextYearTierUpgrade({ hireDate, leaveDate = null, schemeCode = 'mainland', tiers = [], year, entitledNextYear = true }) {
  if (!hireDate) return null
  const nextYear = Number(year) + 1
  const effectiveDate = `${nextYear}-01-01`
  const leaveKey = normalizeDateKey(leaveDate)
  if (leaveKey && leaveKey <= effectiveDate) return null
  const currentTierYears = tierYearsOf(hireDate, new Date(Number(year), 0, 1))
  const nextTierYears = tierYearsOf(hireDate, new Date(nextYear, 0, 1))
  if (currentTierYears === null || nextTierYears === null) return null
  const scheme = schemeOf(schemeCode)
  const currentDays = suggestedDaysOf(currentTierYears, tiers, scheme) ?? 0
  const nextDays = suggestedDaysOf(nextTierYears, tiers, scheme) ?? 0
  const deltaDays = roundDays(nextDays - currentDays)
  if (deltaDays <= 0) return null
  return {
    effectiveDate,
    currentTierYears,
    currentDays,
    nextTierYears,
    nextDays,
    deltaDays,
    schemeCode: scheme,
    schemeLabel: schemeLabelOf(scheme),
    skippedNoEntitlement: !entitledNextYear,
  }
}

// 季度边界（本地时区字符串）：month 1-12
function quarterOfMonth(month) {
  return Math.floor((month - 1) / 3) + 1
}

function quarterRange(year, quarter) {
  const startMonth = (quarter - 1) * 3 + 1
  const endMonth = startMonth + 2
  const endDay = new Date(year, endMonth, 0).getDate()
  return {
    start: `${year}-${String(startMonth).padStart(2, '0')}-01 00:00:00`,
    end: `${year}-${String(endMonth).padStart(2, '0')}-${String(endDay).padStart(2, '0')} 23:59:59`,
    label: `Q${quarter}`,
  }
}

// 调休到期日：当季入账在下一季度末清零
function compExpiryOf(year, quarter) {
  const nextQuarter = quarter === 4 ? { year: year + 1, quarter: 1 } : { year, quarter: quarter + 1 }
  return quarterRange(nextQuarter.year, nextQuarter.quarter).end.slice(0, 10)
}

let cache = { at: 0, items: [] }
const CACHE_TTL_MS = 30 * 1000

function invalidateTierCache() {
  cache = { at: 0, items: [] }
}

async function listTierRows() {
  if (Date.now() - cache.at < CACHE_TTL_MS && cache.items.length) return cache.items
  const items = await query('SELECT * FROM attendance_annual_leave_tiers ORDER BY scheme_code ASC, min_years ASC')
  cache = { at: Date.now(), items }
  return items
}

function tierPayload(row) {
  return {
    id: Number(row.id),
    schemeCode: row.scheme_code || 'mainland',
    minYears: Number(row.min_years),
    days: Number(row.days),
    plusPerYear: row.plus_per_year === null || row.plus_per_year === undefined ? null : Number(row.plus_per_year),
    maxDays: row.max_days === null || row.max_days === undefined ? null : Number(row.max_days),
    note: row.note || '',
  }
}

function normalizeTiers(body) {
  const items = Array.isArray(body?.items) ? body.items : []
  if (!items.length) throw badRequest('档位表至少保留一行')
  const seen = new Set()
  return items.map((item) => {
    const schemeCode = String(item?.schemeCode || '').trim()
    if (!SCHEME_CODES.has(schemeCode)) throw badRequest('方案代码不正确')
    const minYears = Math.trunc(Number(item?.minYears))
    const days = Number(item?.days)
    const plusPerYear = item?.plusPerYear === null || item?.plusPerYear === undefined || item?.plusPerYear === '' ? null : Number(item.plusPerYear)
    const maxDays = item?.maxDays === null || item?.maxDays === undefined || item?.maxDays === '' ? null : Number(item.maxDays)
    if (!Number.isFinite(minYears) || minYears < 0 || minYears > 100) throw badRequest('满年数需为 0~100 的整数')
    const seenKey = `${schemeCode}:${minYears}`
    if (seen.has(seenKey)) throw badRequest(`${schemeCode} 方案满 ${minYears} 年档位重复`)
    seen.add(seenKey)
    if (!Number.isFinite(days) || days <= 0 || days > 365) throw badRequest('年度天数需为 0~365 之间的数字')
    if (plusPerYear !== null && (!Number.isFinite(plusPerYear) || plusPerYear < 0 || plusPerYear > 30)) throw badRequest('每年加天数需为 0~30 之间的数字')
    if (maxDays !== null && (!Number.isFinite(maxDays) || maxDays <= 0 || maxDays > 365)) throw badRequest('封顶天数需为 0~365 之间的数字')
    return { schemeCode, minYears, days, plusPerYear, maxDays, note: String(item?.note || '').trim().slice(0, 200) || null }
  })
}

// 整表替换：事务内删旧插新
async function replaceTiers(body) {
  const items = normalizeTiers(body)
  await transaction(async (connection) => {
    await connection.execute('DELETE FROM attendance_annual_leave_tiers')
    for (const item of items) {
      await connection.execute(
        `INSERT INTO attendance_annual_leave_tiers (scheme_code, min_years, days, plus_per_year, max_days, note)
         VALUES (:schemeCode, :minYears, :days, :plusPerYear, :maxDays, :note)`,
        item,
      )
    }
  })
  invalidateTierCache()
  return items.length
}

// 给员工 payload 附加档位年限、建议额度与年末结转预览（spec 005 + spec 023）
async function decorateAnnualLeaveSuggestion(items, options = {}) {
  const tiers = await listTierRows()
  const today = options.today || new Date()
  const year = today.getFullYear()
  const yearEndKey = `${year}-12-31`
  const nextYearStartKey = `${year + 1}-01-01`
  const vintageMap = options.vintageMap || null
  return items.map((item) => {
    const tierYears = tierYearsOf(item.hireDate, today)
    const schemeCode = schemeOf(item.annualLeaveRule)
    const annualEntitledDays = suggestedDaysOf(tierYears, tiers, schemeCode)
    const entitledAtYearEnd = isAnnualLeaveEntitledOn(item, yearEndKey)
    const carryoverModeAtYearEnd = effectiveCarryoverModeOn(item, yearEndKey)
    const stats = vintageMap ? vintageMap.get(Number(item.id)) : null
    const entitledNextYear = isAnnualLeaveEntitledOn(item, nextYearStartKey)
    // 次年 1 月 1 日总特休（jian 验收反馈）：预计结转 + 次年按档位全额发放（不是跨档差额）；
    // 清零规则结转按 0 计；无特休权益整项跳过；次年 1-1 前离职者不发放
    const leaveKey = normalizeDateKey(item.leaveDate)
    const grantEligibleNextYear = !(leaveKey && leaveKey <= nextYearStartKey)
    const nextTierYears = item.hireDate ? tierYearsOf(item.hireDate, new Date(year + 1, 0, 1)) : null
    const nextYearGrantDays = !grantEligibleNextYear || nextTierYears === null
      ? 0
      : (suggestedDaysOf(nextTierYears, tiers, schemeCode) ?? 0)
    const preview = item.attendanceEnabled === false
      ? null
      : calculateVintageCarryover({
        totalBalance: stats ? stats.totalBalance : item.annualLeaveBalanceDays,
        priorBalance: stats ? stats.priorBalance : 0,
        leaveUsedInYear: stats ? stats.leaveUsedInYear : 0,
        leaveVoidInYear: stats ? stats.leaveVoidInYear : 0,
        otherDeductInYear: stats ? stats.otherDeductInYear : 0,
        schemeCode,
        carryoverMode: carryoverModeAtYearEnd,
        entitled: entitledAtYearEnd,
        settled: Boolean(stats?.settled),
        entitledDays: annualEntitledDays,
      })
    const nextYearUpgrade = item.attendanceEnabled === false
      ? null
      : calculateNextYearTierUpgrade({
        hireDate: item.hireDate,
        leaveDate: item.leaveDate,
        schemeCode,
        tiers,
        year,
        entitledNextYear,
      })
    return {
      ...item,
      annualLeaveScheme: schemeCode,
      annualLeaveTierYears: tierYears,
      annualLeaveSuggestedDays: annualEntitledDays,
      annualLeaveCarryoverPreview: preview,
      // 次年跨档预告（jian 验收反馈：员工卡片内直接展示，不依赖底部汇总卡）
      annualLeaveNextYearUpgrade: nextYearUpgrade,
      // 年末结转区块（jian 复验：一块讲完来年全貌）——结转 + 次年发放 + 总计 + 次年档位说明同口径下发，前端不推算
      annualLeaveNextYearTotal: item.attendanceEnabled === false
        ? null
        : !entitledNextYear
          ? { skipped: 'no_entitlement' }
          : {
              carryoverDays: preview ? preview.resultDays : 0,
              grantDays: nextYearGrantDays,
              totalDays: roundDays((preview ? preview.resultDays : 0) + nextYearGrantDays),
              nextTierYears,
              upgraded: Boolean(nextYearUpgrade),
              currentTierYears: nextYearUpgrade ? nextYearUpgrade.currentTierYears : tierYears,
              currentTierDays: nextYearUpgrade ? nextYearUpgrade.currentDays : (suggestedDaysOf(tierYears, tiers, schemeCode) ?? 0),
            },
    }
  })
}

module.exports = {
  SCHEMES,
  schemeOf,
  schemeLabelOf,
  normalizeDateKey,
  isAnnualLeaveEntitledOn,
  effectiveCarryoverModeOn,
  ensureAnnualLeaveTierSchema,
  listTierRows,
  tierPayload,
  tierYearsOf,
  suggestedDaysOf,
  annualEntitledDaysOf,
  replaceTiers,
  decorateAnnualLeaveSuggestion,
  carryoverRateOf,
  floorHalfDay,
  calculateVintageCarryover,
  carryoverPreviewOf,
  calculateNextYearTierUpgrade,
  quarterOfMonth,
  quarterRange,
  compExpiryOf,
}
