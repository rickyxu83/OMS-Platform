# OMS 后端独立摸排报告（Step 1）

> 说明：本报告在**完全未阅读** `~/oms-api-plan/oms-api-plan.md` 与 `~/oms-api-plan/oms-survey-findings.md` 的前提下，通过只读通读本地仓库 `/home/xu/projects/oms`（`main` 分支）后端代码独立形成。所有结论均附具体文件路径与行号证据。

---

## 1. 总体架构与路由挂载

- **技术栈**：Node.js CommonJS + Express 5 (`express@^5.2.1`) + MySQL (`mysql2/promise`，连接池 `dateStrings: true`、`namedPlaceholders: true`)，无 ORM，采用手写参数化 SQL + 惰性 `CREATE TABLE IF NOT EXISTS` / `ensure*` 建表迁列模式。
  - 证据：`backend/package.json#L23-L45`、`backend/src/config/db.js#L4-L14`、`backend/src/modules/service-orders/controller.js#L698-L788`。
- **关键中间件链路**（`backend/src/app.js#L60-L120`）：
  1. `helmet`、`cors`、`express.json({ limit: '15mb' })`、`auditLogger`（全局响应 `finish` 监听，见第 6 节）。
  2. 公开路由：`/api/v1/health`、`/api/v1/auth`、`/api/v1/public/customer-signature-requests`（`service-orders/public-routes.js`）、`/api/v1/public/user-signature-requests`。
  3. 需要认证的业务路由均先经过 `authenticate`，绝大多数模块（含 `/api/v1/customers`、`/api/v1/service-orders`、`/api/v1/devices` 等）紧接着挂载 `requireEngineerOnboardingComplete`。
  4. 支持环境变量 `FEATURE_MODULES_DISABLED` 暗启动关闭部分模块（`backend/src/config/env.js#L66-L69`）。

---

## 2. 工单模块（`service-orders`）接口现状

路由定义于 `backend/src/modules/service-orders/routes.js`，控制器实现于 `backend/src/modules/service-orders/controller.js`（共 4640 行），公开客户签字路由位于 `backend/src/modules/service-orders/public-routes.js`。

### 2.1 认证内端点全清单

| 分类 | HTTP 方法与路径 | 角色权限要求（`requirePermission`） | 控制器函数 | 作用与行为 |
|---|---|---|---|---|
| 读 | `GET /api/v1/service-orders` | `order.view`, `order.engineer.own` | `list` (`controller.js#L1766`) | 分页列表；`engineer` 角色或 `?mine=1` 强制限定本人参与工单 |
| 读 | `GET /api/v1/service-orders/stats/overview` | `dashboard.view`, `order.view`, `order.engineer.own` | `statsOverview` (`controller.js#L1808`) | 概览统计 |
| 读 | `GET /api/v1/service-orders/timesheet/monthly` | `timesheet.view`, `order.engineer.own` | `monthlyTimesheet` | 月度工时统计 |
| 读 | `GET /api/v1/service-orders/customer-signature/latest` | `order.engineer.own` | `getLatestCustomerSignature` (`controller.js#L3487`) | 查询可复用的历史客户签名（详见第 5 节） |
| 读 | `GET /api/v1/service-orders/export-pdf-batch` | `order.view`, `order.engineer.own` | `exportPdfBatch` | 批量导出 PDF |
| 读 | `GET /api/v1/service-orders/:id` | `order.view`, `order.engineer.own` | `detail` | 单据详情（含 `report`、`targetDevices`、`parts`、`installedDevices`、`files`、`engineers`） |
| 读 | `GET /api/v1/service-orders/:id/export-pdf` | `order.view`, `order.engineer.own` | `exportPdf` | 单张工单 PDF 导出 |
| **草稿（读）** | `GET /api/v1/service-orders/draft/self-report` | `order.engineer.own` | `getSelfReportDraft` (`controller.js#L3561`) | 读取单条草稿或全部新建草稿列表（`?all=1` / `?draftKey=` / `?serviceOrderId=`） |
| **草稿（写）** | `PUT /api/v1/service-orders/draft/self-report` | `order.engineer.own` | `saveSelfReportDraft` (`controller.js#L3606`) | 新建或更新工单自报草稿（upsert） |
| **草稿（删）** | `DELETE /api/v1/service-orders/draft/self-report` | `order.engineer.own` | `deleteSelfReportDraft` (`controller.js#L3664`) | 删除指定草稿 |
| **自报提交** | `POST /api/v1/service-orders/self-report` | `order.engineer.own` | `createSelfReport` (`controller.js#L2651`) | 工程师自报新建工单并提交（写多表、删草稿、发邮件/签字链接、写业务审计） |
| **自报修改** | `PUT /api/v1/service-orders/:id/self-report` | `order.engineer.own` | `updateSelfReport` (`controller.js#L3689`) | 修改已有工单的自报内容 |
| 管理写 | `POST /api/v1/service-orders` | `order.create` | `create` (`controller.js#L2532`) | 调度/管理员建单 |
| 管理写 | `PUT /api/v1/service-orders/:id` | `order.edit` | `update` | 编辑工单 |
| 管理写 | `DELETE /api/v1/service-orders/:id` | `order.delete` | `remove` | 删除工单 |
| 管理写 | `POST /api/v1/service-orders/bulk-delete` | `order.bulk-delete` | `bulkRemove` | 批量删除 |
| 管理写 | `POST /api/v1/service-orders/:id/assign` | `order.assign` | `assign` | 派单 |
| 管理写 | `POST /api/v1/service-orders/:id/transition` | `order.approve`, `order.edit`, `order.engineer.own` | `transition` | 状态流转 |
| 管理写 | `POST /api/v1/service-orders/:id/confirm-inspection` | `order.edit`, `order.engineer.own` | `confirmInspectionOrder` | 巡检工单确认 |
| 管理写 | `POST /api/v1/service-orders/:id/cancel` | `order.edit`, `order.approve` | `cancel` | 作废工单 |
| 客户签署 | `POST /api/v1/service-orders/:id/customer-signature-requests` | `order.engineer.own`, `order.edit`, `order.approve` | `createCustomerSignatureRequest` | 生成外部客户电子签名链接 |
| 工时补录 | `POST /api/v1/service-orders/timesheet/manual-entries` | `order.engineer.own`, `timesheet.view` | `createManualTimesheetEntry` | 补录工时 |
| 工时删录 | `DELETE /api/v1/service-orders/timesheet/manual-entries/:id` | `order.engineer.own`, `timesheet.view` | `deleteManualTimesheetEntry` | 删除补录工时 |

> **关键发现（角色权限边界）**：
> `order.engineer.own` 默认授予 `['engineer', 'engineering_supervisor']`（`backend/src/permissions/catalog.js#L42`），而 `admin` 角色被显式排除在 `order.engineer.own` 之外（`backend/src/permissions/store.js#L34-L37`：`ADMIN_SUPERUSER_EXCLUDED_PERMISSIONS = ['order.engineer.own', 'workspace.engineer']`）。因此，**若 API Token 绑定到 `admin` 账号，将无法通过 `requirePermission('order.engineer.own')` 访问草稿/自报端点；API Token 必须绑定到具备 `order.engineer.own` 权限的工程师/工程主管账号（如 `engineer` 或 `engineering_supervisor`）**。

---

## 3. 草稿机制（`self_report_drafts`）

- **数据表结构**（`backend/src/modules/service-orders/controller.js#L733-L788` `ensureSelfReportDraftsTable`）：
  - 表名：`self_report_drafts`
  - 核心列：`id`、`engineer_id`（外键 `users(id)`）、`draft_scope ENUM('create','edit')`、`service_order_id BIGINT UNSIGNED NOT NULL DEFAULT 0`、`draft_key VARCHAR(64) NOT NULL DEFAULT ''`、`payload_json LONGTEXT NOT NULL`、`client_updated_at VARCHAR(40) NULL`、`created_at`、`updated_at`。
  - 唯一键：`uq_self_report_drafts_owner_scope_order_key (engineer_id, draft_scope, service_order_id, draft_key)`。
  - 按 `engineer_id` 强隔离：每个登录用户只能读写自己名下的草稿（`WHERE engineer_id = :engineerId`）。
- **API 行为**：
  - `PUT /api/v1/service-orders/draft/self-report`（`controller.js#L3606-L3662`）：
    - 请求体：`{ payload: { ... }, serviceOrderId?: number|null, draftKey?: string, clientUpdatedAt?: string }`。
    - 校验：`payload` 必须是非空非数组对象（`controller.js#L3612-L3614`）；**不做业务字段必填校验**（必填校验仅在正式提交 `createSelfReport` 时触发），天然适合 AI 预填半成品或完整表单草稿。
    - `draftScope`：`serviceOrderId > 0` 为 `'edit'`（需校验工程师归属该工单），否则为 `'create'`（`serviceOrderId = 0`）。
    - `draftKey`：`'create'` 模式下若未传则自动用 `crypto.randomUUID()` 生成；通过 `INSERT ... ON DUPLICATE KEY UPDATE` 实现幂等更新；响应返回 `{ item: { id, draftScope, serviceOrderId, draftKey, payload, clientUpdatedAt, createdAt, updatedAt } }`。
  - `GET /api/v1/service-orders/draft/self-report`（`controller.js#L3561-L3604`）：
    - `?all=1` 或 `?list=1`：返回当前用户最近 50 条 `create` 草稿 `{ items: [...], item: items[0] || null }`（按 `updated_at DESC, id DESC` 排序）。
    - `?draftKey=<key>`：精确查询单条 `create` 草稿。
    - `?serviceOrderId=<id>`：查询某工单的 `edit` 草稿。
    - 无参数：返回当前用户最新一条 `create` 草稿。
  - `DELETE /api/v1/service-orders/draft/self-report`（`controller.js#L3664-L3687`）：按 `draftKey` 或 `serviceOrderId` 删除；另外 `createSelfReport` 成功提交后会自动清理对应 `draftKey` 的草稿（`controller.js#L3173-L3185`）。
- **前端展示与打开路径（只读确认，未修改前端）**：
  - 侧边栏入口：**工单填写**（路径 `/service-report`，需 `order.engineer.own` 权限，`frontend-admin/src/components/AdminLayout.tsx#L114,L218`、`frontend-admin/src/App.tsx#L34,L292`）。
  - 首页自动拉取 `GET /api/v1/service-orders/draft/self-report?all=1` 渲染草稿卡片/列表（`frontend-admin/src/pages/ServiceReport.tsx#L712-L738`）。
  - 点击草稿跳转到 `/service-report/new?mode=<onsite|remote|office>&draft=1&draftKey=<draftKey>`（`ServiceReport.tsx#L2653,L2763`），表单页加载时检查 `normalizeMode(draftPayload.serviceMode) === routeMode` 并用 `normalizeLoadedForm` 合并默认值填充表单（`ServiceReport.tsx#L777-L790`）。
  - 因此 API 写入的 `payload` 应严格对齐前端 `ReportForm` 字段名（`frontend-admin/src/pages/service-report/types.ts#L256-L298`），特别是 `serviceMode`（`"onsite" | "remote" | "office"`）、`customerId`（字符串）、`customerName`、`contactName`、`contactPhone`、`serviceModules`、`serviceType`、`timesheetCategory`、`issueDescription`、`workContent`、`departureAt`、`actualStartAt`、`actualEndAt`、`returnAt`、`result`、`customerConfirmName`、`customerSignatureFileId`、`customerSignatureMode` 等。

---

## 4. 认证体系、入职拦截与现有 Token 范式

### 4.1 `authenticate` 与入职检查（`backend/src/middleware/auth.js`）

- **凭据提取**（`auth.js#L15-L30`）：优先取 `Authorization: Bearer <token>`，其次取 HttpOnly Cookie `oms_platform_token`（`env.sessionCookieName`）。
- **当前校验逻辑**（`auth.js#L31-L61`）：
  - 仅做 `jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] })`（登录由 `backend/src/modules/auth/controller.js#L106-L114` 签发，12h 过期）。
  - 校验通过后查 `users` 表（必须 `status = 'active'`），将用户对象挂在 `req.user`（含 `id, username, email, login_alias, real_name, phone, role, status, engineer_signature, avatar_path, must_change_password`）。
  - **现状无 API Token 分支、无 `req.authType` 标记、无 Scope 校验中间件**。
- **`requireEngineerOnboardingComplete`**（`auth.js#L99-L116`）：
  - 挂载在 `/api/v1/customers`、`/api/v1/service-orders`、`/api/v1/devices` 等绝大多数业务路由前（`app.js#L95-L115`）。
  - 若 `req.user.must_change_password === 1`，返回 `403`。
  - 若 `req.user.role` 属于 `ROLE_GROUPS.engineerWorkspace`（`['engineer', 'engineering_supervisor']`）且 `req.user.engineer_signature` 为空，返回 `403`（提示先设置工程师手写签名）。
  - **含义**：签发 API Token 时绑定的用户账号必须是 `status='active'`、`must_change_password=0`、且（若为工程师/工程主管）已录入 `engineer_signature`。

### 4.2 仓内已有随机 Token + SHA-256 哈希模式（直接参照范式）

仓内已有两处成熟的「随机明文一次性发放 + SHA-256 落库 + 过期时间 + 状态机」模式：

1. **工程师签名链接表 `user_signature_requests`**（`backend/src/modules/user-signature/controller.js#L12-L138`）：
   - 惰性 DDL `ensureUserSignatureRequestsTable()`：`token_hash CHAR(64) NOT NULL` + `UNIQUE KEY uq_..._token_hash (token_hash)`、`status ENUM('active', 'signed', 'revoked', 'expired') NOT NULL DEFAULT 'active'`、`expires_at DATETIME NOT NULL`、`created_by BIGINT UNSIGNED NOT NULL`、外键关联 `users(id)`。
   - Token 生成：`crypto.randomBytes(32).toString('base64url')`（`L51`）。
   - 哈希函数：`crypto.createHash('sha256').update(String(token || '')).digest('hex')`（`L55-L57`）。
   - 查询时惰性过期：发现 `status === 'active'` 且已过 `expires_at`，就地 `UPDATE ... SET status = 'expired'`。
2. **客户电子签名链接表 `service_order_customer_signature_requests`**（`backend/src/modules/service-orders/controller.js#L703-L731, L1003-L1009`）：
   - 结构完全同构：`token_hash CHAR(64) NOT NULL` 唯一键 + `status ENUM('active','signed','revoked','expired')` + `expires_at DATETIME NOT NULL`。
   - **极其关键的时区陷阱**（`service-orders/controller.js#L114-L120`、`auth/controller.js#L24-L32`）：
     - MySQL 会话时区为 `+08:00`，`DATETIME` 列返回无时区后缀的字符串（`dateStrings: true`），而后端 Docker 容器运行在 `UTC`。
     - 直接 `new Date(row.expires_at)` 会按 UTC 解析导致 **8 小时偏差**（历史事故 PR #74）。
     - **稳妥做法**：在 JS 中比较必须补 `+08:00`（`/[+-]\d{2}:\d{2}$|Z$/i.test(s) ? s : `${s}+08:00``），或者直接在 MySQL SQL 侧使用 `NOW()` / `CURRENT_TIMESTAMP` 判断与写入过期时间。

---

## 5. 客户、联系人与历史签名复用实现

### 5.1 客户与联系人查询（`backend/src/modules/customers/`）

- **路由**（`customers/routes.js`）：
  - `GET /api/v1/customers`：`requirePermission('customer.view', 'order.engineer.own')`（工程师与工程主管均有权限）。
    - 支持参数：`?keyword=` 或 `?q=`（走 `buildLikeSearch` 支持中文简繁体模糊匹配，查 `name / code / address / contact_name / contact_phone / salesperson`）、`?mine=1`、`?salesperson=`、`?page=`、`?pageSize=`（上限 100 或全量分页）。
    - 返回每条客户记录时，会附带 `contacts[]` 列表（从 `customer_contacts` + `customer_contact_usage` 聚合，按当前工程师个人使用频次与最近使用时间优先，再按全局使用频次排序，`customers/controller.js#L930-L1200`）。
  - `GET /api/v1/customers/:id`：`requirePermission('customer.view')`（`engineer` 默认也有 `customer.view`，见 `catalog.js#L48`）。
  - `GET /api/v1/customers/:id/devices`：`requirePermission('customer.view', 'device.view')`（查客户名下设备清单，供工单关联设备）。
- **联系人沉淀**：自报提交时调用 `recordCustomerContact()`（`service-orders/controller.js#L1339`），写入 `customer_contacts` 并递增当前工程师的 `customer_contact_usage`。

### 5.2 历史客户签名复用

- **查询接口**：`GET /api/v1/service-orders/customer-signature/latest`（`service-orders/routes.js`、`controller.js#L3487-L3559`，权限 `order.engineer.own`）。
  - 查询参数：`?customerId=`（优先）、`?customerName=`、`?contactName=`（用于优先命中同一签字人）。
  - 安全与隔离逻辑：
    - 对 `engineerScopedRoles`（`engineer` / `engineering_supervisor`），限定只查当前工程师本人参与过的历史工单，不跨工程师泄漏。
    - 优先匹配**原始签字文件**（`f.owner_id = sr.service_order_id`，避免反复链式引用），且优先命中同 `contactName` 的最近一次签名。
    - 返回：`{ customerSignature: "data:image/png;base64,...", customerSignatureFileId: <id>, customerConfirmName, ... }`（无历史签名则返回 `null`）。
- **提交时防越权校验**：`validateReusableSignatureFile()`（`service-orders/controller.js#L1066`，在 `createSelfReport` `L2922` 调用）会在提交时再次校验传入的 `customerSignatureFileId` 必须归属同一客户且满足工程师可见范围，防止跨客户伪造复用。
- **在草稿中的体现**：草稿 `payload` 可直接携带 `customerSignatureFileId`（及可选 `customerConfirmName` / `customerSignatureMode`），前端打开草稿时会自动还原。

---

## 6. 审计日志实现（`audit_logs`）

审计日志有**两条写入路径**，共同写入 `audit_logs (actor_id, target_type, target_id, action, detail_json, created_at)`：

1. **全局 HTTP 写操作审计中间件**（`backend/src/middleware/audit.js`）：
   - 挂载在 `app.js` 顶层，监听 `res.on('finish')`。
   - 默认仅记录已登录用户（`req.user?.id`）的非 `GET/HEAD/OPTIONS` 请求（另有一个仅针对考勤读接口的临时审计窗口）。
   - `detail_json` 当前包含：`{ method, path, statusCode, ip, location, durationMs, query, body }`，并对 `password|secret|token|api[_-]?key|authorization|cookie|signature|...` 等敏感字段自动脱敏。
   - **适合注入 `authType`**：当请求经由 API Token 认证时，在 `detail` 中写入 `authType: 'api_token'`（以及脱敏后的 `apiTokenId`、`apiTokenName`、`apiTokenScopes`），会话请求可记 `authType: 'session'` 或仅对 API Token 标记（与 Muse 方案对照后再定更稳妥口径）。
2. **业务控制器直写审计**（如 `service-orders/controller.js#L1150` `writeAudit`、`auth/audit.js` `writeAuthAudit`）：
   - 例如 `createSelfReport` 会写 `action='self_report_submit'`、`updateSelfReport` 写 `action='self_report_update'`。
   - 若未来二期放开 `orders:submit`，在 `writeAudit` 中同样合并 `authType: 'api_token'` 可保证业务审计与 HTTP 审计口径一致。
3. **审计查询与展示**（`backend/src/modules/audit-logs/controller.js#L15-L133`、`labels.js`）：
   - `GET /api/v1/audit-logs` 直接解析 `detail_json` 并支持 `keyword` 对 `detail_json` 做全文 `LIKE` 模糊检索（`L102`）。这意味着只要 `detail_json` 写入 `"authType":"api_token"`，管理员在审计日志页直接搜索 `api_token` 即可筛选出所有 API Token 调用记录，**无需修改前端**。

---

## 7. 一期 API 化改造的关键注意点（独立预判）

1. **Token 前缀区分与向后兼容**：建议为 API Token 加固定前缀（例如 `oms_...` 或 `omsk_...`），在 `authenticate` 中仅当 Bearer Token 匹配前缀（或按 JWT 三段式 vs 非 JWT 分流）时走 `api_tokens` 查库校验，完全零开销不影响现有浏览器 JWT/Cookie 会话。
2. **Scope 拦截的“默认拒绝（Deny-by-Default）”原则**：
   - API Token 一旦进入系统，**绝不能只靠角色权限**——因为绑定到工程师/工程主管账号后，角色本身就拥有 `order.engineer.own`、`customer.create/edit/delete`、`device.create/edit`、`attendance.apply` 等大量写权限！
   - 因此必须在中间件层对 `req.authType === 'api_token'` 实施显式白名单 / 三档 Scope 校验（`orders:read` / `orders:draft` / `orders:submit`）：
     - 未被对应 Scope 明确允许的任何端点或方法（包括 `POST /service-orders/self-report`、`PUT /service-orders/:id/self-report`、删除工单、修改客户/设备、提交考勤等）一律返回 **HTTP `403`**。
     - 浏览器普通 JWT/Cookie 登录请求（非 `api_token`）完全跳过 Scope 限制，零影响。
3. **第一期签发限制**：一期只允许签发 `orders:read`、`orders:draft` 两档（硬编码/校验拒绝签发 `orders:submit`，或在签发入口默认仅允许 read+draft 并在代码注释标明二期解锁点）。
4. **时区安全**：`api_tokens.expires_at` 判断过期务必使用 MySQL `NOW()` 或 `+08:00` 归一化，避免容器 UTC vs MySQL `+08:00` 导致的 8 小时过期偏差。
5. **敏感信息脱敏**：`middleware/audit.js` 已对 `token` 键名脱敏，且 `Authorization` header 本身不进 `detail_json`；同时 `api_tokens` 表仅存 `token_hash`（SHA-256 hex），绝不明文落库，也不在接口或日志中回显明文。
