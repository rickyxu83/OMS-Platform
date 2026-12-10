# OMS 假勤接入 API 设计（只读调研）

> **结论先行：可行，最小改造约 4 处文件、零业务逻辑复制。** 现有令牌体系（`orders:*` scope + 端点白名单）扩展一个 `attendance:create` scope 即可；假勤创建申请的服务端函数（`createRequest`/`submitRequest`）可直接复用，API 只加一层薄路由 + scope 校验。需 jian 或管理员在网页上签发带新 scope 的令牌。

---

## 一、现状（已核实）

### 1.1 令牌与白名单机制

- **Scope 定义**：`backend/src/modules/api-tokens/lib/scopes.js`，`API_TOKEN_SCOPES` 冻结枚举（`orders:read` / `orders:draft` / `orders:submit`），`API_SCOPE_RULES` 为**显式端点白名单**（method + 正则 pattern + anyOf scopes），未命中任何规则的端点对 API 令牌一律 403（`matchApiTokenScope`）。
- **鉴权接入**：`backend/src/middleware/auth.js` `authenticate()`——Bearer 令牌命中 `isApiTokenFormat` 后走 `verifyApiToken`，再 `matchApiTokenScope` 校验白名单；scope 不足即 403「API 令牌无权访问该接口」。
- **签发**：`backend/src/modules/api-tokens/routes.js` 挂 `/api/v1/api-tokens/mine`（`requireSessionAuth`），用户自助创建/吊销自己的令牌（`createMine`）；当前**仅工单 scope 可签发**（`PHASE1_ISSUABLE_SCOPES = [orders:read, orders:draft]`），`orders:submit` 预留未解禁。
- **假勤不在射程内**：`API_SCOPE_RULES` 无任何 `/api/v1/attendance/*` 规则，令牌访问假勤端点一律 403。

### 1.2 假勤申请的创建流程（Web 端）

Web 创建请假申请走 `POST /api/v1/attendance/requests`（`requirePermission('attendance.apply')` → `controller.createRequest`）：

| 字段 | 说明 | 校验 |
|---|---|---|
| `requestType` | `leave` / `overtime` / `comp_time` | 类型门禁：调休与加班仅 `engineer`/`driver` 可申；请假全员可申 |
| `leaveType` | 假别 code（`annual`/`sick`/`personal`/`marriage`/`bereavement`） | 假别表驱动：存在且启用才允许；`include_non_working_days` 决定是否含六日/法定假 |
| `startAt` / `endAt` | 起止时间 | 请假按半天槽位（09:00–14:00 / 14:00–18:00 / 09:00–18:00），`calculateWorkingLeaveRange` 掐算时长与工作日数 |
| `hours` | 时长 | 请假必须为半天整数倍（`hours % 4 === 0`）；调休按整小时（最小 1 小时） |
| `reason` | 事由 | 个人/其他假别可填 |
| `delegateEmployeeId` | 代理人 | 请假/调休必填（司机豁免）；代理人不能是本人、须启用考勤、角色范围限同岗位（工程师选工程师/工程主管，销售选销售/销售主管） |
| `overtimeKind` / `overtimeResult` | 加班类型/结果 | 加班由工单带入（见 1.3） |

**审批链**：服务端按申请人角色自动生成（`supervisorRoleForApplicantRoleConnection` 查 `attendance_supervisor_role_rules`，`buildApprovalSteps` 组装逐级审批步骤），前端**不传**审批链。

**草稿状态**：**创建即草稿**（`status='draft'`），前端再调 `POST /api/v1/attendance/requests/:id/submit` 提交进审批链（`submitRequest` 校验 `status='draft'` + 审批角色可用）。创建时不进审批，提交才进。

**「考勤启用」校验**：`currentEmployee` 查 `attendance_employee_profiles` 要求 `attendance_enabled=1`——**考勤关闭的员工（含 jian 若被关闭）创建申请会被 403 拦截**（「当前账号没有启用的员工档案」）。

**余额拦截**：申请提交即拦截（避免审批流走完才发现余额不足）：调休余额不足拦截；特休（`annual`）校验「特休权益 = 无」生效中则拒绝、余额不足拦截。终审仍会复核。

### 1.3 加班的特殊性

加班申请**不与上述 `POST /requests` 同路**：走 `POST /api/v1/attendance/overtime/service-orders/:id/apply`（`createServiceOrderOvertimeRequest`），必须**关联近 5 个工作日内已提交的工单**，按工单实际时间带出时段（去程/回程/工作三段，同批归组 `batch_id`）。**不可复用 `createRequest`**，需单独的工单加班端点（本期可先不覆盖，见「最小改造清单」）。

### 1.4 可复用的服务端函数

| 函数 | 签名 | API 复用性 |
|---|---|---|
| `controller.createRequest(req, res)` | Express handler，读 `req.user`/`req.body` | **可直接复用**：API 路由把 `req.user` 设为令牌绑定用户、`req.body` 透传即可，业务逻辑零复制 |
| `controller.submitRequest(req, res)` | 同上 | **可直接复用**（草稿→提交） |

障碍：`createRequest` 依赖 `req.user.role`（角色门禁）、`req.user.id`（申请人）；API 令牌鉴权后 `req.user` 已是令牌绑定用户，**无需改 controller**。

### 1.5 身份绑定

**建议：令牌绑定用户即申请人**（`req.user.id`），**不允许 payload 传 employee id 替他人申请**。理由：
- 安全：防止令牌被用来冒充他人请假（审批链按申请人角色生成，替他人申请会绕过「代理人不能是本人」「代理期间禁止休假」等校验的对象错位）。
- 简单：`createRequest` 内部用 `currentEmployee(req.user.id)` 查申请人，与 Web 一致。
- 若未来确需代办（行政替员工建单），应单独开 `attendance:manage` scope 走行政流程，不与个人令牌混用。

---

## 二、最小改造清单

### 2.1 要改的文件（4 处）

| 文件 | 改什么 |
|---|---|
| `backend/src/modules/api-tokens/lib/scopes.js` | ① `API_TOKEN_SCOPES` 加 `ATTENDANCE_CREATE: 'attendance:create'`；② `ALL_API_TOKEN_SCOPES` 加入；③ `API_SCOPE_RULES` 加两条规则：`POST /api/v1/attendance/requests`（anyOf: [attendance:create]）、`POST /api/v1/attendance/requests/:id/submit`（anyOf: [attendance:create]）；④ `PHASE1_ISSUABLE_SCOPES` 视解禁策略决定是否加（建议先不加，管理端手工签） |
| `backend/src/modules/attendance/routes.js` | 无需改（`POST /requests` 与 `POST /requests/:id/submit` 已存在，白名单放行后即走 `requirePermission('attendance.apply')` + `authenticate`） |
| `backend/src/middleware/auth.js` | 无需改（`authenticate` 已统一处理 API 令牌 + scope 校验） |
| 前端令牌管理页（如有） | 若管理界面有 scope 勾选框，加 `attendance:create` 选项；若无界面（纯 API 签发），无需改前端 |

### 2.2 Migration

**无需 migration**：`api_tokens` 表已存在（`scopes` 为 JSON 数组），新 scope 只是新枚举值，存量令牌不受影响。

### 2.3 签发操作路径（需 jian/管理员在网页上操作）

当前 `POST /api/v1/api-tokens/mine` 仅允许 `orders:read`/`orders:draft`（`PHASE1_ISSUABLE_SCOPES`）。要签 `attendance:create` 令牌，需二选一：

- **方案 A（推荐，最小）**：管理端/API 临时放行 `attendance:create` 进可签发 scope，jian 登录后在「我的设置 → API 令牌」（如有界面）或调 `POST /api/v1/api-tokens/mine` 自助签一枚 `["attendance:create"]` 令牌。
- **方案 B（不改签发限制）**：管理员在 DB 直接插一条 `api_tokens` 记录（`scopes='["attendance:create"]'`），不推荐（绕过审计）。

**建议方案 A**：在 `PHASE1_ISSUABLE_SCOPES` 或单独的「假勤 scope 签发白名单」里放行 `attendance:create`，让 jian 自助签（与工单令牌同路径）。

### 2.4 测试服验证路径

1. **建测试令牌**：rn 测试服登录 jian 账号（或测试工程师账号），调 `POST /api/v1/api-tokens/mine` body `{"name":"test-attendance","scopes":["attendance:create"],"ttlDays":7}`，记下返回的令牌明文。
2. **调接口验证**（用 `curl` 或 Postman，令牌放 `Authorization: Bearer <token>`）：
   - `POST /api/v1/attendance/requests` body `{"requestType":"leave","leaveType":"personal","startAt":"2026-12-10 09:00","endAt":"2026-12-10 18:00","reason":"测试","delegateEmployeeId":<有效代理人id>}` → 应 201 返回 `{id, status:'draft'}`
   - `POST /api/v1/attendance/requests/<id>/submit` → 应 200 进审批链
   - 用 `orders:read` 令牌调同一接口 → 应 403「API 令牌无权访问该接口」
   - 不带令牌 → 应 401
3. **验证用例**：
   - 正常请假（事假 1 天，含代理人）→ 创建草稿 + 提交成功
   - 特休余额不足 → 创建时拦截（「特休余额不足」）
   - 特休权益 = 无 生效中 → 创建时拦截
   - 考勤关闭员工 → 403「当前账号没有启用的员工档案」
   - 调休/加班（非工程师/司机角色）→ 403 类型门禁
   - 代理人是本人 → 400「代理人不能是本人」
   - 代理人在申请时段已有请假 → 400 拦截

---

## 三、风险与注意点

| 风险 | 说明 | 缓解 |
|---|---|---|
| 审批链生成依赖角色 | `createRequest` 按 `req.user.role` 查审批链；令牌绑定用户的角色即申请人角色，与 Web 一致 | 无需处理 |
| 代理人必填 | 请假/调休必须传 `delegateEmployeeId`；Muse 需先查代理人列表（`GET /api/v1/attendance/delegates`）或让 jian 在配置里固定代理人 | 建议把「查代理人」也加白名单（`attendance:read` 或并入 `attendance:create`） |
| 草稿 vs 提交 | 创建即草稿，需二次调 `submit` 才进审批；Muse 流程要两次调用 | 文档写清两步；或未来加 `POST /requests?submit=true` 一步创建+提交（本期不做） |
| 考勤关闭员工 | 考勤关闭（含高管豁免）的员工创建申请被 403；jian 若被豁免则无法用令牌请假 | 确认 jian 的 `attendance_enabled=1`；若需豁免人员也能请假，需另开管理端口子（本期不做） |
| 加班不覆盖 | 加班走独立的工单关联端点（`POST /overtime/service-orders/:id/apply`），与请假不同路 | 本期只覆盖请假；加班/调休可后续按同模式加 scope + 白名单规则 |

---

## 四、结论

**可行，最小改造约 4 处文件（实际只改 `scopes.js` 一处核心 + 签发放行），零业务逻辑复制、无 migration。** API 只加一层薄路由（白名单规则）+ scope 校验，`createRequest`/`submitRequest` 直接复用。身份绑定用「令牌绑定用户即申请人」，安全且与 Web 一致。

**待 jian/管理员操作**：在管理端放行 `attendance:create` 进可签发 scope 后，自助签发一枚带该 scope 的令牌。

**后续可扩展**：加班（`attendance:overtime` scope + 工单关联端点白名单）、调休（`attendance:comp_time` scope）、查余额/台账（`attendance:read` scope）按同模式叠加。

---

*文档版本：v1（2026-12-07）｜只读调研，未改代码、未建令牌、未动数据库*
