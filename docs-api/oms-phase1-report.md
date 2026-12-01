# OMS API 化第一期实施报告（`oms-api-phase1`）

> 实施日期：2026-11-30  
> 仓库与本地分支：`/home/xu/projects/oms`（主工作区保持干净在 `main` `67bb835d`）；代码改动位于独立 worktree `/home/xu/projects/oms/.worktrees/oms-api-phase1`，本地分支 `feat/oms-api-phase1`（commit `e7bac694`）  
> 测试服部署目标：`rn`（RackNerd 测试服，`/opt/oms-platform-asset-test`，访问地址 `https://oms.tinypanel.de`）  
> 红线确认：**未 push 至 GitHub、未合并 `main`、未触碰生产服 `tencent`、未修改前端 `frontend-admin/`**。

---

## 一、独立摸排与 Muse 方案对照（差异与更稳妥口径）

独立摸排报告（见同目录 `oms-survey.md`）先于阅读 `~/oms-api-plan/oms-api-plan.md` 与 `~/oms-api-plan/oms-survey-findings.md` 完成。两份调研在总体方向上高度一致（业务 REST API 现成、草稿存服务端 `self_report_drafts`、签名复用与联系人沉淀在后端、零现有 API Token 机制），但在以下 **5 处关键技术细节** 存在实质差异，本实施均采用**更稳妥口径**：

| 序号 | 对比点 | Muse 方案 / 摸排口径 | 独立摸排实证发现 | 实施采用的更稳妥口径 |
|---|---|---|---|---|
| 1 | **Scope 拦截实现机制（核心差异）** | `oms-api-plan.md#L61` 建议把 scope 翻译成「令牌可用的权限点集合」，直接复用路由上已有的 `requirePermission(...)` 校验，认为这样草稿令牌调不到提交端点。 | **该方案物理上挡不住提交！** `backend/src/modules/service-orders/routes.js` 中，草稿三件套（`GET/PUT/DELETE /draft/self-report`）与自报提交/编辑（`POST /self-report`、`PUT /:id/self-report`）、作废、删单等全部共用**同一个权限点 `order.engineer.own`**。仅按 `requirePermission` 过滤无法把草稿与提交拆开。 | 在新模块 `api-tokens` 中实现**默认拒绝（Deny-by-Default）的「方法 + 路径」显式三档 Scope 白名单**（`matchApiTokenScope`），在 `authenticate` 中对 `api_token` 请求强制校验，**并与既有 `requirePermission` + `requireEngineerOnboardingComplete` 取交集**。草稿令牌调用提交或任意非白名单端点均物理返回 `403`。 |
| 2 | **新建草稿场景取联系人端点** | `oms-api-plan.md#L21,L89` 标注需实施时确认是否有现成联系人端点，没有则补只读端点。 | **无需补新端点**：`GET /api/v1/customers`（及 `GET /api/v1/customers/:id`）已直接在每条客户记录上附带 `contacts[]` 数组（含 `useCount`、`lastUsedAt`、`engineerUseCount`、`engineerLastUsedAt`），按当前工程师常用频次排序（`customers/controller.js#L930-L1200`）。 | 直接复用 `GET /api/v1/customers` 与 `GET /api/v1/customers/:id`，零新增业务接口。 |
| 3 | **Bearer 令牌分流方式** | `oms-api-plan.md#L51` 建议先按 Bearer 哈希查 `api_tokens`，未命中再回落走 JWT 校验。 | 若用固定前缀（`oms_pat_`）区分 API 令牌与 JWT：① 正常 JWT 请求零额外查库开销；② 吊销/过期/拼错的 API 令牌直接返回精准 `401`（`API 令牌已吊销`/`API 令牌已过期`/`API 令牌无效`），不会错误回落到 `jwt.verify` 报模糊错误。 | 生成带 `oms_pat_` 前缀的 256-bit 随机令牌（`oms_pat_` + `crypto.randomBytes(32).toString('base64url')`）；`authenticate` 按前缀精确分流。 |
| 4 | **`expires_at` 时区陷阱与状态机** | `oms-api-plan.md#L48-L49` 列了 `expires_at` 与 `status`（`active`/`revoked`），未提时区坑与 `expired` 状态。 | 仓库存在历史事故（PR #74，`auth/controller.js#L24-L32`）：MySQL `DATETIME` 固定 `+08:00` 且无时区后缀，而后端容器为 `UTC`，直接 `new Date()` 会偏移 8 小时。且仓内签名链接表状态机包含 `'expired'` 惰性落库。 | 签发过期时间用 MySQL `DATE_ADD(NOW(), INTERVAL :ttlSeconds SECOND)` 写入；校验时对 `DATETIME` 显式补 `+08:00` 归一化，过期时惰性更新 `status='expired'`，与 `user_signature_requests` 一致。 |
| 5 | **次要事实校准** | `oms-survey-findings.md#L161` 写角色共 15 个，且未对全仓 grep `apiKey`；`oms-survey.md` 误将公开客户签署挂载路径记为 `/api/v1/public/...`。 | 实际 `catalog.js` 共 **14 个角色**；本地全仓 `rg` 确认除出站 AI/高德密钥外零既有 API Token 机制；`app.js#L92` 确认公开客户签署挂载路径确为 `/api/v1/customer-signature-requests`（此项以 Muse 摸排为准）；另确认 `admin` 被显式排除在 `order.engineer.own` 外，故工单草稿令牌必须绑定具备 `order.engineer.own` 的账号（如 `engineer` / `engineering_supervisor`）。 | 测试服验证令牌绑定徐坚账号 `ricky.xu@starkgrp.com`（`id=4`，`role=engineer`，`has_sig=1`，`must_change_password=0`）。 |

---

## 二、代码改动清单（本地分支 `feat/oms-api-phase1`）

全部代码遵循仓库 `backend/src/modules/README.md` 深模块规范（外部仅通过模块根入口 `index.js` 导入，内部实现放 `lib/`，单元测试放 `tests/`）：

### 新增文件
1. `backend/src/modules/api-tokens/index.js` — 模块公共入口。
2. `backend/src/modules/api-tokens/lib/store.js` — 惰性建表 `ensureApiTokensTable()`（表名 `api_tokens`，字段含 `user_id / name / token_prefix / token_hash CHAR(64) UNIQUE / scopes_json / status ENUM('active','revoked','expired') / expires_at / last_used_at / revoked_at / created_by`）、随机令牌生成、SHA-256 哈希、`+08:00` 时区安全过期检查、`createApiToken` / `verifyApiToken` / `revokeApiToken` / `listApiTokens`。
3. `backend/src/modules/api-tokens/lib/scopes.js` — 三档 Scope 常量（`orders:read` / `orders:draft` / `orders:submit`）、第一期签发白名单（仅 `orders:read` + `orders:draft`，默认拒绝签发 `orders:submit`）、默认拒绝的「方法 + 路径」Scope 校验器 `matchApiTokenScope()`。
4. `backend/src/modules/api-tokens/tests/api-tokens.test.js` — 覆盖一期签发限制、`+08:00` 时区判定、三档 Scope 白名单与默认拒绝、`authenticate` 中间件（合法/403/吊销 401/过期 401/普通 JWT 零影响）以及 `auditLogger` 写入 `authType: "api_token"`。
5. `backend/scripts/issue-api-token.js` — 一期命令行管理工具（签发 / 列表 / 吊销，明文仅签发时输出一次）。

### 最小修改文件
1. `backend/src/middleware/auth.js` — 在 `authenticate` 中增加 `oms_pat_` API 令牌校验分支，挂载 `req.user`、`req.authType = 'api_token'`、`req.apiToken`，并执行 `matchApiTokenScope()` 拦截；普通 JWT/Cookie 链路挂载 `req.authType = 'session'`，行为零变化；另导出 `requireApiScope`。
2. `backend/src/middleware/audit.js` — 当 `req.authType === 'api_token'` 时，在 `audit_logs.detail_json` 附加 `authType: 'api_token'`、`apiTokenId`、`apiTokenName`。
3. `backend/src/app.js` — 将认证路由挂载顺序调整为 `auditLogger, authenticate, ...`，确保 API 令牌因 Scope 越权被 `403` 拒绝时，写操作越权尝试同样被完整记入 `audit_logs`（而未通过 `401` 认证的无效令牌因无 `req.user` 不会产生脏审计）。
4. `backend/src/modules/service-orders/controller.js` — 仅在 `createSelfReport`（`self_report_submit`）与 `updateSelfReport`（`self_report_update`）两处 `writeAudit` 传入 `apiTokenAuditDetail(req)`（+11/-2 行，未重构主体代码），为二期开放提交预留一致的业务审计来源标记。
5. `backend/package.json` — 新增 `"api-token": "node scripts/issue-api-token.js"`，并将 `api-tokens.test.js` 纳入 `npm run test:unit`。

### 三档 Scope 放行矩阵（默认拒绝，未列端点一律 403）

| Scope | 一期可否签发 | 放行端点 |
|---|---|---|
| `orders:read` | 是 | `GET /api/v1/auth/me`、`GET /api/v1/customers`、`GET /api/v1/customers/:id`、`GET /api/v1/customers/:id/devices`、`GET /api/v1/service-orders`、`GET /api/v1/service-orders/:id`、`GET /api/v1/service-orders/customer-signature/latest`、`GET /api/v1/service-orders/draft/self-report` |
| `orders:draft` | 是 | `GET /api/v1/auth/me`、`GET /api/v1/service-orders/draft/self-report`、`PUT /api/v1/service-orders/draft/self-report`、`DELETE /api/v1/service-orders/draft/self-report` |
| `orders:submit` | **否（二期开放）** | `GET /api/v1/auth/me`、`POST /api/v1/service-orders/self-report`、`PUT /api/v1/service-orders/:id/self-report` |

---

## 三、测试服部署与验证结果

### 3.1 本地静态与单元测试（worktree 内执行）
- `npm run check`（全量 `node --check`）：**通过**
- `node src/modules/api-tokens/tests/api-tokens.test.js`：**通过**
- `npm run test:unit`（全部 18 组单元测试）：**全部通过**
- `npm run lint:boundaries`（`depcruise`）：本改动 **0 新增违例**
- `npm run check:reuse`：**通过（无新增违例）**

### 3.2 测试服 `rn` 部署方式（严格不推 GitHub）
因 `scripts/deploy.sh` 默认会执行 `git push origin`，本次未调用 `deploy.sh`，而是按其 `deploy_backend` 等价步骤手工安全部署到 `rn`（`/opt/oms-platform-asset-test`）：
1. 确认 `rn` 无其他分支占用后写入 `.deploy-lock/info`（`feat/oms-api-phase1`）；
2. 备份原后端源码至 `/opt/oms-platform-asset-test/backups/backend-src-20261130064408`；
3. 从本地 worktree 增量 `rsync` 后端源码至 `rn:/opt/oms-platform-asset-test/app/backend/`；
4. 在 `rn` 执行 `docker compose build backend && docker compose up -d backend`；
5. 健康检查 `GET https://oms.tinypanel.de/api/v1/health` 返回 `{"ok":true}`（HTTP 200）。

### 3.3 测试服 `curl` 全链路实测结果

| 验证项 | 请求 / 操作 | 实测结果 | 状态 |
|---|---|---|---|
| 一期禁止签发 `orders:submit` | `issue-api-token.js --scopes orders:read,orders:submit` | 退出码 1，`Error: 当前阶段不允许签发权限范围：orders:submit` | 通过 |
| 签发 `read+draft` 令牌 | `issue-api-token.js --user ricky.xu@starkgrp.com --scopes orders:read,orders:draft` | 正常生成 `oms_pat_...`，库内仅存 SHA-256 哈希，`expires_at` 精确为北京时间 +30 天 | 通过 |
| 身份自检 | `GET /api/v1/auth/me` | HTTP `200`，返回徐坚（`id=4`, `role=engineer`, `requiresOnboarding=false`） | 通过 |
| 查客户（含联系人） | `GET /api/v1/customers?keyword=精元&pageSize=5` | HTTP `200`，返回 2 条匹配客户，首条 `id=42`（常熟精元电脑有限公司）自带 `contacts[]`（鲁诗意 `0512-52922228`） | 通过 |
| 查客户设备 | `GET /api/v1/customers/42/devices` | HTTP `200`，返回客户名下设备（如 `H3C S3100V2`） | 通过 |
| 查可复用签名 | `GET /api/v1/service-orders/customer-signature/latest?customerId=42&...` | HTTP `200`，正常返回（该测试客户无历史签名，返回 `customerSignatureFileId: null`） | 通过 |
| 存草稿 | `PUT /api/v1/service-orders/draft/self-report` | HTTP `200`，落库 `self_report_drafts.id=492`，返回 `draftKey=b086e6ac-fd8f-4442-8299-9a2981e7bdc6` | 通过 |
| 读单条草稿 | `GET /api/v1/service-orders/draft/self-report?draftKey=b086e6ac-...` | HTTP `200`，完整回读 `payload` 全部字段 | 通过 |
| 读草稿列表 | `GET /api/v1/service-orders/draft/self-report?all=1` | HTTP `200`，列出 `['b086e6ac-fd8f-4442-8299-9a2981e7bdc6']` | 通过 |
| 查本人工单列表 | `GET /api/v1/service-orders?mine=1&pageSize=3` | HTTP `200`，返回 `total=30` | 通过 |
| **草稿令牌调新建自报提交** | `POST /api/v1/service-orders/self-report` | **HTTP `403`**，`{"error":{"message":"API 令牌缺少所需权限范围：orders:submit"}}` | 通过 |
| **草稿令牌调编辑自报提交** | `PUT /api/v1/service-orders/1/self-report` | **HTTP `403`**，`{"error":{"message":"API 令牌缺少所需权限范围：orders:submit"}}` | 通过 |
| 草稿令牌越权删工单 | `DELETE /api/v1/service-orders/1` | **HTTP `403`**，`{"error":{"message":"API 令牌无权访问该接口"}}` | 通过 |
| 草稿令牌越权写客户 | `POST /api/v1/customers` | **HTTP `403`**，`{"error":{"message":"API 令牌无权访问该接口"}}` | 通过 |
| 草稿令牌越权查用户 | `GET /api/v1/users` | **HTTP `403`**，`{"error":{"message":"API 令牌无权访问该接口"}}` | 通过 |
| 吊销令牌立即失效 | `--revoke` 后调用 `GET /api/v1/customers` | **HTTP `401`**，`{"error":{"message":"API 令牌已吊销"}}` | 通过 |
| 审计日志来源标记 | 查询 `audit_logs`（`#75209`–`#75213`） | 200 存草稿与 403 被拒提交均落库，含 `"authType":"api_token"`、`"apiTokenId"`、`"apiTokenName"`，且无明文令牌泄漏 | 通过 |

> 自测用临时令牌（`id=1`、`id=2`）均已吊销，不残留无人持有的活跃凭据；测试草稿 `b086e6ac-fd8f-4442-8299-9a2981e7bdc6` 已保留在测试服徐坚名下，方便徐直接在网页端打开验收（操作步骤见 `oms-verification.md`）。

---

## 四、追加增强：AI 语义填单与通用跨 Agent Skill（commits `8dc52dce`、`48c1ef2c`）

在徐确认测试服草稿无误后，继续在本地分支 `feat/oms-api-phase1` 补齐了面向口述填单与上下文排错转工单的三项配套能力，并已同步部署至 `rn` 测试服验证通过：

1. **客户搜索「拼音同音兜底 + 本人常用优先排序」**（`backend/src/utils/pinyin-search.js`、`backend/src/modules/customers/controller.js`）：
   - 复用仓内已有的 `pinyin-pro`，在精确/简繁匹配 0 命中时自动按连续拼音音节序列兜底（实测搜语音误识别词 `晶圆`，返回 `matchMode: "pinyin"`，命中常熟精元与江苏精元）；
   - 新增 `?mineFirst=1`（对 `api_token` 默认启用），按当前工程师本人历史工单数与最近服务时间优先排序，同时不隐藏未服务过的客户。
2. **语义草稿合成接口 `POST /api/v1/service-orders/draft/compose`**（`backend/src/modules/service-orders/draft-compose.js`，纳入 `orders:draft` scope 白名单）：
   - 支持 `customerKeyword` 自动检索，遇到同音字命中（`customer_pinyin_confirm`）或重名多命中（`customer_ambiguous`）先返回排序候选列表要求确认，不写错草稿；
   - 客户确定后自动补齐地址/经纬度、当前工程师最常用联系人、可复用的历史客户签名 `customerSignatureFileId`、并返回客户名下已登记设备清单 `customerDevices`；
   - 严格校验服务方式/模块白名单与四段时间先后顺序（非法直接 `400`），支持传同一 `draftKey` 做多轮增量补全，最终返回 `readyForSubmit`、`missingFields`、`warnings` 及一键直达网页链接 `draftUrl`。
   - 测试服实测（`customerId=42` 常熟精元）：自动带出联系人鲁诗意、自动复用历史签名 `fileId=333`、关联设备 `40` 并返回直达草稿 `draftKey=c95a41ab-a054-47f1-be48-78c487f7f25b`（`readyForSubmit: true`）；`orders:read` 只读令牌调该接口被 `403` 拦截，草稿令牌调 `POST /self-report` 仍被 `403` 拦截。
3. **通用跨 Agent Skill**：
   - `docs-api/oms-service-order-skill/SKILL.md` + 零依赖脚本 `docs-api/oms-service-order-skill/scripts/oms-draft.mjs`；
   - 同时覆盖「模式 A：自然口述填单（推算四段时间、反推简短工单标题、模块归类）」与「模式 B：上下文排错转工单（自动回溯排错对话生成脱敏总结，先给用户确认再补元信息落草稿）」，可直接用于 Muse 及任意其他 AI Agent。

---

## 五、后续待徐确认事项

1. 请按同目录 `oms-verification.md` 在测试服网页端打开草稿并核对字段与审计记录；
2. 验收通过后，再决定是否将本地分支 `feat/oms-api-phase1` 推送 GitHub、建 PR 合入 `main` 并部署生产；
3. 下一步进入 OpenAPI 文档与 MCP 适配层时，可直接复用本次验证通过的端点与草稿 `payload` 结构。
