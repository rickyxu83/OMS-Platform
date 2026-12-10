# OMS 假勤 API 二期设计（只做设计，不写代码）

> **结论先行**：推荐**扩进现有 `attendance:create`**（不拆新 scope），拟放行 **3 个端点**（我的申请列表、我的申请详情、撤回），撤回按**组联动整批**口径与网页端一致。无代码改动、无部署、无数据操作。

---

## 一、现状路由表（已放行 5 条）

| 方法 | 路径 | scope | 用途 |
|---|---|---|---|
| POST | `/api/v1/attendance/requests` | attendance:create | 建请假草稿 |
| POST | `/api/v1/attendance/requests/:id/submit` | attendance:create | 提交进审批 |
| GET | `/api/v1/attendance/delegates` | attendance:create | 代理人名单 |
| GET | `/api/v1/attendance/overtime/service-orders` | attendance:create | 可申请加班的工单 |
| POST | `/api/v1/attendance/overtime/service-orders/:id/apply` | attendance:create | 申请加班（一步进审批） |

## 二、缺口（2026-12-10 实测撞到）

1. **撤回没放行**：已提交的申请在提交后无法通过 API 撤回（「用户口头叫停时申请已提交」场景，Muse 无路可撤）。
2. **查不到自己的申请**：`GET /api/v1/attendance/requests` 对令牌是关的（测试文件明确断言 false），提交后确认状态只能钻数据库。

## 三、拟放行路由表（3 条）

| 方法 | 路径 | scope | 归属规则 | 用途 |
|---|---|---|---|---|
| GET | `/api/v1/attendance/requests?scope=mine` | attendance:create | 服务端 `listScopeSql('mine')` 按 `r.employee_id = :employeeId` 过滤，**只出本人申请** | 我的申请列表（含状态、类型、起止、时长、批次） |
| GET | `/api/v1/attendance/requests/:id` | attendance:create | 服务端校验 `submitted_by = req.user.id`，非本人 403 | 我的申请详情（确认状态/驳回原因/批次成员） |
| POST | `/api/v1/attendance/requests/:id/withdraw` | attendance:create | 服务端校验 `submitted_by = req.user.id`，非本人 403；组联动整批撤回 | 撤回申请 |

> **说明**：`GET /requests/:id` 在 routes.js 当前不存在（只有 PUT/POST），需新增一个薄 handler 复用 `requestPayload` + 归属校验；`GET /requests` 已存在（`listRequests`），白名单放行 `scope=mine` 即可（服务端现有 `listScopeSql` 已按 employee_id 过滤本人）。

## 四、scope 模型决策与理由

**推荐：扩进现有 `attendance:create`，不拆新 scope。** 理由：

- **令牌表单勾选项别 sprawl**（jian 厌烦）：现在表单只有 3 个勾选项（只读/保存草稿/创建假勤申请），拆「只读」「撤回」两个 scope 会膨胀到 5 个，且用户要勾两次才能用完整流程。
- **撤回与创建是同一业务闭环**：「建草稿 → 提交 → 叫停撤回」是同一用户在同一对象上的操作链，拆 scope 反而割裂。
- **撤回虽写操作但语义是「撤销自己的」**：不是给他人写权限，归属校验（`submitted_by = req.user.id`）已把范围锁在本人，风险与创建同级。
- **查询是读操作但同样是本人数据**：`scope=mine` 只出本人申请，不泄露他人数据。

**不拆的代价**：`attendance:create` 名义上是「创建」但实际含「查询本人 + 撤回本人」，命名略不准；可接受（与 `orders:draft` 含草稿查询+保存同类）。

**若未来要拆**：建议按「读/写」拆（`attendance:read` + `attendance:write`），但现阶段单 scope 足够。

## 五、撤回状态机结论（以服务端现有 `withdrawRequest` 为准，不新造规则）

| 状态 | 能否撤回 | 撤回后去向 | 说明 |
|---|---|---|---|
| `draft` | ✅ 能 | **终态 `withdrawn`** | 草稿无待审步骤，撤回即终态，不通知任何人 |
| `pending_delegate` | ✅ 能 | **回 `draft`** | 审批中撤回回到草稿（spec 020），可修改后原条重新提交 |
| `pending_approval` / `pending_supervisor` / `pending_hr` / `pending_vp` / `pending_admin` | ✅ 能 | **回 `draft`** | 同上；当前环节 pending/waiting 审批步骤标 `skipped`，通知当前环节处理人 |
| `approved` | ❌ 不能 | — | 已通过的申请**不能撤回**（`withdrawable` 不含 approved） |
| `rejected` / `withdrawn` / `voided` | ❌ 不能 | — | 终态不可撤回 |

**批次语义**：加班各段共享 `batch_id`——撤回按**组联动整批**：`batchRequestsForUpdate` 查同批所有段，可撤回的段（状态在 withdrawable 内）一并撤回（回 draft 或终态 withdrawn），不可撤回的段（已 approved/终态）跳过。网页端现有口径即如此，API 沿用同一规则。

## 六、CLI 与技能包影响

### oms-attendance.mjs 拟新增命令

```bash
# 我的申请列表（scope=mine，可选 status/requestType 过滤）
node oms-attendance.mjs my-requests [--status=pending_delegate] [--type=leave|overtime|comp_time]

# 我的申请详情（确认状态/驳回原因/批次成员）
node oms-attendance.mjs request <id>

# 撤回申请（组联动整批，可附 reason）
node oms-attendance.mjs withdraw <id> [--reason="用户叫停"]
```

输出形态：JSON 原样透传（与现有 create-leave/submit 一致）；my-requests 输出 items 数组（含 id/status/requestType/leaveType/startAt/endAt/hours/batchId）；request 输出单条详情（含 approvals 步骤）；withdraw 输出 `{ok:true}`。

### SKILL.md 拟增补流程（第九章后或第八/九章合并增补）

- **自查状态**：提交后 Muse 可调 `my-requests` 或 `request <id>` 确认状态（待代理人/审批中/已通过/被驳回/撤回），不用钻数据库。
- **叫停撤回**：用户口头叫停时已提交的申请，Muse 调 `withdraw <id>` 撤回（组联动整批；已 approved 不能撤，报错「当前状态不能撤回」）。
- 报错对照增补：`当前状态不能撤回`（已 approved/终态）、`只有申请人可以撤回`（非本人令牌）。

## 七、验证方案（测试服，本轮不执行）

| 用例 | 预期 |
|---|---|
| 正常撤回一条 pending_delegate 的请假 | 200 `{ok:true}`，状态回 draft，审批步骤标 skipped |
| 撤回一批加班（batch_id 三段） | 200，三段同批中可撤回的段一并撤回 |
| 撤他人申请（令牌绑定用户 A，申请属于 B） | 403「只有申请人可以撤回」 |
| 撤回已 approved 的申请 | 400「当前状态不能撤回」 |
| 撤回终态（withdrawn/rejected/voided）申请 | 400「当前状态不能撤回」 |
| 查本人申请列表（scope=mine） | 200，items 只含本人申请 |
| 查本人申请详情（非本人 id） | 403 |
| orders:read 令牌调 my-requests/withdraw | 403「缺少所需权限范围：attendance:create」 |
| 回归：请假建草稿/提交/加班申请仍正常 | 不回归破坏 |

## 八、预计改动文件清单与工作量估计

| 文件 | 改什么 | 工作量 |
|---|---|---|
| `backend/src/modules/api-tokens/lib/scopes.js` | `API_SCOPE_RULES` 加 3 条规则（GET /requests、GET /requests/:id、POST /requests/:id/withdraw），anyOf: [attendance:create] | 小（~10 行） |
| `backend/src/modules/attendance/routes.js` | 加 `GET /requests/:id` 薄路由（`controller.getRequest`） | 小（~3 行） |
| `backend/src/modules/attendance/controller.js` | 加 `getRequest` handler（`requestPayload` + `submitted_by = req.user.id` 归属校验）；`listRequests`/`withdrawRequest` 无需改 | 小（~15 行） |
| `backend/src/modules/api-tokens/tests/api-tokens.test.js` | 白名单用例加 3 条断言 | 小（~10 行） |
| `docs-api/oms-service-order-skill/SKILL.md` | 第八章/第九章增补自查状态与叫停撤回流程、报错对照 | 中（~40 行） |
| `docs-api/oms-service-order-skill/scripts/oms-attendance.mjs` | 加 `my-requests`/`request`/`withdraw` 三个命令 | 中（~50 行） |

**总工作量**：约半天（含测试服验证与文档更新）。无 migration、无 schema 变更。

## 明确排除

- 审批端点（通过/驳回他人申请）：jian 已明确先不做。
- 工单创建/模拟数据：测试脚手架，不做成 API。
- 正式服发布：本设计只到测试服验证方案为止。

---

*文档版本：v1（2026-12-10）｜只做设计，未改代码、未部署、未动数据*
