# 022 API 令牌自助管理（个人设置页生成/吊销）

## 背景

第一期（feat/oms-api-phase1）已落地 API 令牌认证（`oms_pat_` 前缀、三档 scope 体系、显式白名单放行），
但签发只能 SSH 到服务器、在后端容器里跑 `backend/scripts/issue-api-token.js`，普通用户无法自助。
佬裁决：**令牌应该在每个人自己的设置界面里有生成的地方，生成后给 AI（Muse 等）用。**

## 目标

1. 每个登录用户可在管理端「个人设置」弹窗自助生成、查看、吊销**自己的** API 令牌。
2. 明文令牌只在生成响应里返回一次，前端提供复制按钮并明确提示；数据库只存 SHA-256 哈希（沿用现有 `api_tokens` 表与 store，不改结构）。
3. 管理令牌只允许网页会话（JWT cookie/Bearer）认证，**API 令牌自身不能用来生成或吊销令牌**（防止令牌自我扩散/提权）。

## 后端改动（worktree `.worktrees/oms-api-token-ui`，分支 `feat/oms-api-token-ui`，基于 feat/oms-api-phase1）

新增 `backend/src/modules/api-tokens/routes.js`，挂载于 `app.js`：

```
app.use('/api/v1/api-tokens', auditLogger, authenticate, apiTokenRoutes)
```

| 端点 | 说明 |
| --- | --- |
| `GET /api/v1/api-tokens/mine` | 列出本人的令牌（复用 `listApiTokens({ userId })`），不含哈希 |
| `POST /api/v1/api-tokens/mine` | 生成令牌：body `{ name, scopes, ttlDays }`；复用 `createApiToken`，`allowSubmit=false`（第一期只放行 `orders:read`、`orders:draft`）；返回含 `plainToken`（仅此一次） |
| `DELETE /api/v1/api-tokens/mine/:id` | 吊销本人令牌：先查属主，非本人 404/403，再调 `revokeApiToken` |

约束：

- 仅 `req.authType === 'session'` 可用；`api_token` 认证访问一律 403。
- 每用户最多同时持有 **10 枚 active 令牌**（防无限积压；超限 400 提示先吊销）。
- `name` 必填（≤128 字符）；`scopes` 至少选一个；`ttlDays` 默认 90、最大 365（沿用 store 校验）。
- 审计：走现有 `auditLogger` 中间件，吊销/生成均留痕。

测试：扩展 `backend/src/modules/api-tokens/tests/`，新增路由层用例（mock db，沿用现有测试基建）：

- session 认证可 list/create/revoke；plainToken 只在 create 返回。
- api_token 认证访问三个端点一律 403。
- 吊销他人令牌被拒绝。
- 超过 10 枚 active 拒绝创建；scopes 含 `orders:submit` 拒绝（第一期）。
- 既有 `npm test` + `npm run check` 全绿。

## 前端改动（frontend-admin）

`src/components/MySettingsDialog.tsx` 新增「API 令牌」区块，放在「通行密钥」区块之后，UI 模式照抄通行密钥：

- 列表：名称、`tokenPrefix…`、scopes 中文标签（只读订单 / 存草稿）、状态（正常/已吊销/已过期）、到期时间、最近使用时间；吊销按钮（确认后调 DELETE）。
- 生成表单：名称输入、scopes 复选（默认全选 read+draft）、有效期下拉（30/90/180/365 天）。
- 生成成功弹一次性明文卡片：`oms_pat_...` 全文 + 复制按钮 + 「只显示这一次，请立即保存」提示；关闭后不再可见。
- 状态为已过期/已吊销的行灰显，仅保留在历史列表。

验证：`npx tsc --noEmit` 0 错误 + `npm run build` 通过。

## 部署与合并路径

1. 本分支开发 + 验证通过后，**合回 `feat/oms-api-phase1`**（rn 部署锁由该分支持有，同分支自动续期，避免抢占 oms-agy session 正在用的测试服）。
2. `bash scripts/deploy.sh rn <target>`（在 feat/oms-api-phase1 上）给佬验收。
3. 验收通过走 PR 合 main，再部署生产。

## 非目标

- admin 代管/代吊销他人令牌的管理页（第二期再做，或验收时佬提再加）。
- `orders:submit` scope 的网页签发（维持第一期禁用）。
- 令牌管理接口不对 API 令牌认证开放（有意设计）。
