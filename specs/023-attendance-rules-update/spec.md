# Spec 023: 考勤规则更新（特休 vintage 结转、自动发放跨档、参与假勤开关、特休特殊规则）

**Date**: 2026-12-05 ｜ **Status**: 已确认（依据 `~/briefs/oms-attendance-rules.md`）

## 目标

围绕 OMS 假勤管理 2027-01-01 正式启用，补齐四项规则与管理能力：

1. **特休年末结转加「前年 vintage 作废」**：每年 12-31 晚结算时，按先进先出（FIFO）先将上一年度及以前发放且今年未用完的特休余额整笔作废，剩余余额（当年发放部分）再乘折算率（陆籍/台籍·常规 0.5，台籍·特批 0.6），向下取整至 0.5 天结转次年。
2. **按入职年限自动发放 / 跨档自动补差 + 跨档预告**：
   - 每年 1 月 1 日（含 1 月 1–3 日幂等补跑窗口）按员工入职日期与「特休档位表」自动发放当年特休额度，入账留台账记录（`annual_grant`）。
   - 已获得当年自动发放的员工，若年内因入职日期、特休级别或档位表调整发生跨档升级，自动补足差额并留台账记录（`tier_upgrade`）。
   - 在现有「员工与余额」页内并入「年末结转与次年跨档预告」区块（不新开页面/模块），集中展示年末结转预览（含前年作废、折算/清零）、下一年跨档员工名单（跨档日期、现档→新档、自动增加天数）及最近自动发放/补差/结转对账记录。
3. **员工管理弹窗恢复「参与假勤」开关**：在 `EmployeeManageDialog` 中恢复 `attendanceEnabled` 开关并持久化，用于高管豁免（如运营负责人林智强）、离职人员排除；关闭后不参与申请/代理/报表/自动发放/年末折算与提醒，但审批权限（仅认 `users.role`）完全不受影响。
4. **员工级「特休特殊规则」配置**（不写死人名）：在 `attendance_employee_profiles` 新增两项可逆配置，均带生效日期（可空，空即立即生效）与备注，并在员工管理弹窗同一层维护：
   - **特休权益**（`annual_leave_entitled`：有 / 无）：设为「无」且到达生效日后，自动发放/跨档补差跳过、年末折算与提醒跳过、请假界面特休按钮置灰不可选、后端拒绝创建/修改/提交特休申请。
   - **年末结转方式**（`annual_leave_carryover_mode`：正常 / 清零）：设为「清零」且在结算日（12-31）生效后，年末结算余额直接归零，不走 vintage + 折算率。

## 数据模型变更（惰性迁移 `ensureSchema`）

### `attendance_employee_profiles` 新增列
- `annual_leave_entitled TINYINT(1) NOT NULL DEFAULT 1`
- `annual_leave_entitled_effective_date DATE NULL`
- `annual_leave_entitled_note VARCHAR(255) NULL`
- `annual_leave_carryover_mode VARCHAR(32) NOT NULL DEFAULT 'normal'`
- `annual_leave_carryover_effective_date DATE NULL`
- `annual_leave_carryover_note VARCHAR(255) NULL`

### `attendance_balance_ledger` 新增列与索引
- `settlement_year SMALLINT NULL`（记录 `annual_grant` / `tier_upgrade` / `vintage_expire` / `year_end_carryover` 归属年份，便于精确幂等与年度已发额累计；兼容历史无此列记录按 `note LIKE '${year} 年末%'` 回退）
- `KEY idx_attendance_balance_settlement (balance_type, action, settlement_year)`

### 新增台账 `action` 值
- `vintage_expire`：年末前年/往年未用完特休作废（`delta_hours < 0`）
- `annual_grant`：年度特休自动发放（`delta_hours > 0`）
- `tier_upgrade`：年资跨档自动补差（`delta_hours > 0`）

## 核心算法

### 1. 特休 vintage + 折算率（结算年 `Y`）
- `priorBalance = max(0, SUM(delta_hours WHERE created_at < '${Y}-01-01 00:00:00'))`
- `netLeaveUsed = max(0, SUM(-delta_hours WHERE action = 'use' in Y) - SUM(delta_hours WHERE action = 'void' in Y))`
- `otherDeduct = SUM(-delta_hours WHERE action NOT IN ('use', 'year_end_carryover', 'vintage_expire') AND delta_hours < 0 in Y)`
- `consumedInYear = netLeaveUsed + otherDeduct`
- `priorExpiredDays = min(max(0, totalBalance), max(0, priorBalance - consumedInYear))`
- `remainingDays = max(0, totalBalance - priorExpiredDays)`
- 若 `carryover_mode === 'zero'`（对 `${Y}-12-31` 生效）：`resultDays = 0`（整笔清零，记 `year_end_carryover`）。
- 若 `carryover_mode === 'normal'`：`resultDays = floorHalfDay(remainingDays * rate)`；`priorExpiredDays > 0` 记 `vintage_expire`，`resultDays - remainingDays !== 0` 记 `year_end_carryover`。

### 2. 自动发放与跨档补差
- 档位年限沿用 spec 005 满年对齐自然年底公式：`tierYears = max(0, year - hireYear - 1)`，跨档生效日为 `${year + 1}-01-01`。
- 定时调度 `10 0 * * *`（Asia/Shanghai）：
  - 每年 1 月 1–3 日执行 `runAnnualLeaveGrant(year)`（幂等，已有当年发放记录则跳过），跳过 `attendance_enabled = 0`、已离职（`leave_date <= '${year}-01-01'`）、`entitled = 0`（已生效）或无 `hire_date` 员工。
  - 每日执行 `runAnnualLeaveTierUpgradeCheck(year)`：仅对当年已获得 `annual_grant` 的员工校验当前档位天数是否大于当年已发总额（`annual_grant + tier_upgrade`），大于则自动补差记 `tier_upgrade`。不在 12 月对未启用自动发放的历史年份补发。

## API 契约

- `GET /api/v1/attendance/employees` & `GET /api/v1/attendance/me`：
  - 返回 `annualLeaveEntitled`、`annualLeaveEntitledEffectiveDate`、`annualLeaveEntitledNote`、`annualLeaveEntitledActive`、`annualLeaveCarryoverMode`、`annualLeaveCarryoverEffectiveDate`、`annualLeaveCarryoverNote`、`annualLeaveCarryoverModeActive`。
  - `annualLeaveCarryoverPreview` 升级为 `{ balanceDays, priorExpiredDays, remainingDays, rate, resultDays, mode, settled, skippedReason? }`。
- `PUT /api/v1/attendance/employees/:id`：
  - 支持更新上述 6 个特殊规则字段（未传则保留原值，向后兼容）。
- `GET /api/v1/attendance/annual-leave-settlement-preview?year=YYYY`（权限 `attendance.view` / `attendance.manage` / `attendance.admin.approve`）：
  - 返回 `{ year, nextYear, summary, carryoverItems, nextYearUpgrades, recentLogs }`。

## 约束

- 不修改任何用户角色与权限（`operations_director` 的 `attendance.approve` 不动）。
- 不修改调休季度清零逻辑。
- 首批特殊规则实例（May / 顾屹屹）不在代码中硬编码。
