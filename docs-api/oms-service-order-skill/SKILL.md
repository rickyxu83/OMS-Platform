---
name: oms-service-order
version: 1.2.8
description: 通过自然口述或上下文排错记录，帮工程师在 OMS（运维智管）自动整理并保存工单草稿（支持全模式现场/远程/内勤、全模块巡检/技术处理/安装/备件更换/方案资料、语音同音字客户识别、四段时间推算、反推简短工单标题、自动带出常用联系人与可复用客户签名，并返回网页一键审单直达链接）。适用于 Muse 及任意支持 Skill / HTTP 调用的 AI Agent。
---

# OMS 智能填单 Skill（全模式 × 全模块完整版）

本 Skill 涵盖 **OMS 工单草稿、假勤（请假/加班/撤回/删除）、设备入库与编辑**。

---

## 零、交互原则（最高优先级，全流程必须遵守）

> **核心铁律（jian 定）**：AI 尽可能把活全部做完，不多询问、不废话，只把**一个结果**或**一个可点击的链接/选项**交到用户手上，**连打字都不要让用户多打**。

1. **安装 / 升级 / 首次无令牌时自动直接跑 `setup`（严禁先问用户）**：
   - 任何时候检测到 `~/.oms-skill.env` 不存在，或缺少 `OMS_API_TOKEN`：**不要询问「是否要运行 setup / 是否现在授权」**，立刻直接执行 `node scripts/oms-draft.mjs setup`（默认已连正式服 `https://oms.starkgrp.com`，无需任何环境变量）。
   - 命令打印出 `authorizeUrl` 后，**立即把可点击链接发给用户**，一句话说明「点一下链接批准即可，我会在后台等批准并自动写好配置」，同时保持 `setup` 轮询；批准落盘 `~/.oms-skill.env` 后，自动读取并继续完成用户原本交代的任务。
2. **能自动做的全部自动做完，不卡流程**：
   - 工单草稿：口述内容能推算的（四段时间、简短标题、服务方式与模块、客户拼音匹配）直接调 `compose` 落草稿，回复里附上 `draftUrl` 一键核对提交链接并标出自动推算项；**不要先发一长串反问**。
   - 升级与自检：每次执行命令自动读 `~/.oms-skill.env`；仅在必须用户确认时给出一键选项，不让用户手工复制粘贴命令。
3. **只在必须用户拍板时给清晰选项（一点即走）**：
   - 不可逆或直接进审批的动作（请假 `submit`、加班 `apply-overtime`、设备 `add-device`/`update-device`、客户重名歧义、代理人冲突）：先把**草稿或完整预览**做好摆给用户看，只给明确选项（如「1. 确认提交 / 2. 取消」或候选列表），让用户点一下或回一个编号即可，绝不反复追问。

---

## 一、运行环境（零硬编码）

| 环境变量 | 必填 | 说明 |
|---|---|---|
| `OMS_BASE_URL` | 否 | OMS 服务地址，默认正式服 `https://oms.starkgrp.com`（不带末尾 `/`；测试服可按需覆盖） |
| `OMS_API_TOKEN` | 业务命令必填 | API 令牌（`oms_pat_...`；首次运行 `setup` 设备码授权无需填写） |
| `OMS_ADMIN_BASE_PATH` | 否 | 管理端前端路径前缀（生产留空，测试服自动探测 `/admin`） |

**Agent 自动授权流程（安装/升级后发现无 `~/.oms-skill.env` 或无令牌时直接执行，不要先问用户）**：

```bash
# 1. 先检查 ~/.oms-skill.env；若无文件或无 OMS_API_TOKEN，Agent 直接执行下面这行（无需任何环境变量）：
node scripts/oms-draft.mjs setup
# 2. 拿到 stdout 中的 authorizeUrl（形如 https://oms.starkgrp.com/?deviceCode=XXXX），直接发给用户点击批准
# 3. 保持命令运行等待轮询；用户点批准后自动写入 ~/.oms-skill.env（权限 600）
# 4. Agent 自动 source ~/.oms-skill.env 并继续执行原任务
```

**备选：手动填令牌**（仅当设备码授权不可用时使用；在「我的设置 → API 令牌」签发后写入 `~/.oms-skill.env`，**绝不要让用户把令牌明文发进聊天**）。

同目录附带零依赖辅助脚本 `scripts/oms-draft.mjs`（Node 18+ 原生 `fetch`），也可以直接用 `curl` 或 HTTP 工具调用相同端点。

---

## 八、假勤（请假）模块（与工单并列，令牌 `attendance:create`）

> 前置：令牌需带 **`attendance:create`** scope（在「我的设置 → API 令牌」勾选「创建假勤申请」签发）。环境变量沿用 `OMS_BASE_URL` / `OMS_API_TOKEN` / `OMS_ADMIN_BASE_PATH`。
> **jian 定的流程口径：先建草稿 → 把假别/起止/时长摆给他看 → 他点头才 submit。禁止建草稿后自动 submit。**

### 8.1 两步流程与端点契约

**第一步：建草稿** `POST /api/v1/attendance/requests`（创建即草稿 `status=draft`，**不进审批**）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `requestType` | 是 | 固定 `leave`（本期只覆盖请假） |
| `leaveType` | 是 | 假别 code：`annual`（特休）/ `sick`（病假）/ `personal`（事假）/ `marriage`（婚假）/ `bereavement`（丧假） |
| `startAt` / `endAt` | 是 | 起止时间，格式 `YYYY-MM-DD HH:mm`（按半天槽位 09:00–14:00 / 14:00–18:00 / 09:00–18:00） |
| `hours` | 是 | 时长（小时），**请假必须为半天整数倍（4 的倍数）** |
| `reason` | 否 | 事由（个人/其他假别建议填） |
| `delegateEmployeeId` | 是 | 代理人 id（请假必填，司机豁免）；**不能是本人**，须启用考勤，角色范围限同岗位（工程师选工程师/工程主管，销售选销售/销售主管） |

返回：`{"id": 123, "status": "draft", "hours": 8, "workingDays": 1}`。

**第二步：提交进审批** `POST /api/v1/attendance/requests/:id/submit`（草稿→审批链）：
返回：`{"ok": true, "status": "pending_delegate"}`（代理人确认后进逐级审批）。

**查草稿状态**：无独立查询端点对令牌放行（2026-12-07 实测 `GET /api/v1/attendance/requests` 不在 `attendance:create` 射程内，403）；草稿 id 与状态以创建返回为准，提交后状态以 submit 返回为准。

### 8.2 校验与报错对照（服务端报错原文 → 含义）

| 报错原文 | 含义 |
|---|---|
| `申请小时数必须大于 0` | hours 缺失或为 0 |
| `请假时长必须以半天为单位` | hours 不是 4 的倍数（半天 = 4 小时） |
| `请选择代理人` | delegateEmployeeId 缺失 |
| `代理人不能是本人` | delegateEmployeeId = 令牌绑定用户 id |
| `代理人不存在或未启用考勤` | 代理人 id 无效或考勤关闭 |
| `代理人只能选工程师或工程主管` / `代理人只能选销售或销售主管` | 代理人角色不在申请人同岗位范围 |
| `您在所选时段已被指定为代理人，代理期间不能申请休假` | 申请人在所选时段已被他人指定为代理人 |
| `所选代理人在申请时段已有请假，请选择其他代理人` | 代理人时段冲突 |
| `特休余额不足（当前可用 X 天）` | 特休余额不足（申请提交即拦截） |
| `当前员工档案已设为无特休权益，不可申请特休` | 员工「特休权益 = 无」生效中 |
| `当前账号没有启用的员工档案` | 考勤关闭（`attendance_enabled=0`）员工 |
| `当前角色无需提交考勤申请` | 角色不在申请人白名单 |
| `仅工程师与司机可以申请调休` / `仅工程师与司机可以申请加班` | 类型门禁（请假不受此限） |
| `API 令牌缺少所需权限范围：attendance:create` | 令牌无假勤 scope |
| `API 令牌无权访问该接口` | 端点不在令牌白名单 |

### 8.3 关键规则（与 Web 一致，服务端强制）

- **申请人恒为令牌绑定用户**（`req.user.id`），payload 传 `employeeId` 替他人申请会被忽略/拒绝。
- **创建即草稿、不进审批**；submit 才进审批链（两步分开，正好对应「先建好给他看、他点头才提交」）。
- 审批链服务端按申请人角色自动生成，前端/Agent 不传。
- 考勤关闭员工（`attendance_enabled=0`）创建被 403。

### 8.4 CLI（scripts/oms-attendance.mjs）

```bash
# 建请假草稿
OMS_BASE_URL=https://oms.example.com OMS_API_TOKEN=oms_pat_... \
  node scripts/oms-attendance.mjs create-leave <<<'{"requestType":"leave","leaveType":"personal","startAt":"2026-12-10 09:00","endAt":"2026-12-10 18:00","hours":8,"reason":"家里有事","delegateEmployeeId":8}'
# → {"id":123,"status":"draft",...}

# 提交进审批
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs submit 123
# → {"ok":true,"status":"pending_delegate"}

# 查可选代理人（2026-12-07 实测：attendance:create 令牌 403，未放行）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs delegates
# → 403；代理人 id 需由配置/人工提供（CLI 无独立查代理人能力，payload 直接传 delegateEmployeeId）
```

**代理人 id 获取**：`GET /api/v1/attendance/delegates` 未对 `attendance:create` 令牌放行（2026-12-07 实测 403），代理人 id 需由配置或人工提供。

**默认代理人（jian 2026-12-07 定）**：默认代理人 = **吴佳**。建草稿时 `delegateEmployeeId` 默认取吴佳的 employee id（运行时按姓名从代理人列表解析；`GET /attendance/delegates` 2026-12-09 起对令牌放行，可运行时解析）。若吴佳不在可选列表、或提交被代理人校验拦下（「代理人不存在或未启用考勤」「代理人只能选…」等），**Muse 必须把候选代理人列成选项问 jian，不得自行换人**。

CLI 默认代理人配置：环境变量 `OMS_DEFAULT_DELEGATE_NAME`（默认 `吴佳`）；运行时按姓名从代理人列表解析 id（无需预配置 `OMS_DEFAULT_DELEGATE_ID`）。解析不到时报错并列候选，不许静默换人。

---

## 九、加班申请（令牌 `attendance:create`，一步进审批无草稿态）

> 加班与请假不同路：走独立的工单关联端点，**一步进审批**（直接插 `status=pending_delegate`，无草稿态）。jian 定的流程口径：**先预览段与时长 → jian 点头 → 才调用申请**。

### 9.1 端点契约

**查可申请加班的工单** `GET /api/v1/attendance/overtime/service-orders`（2026-12-09 起对令牌放行）：返回本人近 5 个工作日内**已提交**、且尚无有效加班申请的工单（含客户名、报告时段、可申请段、已被占用的段、工程师数）。**仅本人数据**，不含其他假勤读接口。

**提交加班申请** `POST /api/v1/attendance/overtime/service-orders/:id/apply`（2026-12-09 起对令牌放行）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `segmentKey` | 否 | 显式传单个段时只处理该段（`travel_out`/`travel_back`/`work`/`travel`；`travel` 展开为去程+回程两段向后兼容）；默认三段都报 |
| `overtimeResult` | 是（work 段） | 加班处理结果：`comp_time`（转调休）/ `pay`（折现）；**路上段（travel_out/travel_back）后端强制 `comp_time`**，此值只对 work 段生效；未指定默认 `comp_time` |
| `departureAt` / `returnAt` | 否 | 路上时间自报（仅多工程师工单开放，各地往返差异；单人工单锁死按工单时间核算，忽略覆盖） |

返回：`{"id": 130, "status": "pending_delegate", "created": [{"id": 130, "status": "pending_delegate", ...}]}`（`created` 为实际生成的段列表）。

### 9.2 校验与报错对照（服务端报错原文 → 含义）

| 报错原文 | 含义 |
|---|---|
| `没有可申请的工单` | 工单不属于本人可申请范围（非本人工单/已取消/草稿/无报告时段） |
| `仅可申请近 5 个工作日内的加班` | 超出 5 个工作日窗口 |
| `该工单没有可申请的加班时段（可能已申请或无有效加班时长）` | 重复申请拦截（同一工单同一时段已有未作废申请）或该时段无有效加班时长 |
| `审批流程不能为空` | 审批角色未配置或不可用 |
| `当前账号没有启用的员工档案` | 考勤关闭员工 |
| `仅工程师与司机可以申请加班` | 类型门禁（请假不受此限） |
| `API 令牌缺少所需权限范围：attendance:create` | 令牌无假勤 scope |

### 9.3 流程口径（jian 定）

1. **预览**：`overtime-check` 列出可申请工单与段预览（含报告时段推导的段时长）；预览数据从工单 `service_reports` 的 departure/actual/return 时刻推导，**不提交**。
2. **jian 点头**：把段与时长摆给他看，确认后才调用 `apply-overtime`。
3. **一步进审批**：`apply-overtime` 直接进审批链（`pending_delegate`），无草稿态；同批三段（去程/回程/工作）盖同一 `batch_id` 归组审批。

### 9.4 CLI

```bash
# 查可申请加班的工单（含段预览）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs overtime-check

# 提交加班申请（一步进审批，无草稿态）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs apply-overtime 74
# 显式单段：node scripts/oms-attendance.mjs apply-overtime 74 --segment=work
# 显式加班处理结果：--result=pay（默认 comp_time，路上段固定 comp_time）
# 多工程师工单自报往返：--departure="2026-12-11 08:00" --return="2026-12-11 20:00"
```

---

## 十、二期：查我的申请 / 撤回 / 删除（令牌 `attendance:create`，2026-12-10 佬拍板）

> **删除规则**：仅**草稿（draft）或已撤回（withdrawn）状态**的申请可删；审批中/已批准/其他终态（rejected/voided/withdrawn 之外的终态）删除必须拒绝并给明确报错。**硬删**（attendance_requests + attendance_request_approvals 两表，无外键需显式删 approvals），不可恢复。
> **归属校验**：只有申请人本人（令牌绑定用户）可查/撤/删，越权访问他人申请一律 403「只有申请人可以撤回/删除」。
> **批次语义**：加班各段共享 batch_id，撤回/删除按**组联动整批**（可撤回/可删的段一并处理，不可撤回/不可删的段跳过或拒绝），与网页端行为一致。

### 10.1 端点契约

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/api/v1/attendance/requests?scope=mine` | 我的申请列表（含状态/类型/起止/时长/批次），服务端按 `employee_id = 本人` 过滤 |
| GET | `/api/v1/attendance/requests/:id` | 我的申请详情（确认状态/驳回原因/批次成员），非本人 403 |
| POST | `/api/v1/attendance/requests/:id/withdraw` | 撤回（草稿→终态 withdrawn；审批中→回 draft 可重提；已批准/终态不可撤） |
| DELETE | `/api/v1/attendance/requests/:id` | 删除（仅草稿/已撤回状态可删；审批中/已批准/其他终态拒绝） |

### 10.2 撤回状态机（与网页端一致，不新造规则）

| 状态 | 能否撤回 | 撤回后去向 |
|---|---|---|
| `draft` | 能 | **终态 withdrawn**（草稿无待审步骤，不通知任何人） |
| `pending_delegate` / `pending_approval` / `pending_supervisor` / `pending_hr` / `pending_vp` / `pending_admin` | 能 | **回 draft**（spec 020，可修改后原条重新提交；当前环节 pending/waiting 审批步骤标 skipped） |
| `approved` | **不能** | —（报错「当前状态不能撤回」） |
| `rejected` / `withdrawn` / `voided` | **不能** | —（终态不可撤回） |

### 10.3 报错对照（新增）

| 报错原文 | 含义 |
|---|---|
| `当前状态不能撤回` | 已 approved 或终态（rejected/withdrawn/voided） |
| `只有申请人可以撤回` / `只有申请人可以删除` | 非本人令牌越权访问 |
| `当前状态不能删除（<状态>）；只有草稿或已撤回状态的申请可以删除` | 审批中/已批准/其他终态删除被拒 |
| `申请不存在` | id 无效或已被删除 |

### 10.4 CLI（新增命令）

```bash
# 我的申请列表（scope=mine，可选 --status/--type 过滤）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs my-requests

# 我的申请详情
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs request 130

# 撤回申请（组联动整批，可附 --reason）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs withdraw 130 --reason="用户叫停"

# 删除申请（仅草稿/已撤回状态可删，硬删不可恢复）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-attendance.mjs delete-request 130
```

---

## 二、两种触发模式

### 模式 A：口述填单
用户直接口述一次服务经历（例如：*「今天去晶圆巡检了，没有发现问题，早上 9 点出发用了一个小时，巡检花了两个小时」* 或 *「去精元换了块硬盘，PN 270-301」*）→ 按第 3、4 节规则直接提取字段、推算时间、反推简短标题，只对缺失/歧义项简短反问后落草稿。

### 模式 B：上下文排错转工单（先预览确认，再落草稿）
用户在当前对话里刚借助 Agent 完成故障排查、方案分析或问题处理，随后直接说 *「把刚才的工作内容填到 OMS 里」*：
1. **自动回溯本对话上下文**，提炼结构化预览：
   - **工单标题（`issueDescription`）**：简短精准摘要（8～20 字）；
   - **技术处理记录（`workContent`）**：按「问题现象 → 排查过程 → 处理/结论」整理成专业可读记录；**自动剔除闲聊、调试废话及密码/Token/私密凭据**；
   - **服务方式与模块**：结合上下文初步判断 `serviceMode`（远程排障多为 `remote`，写方案多为 `office`）、`serviceModules` 与 `result`。
2. **落草稿前给出精简预览 + 一步选项**（若上下文已足够直接落草稿，优先直接落草稿并返回 `draftUrl`；仅在确实缺客户/模式等关键项时，把候选做成编号选项一次让用户点选，不连环追问）。
3. 用户点选确认后，立刻调用 `POST /api/v1/service-orders/draft/compose` 写入草稿并返回 `draftUrl`。

---

## 三、全模式 × 全模块变化字段速查矩阵

不同 `serviceMode` 与 `serviceModules` 在前端显示的卡片、必填字段和变化数据完全不同，**必须严格按此表组装**：

| 服务方式 `serviceMode` | 服务事项 `serviceModules` | 月报类别 `timesheetCategory` | 客户 / 联系人 / 签名 | 时间字段 | 资产 / 设备 / 备件变化字段 | 服务结果 `result` | 网页端可选附件（API 不传，仅提醒） |
|---|---|---|---|---|---|---|---|
| `onsite`（现场） | `["inspect"]`（巡检） | 不填 | 客户、地址、联系人、电话、客户签名**必填**（自动复用历史签名） | 建议填全四段：`departureAt`、`actualStartAt`（必填）、`actualEndAt`（必填）、`returnAt` | **无目标设备卡片**；不要塞 `targetDeviceIds`，具体设备型号可按用户所述写进 `workContent` | 必填 | 巡检文档、现场照片 |
| `onsite`（现场） | `["repair"]`（技术处理） | 不填 | 同上 | 同上 | 显示**目标设备卡片**：用 `targetDeviceIds`（已有设备）或 `targetDevices[]`（支持手动新设备，须填 `model` + `serialNo`） | 必填 | 配置/日志文件、现场照片 |
| `onsite`（现场） | `["install"]`（安装） | 不填 | 同上 | 同上 | 显示**安装设备卡片** `installDevices[]`（可选；若填行：已有设备须 `deviceId`，新设备须 `model`，可选 `pn`/`serialNo`）+ 可选**硬件部件安装** `parts[]`（`actionType: "installation"`，可用 `installDeviceDraftId` 关联上面的安装设备） | 必填 | 现场照片、配置/支持文件 |
| `onsite`（现场） | `["replacement"]`（备件更换） | 不填 | 同上 | 同上 | **不显示独立目标设备卡片**；必须填 **`parts[]`**（`actionType: "replacement"`，含 `partName`、`partNo`、`quantity`、`unit` 及每行关联设备 `deviceId` 或现场新设备 `newDeviceModel`+`newDeviceSerialNo`） | 必填 | 现场照片、配置/日志文件 |
| `remote`（远程） | `["repair"]`（远程技术支持） | 默认自动 `排障`（可选：`排障`/`调配`/`协调`/`会议`/`培训`/`其他`） | 客户、联系人、电话必填；**无客户地址、无客户签名** | 只需 `actualStartAt`（开始）、`actualEndAt`（结束）；无出发/返回 | 显示**目标设备卡片**：`targetDeviceIds` 或 `targetDevices[]` | 必填 | 截图/日志文件 |
| `remote`（远程） | `["replacement"]`（备件更换远程协助） | 默认自动 `协调` | 同上（无地址、无签名） | 同上（仅开始/结束） | **不显示目标设备卡片**；必须填 **`parts[]`**（`actionType: "replacement"` + 关联设备） | 必填 | 截图/日志文件 |
| `office`（内勤） | `["office_materials"]`（方案与资料）或 `[]`（内部支持） | 勾 `office_materials` 自动 `方案与资料`，否则 `内部支持`（必填） | **客户可选**（给某客户做方案可传 `customerId`/`customerKeyword`，纯内部不传）；**无地址、无联系人、无签名** | 只需 `actualStartAt`（开始）、`actualEndAt`（结束） | 勾 `office_materials` 时可选关联 `targetDeviceIds` / `targetDevices[]` | **不填**（内勤无服务结果） | 方案与资料附件 |

> **多模块组合说明**：现场单支持多选（例如 `["inspect", "replacement"]` 巡检顺便换件、`["repair", "replacement"]` 排查并换件、`["install", "repair"]` 安装并调试）。**只要包含 `replacement`，前端就会隐藏独立目标设备卡片，统一由 `parts[]` 行的关联设备承担**。

---

## 四、Agent 解析口述的 6 条工作规则

1. **判断方式与模块**：听到“出发/去现场”→ `onsite`；听到“远程连上去/电话微信协助”→ `remote`；听到“在公司做方案/文档/内部整理”→ `office`。模块值严格用白名单（`inspect` 不是 `inspection`）。
2. **四段时间自动推算**（格式 `YYYY-MM-DDTHH:mm` 或 `YYYY-MM-DD HH:mm`）：
   - 例如“今天早上 9 点出发用了一个小时，巡检花了两个小时”→ `departureAt=09:00`、`actualStartAt=10:00`、`actualEndAt=12:00`、`returnAt=13:00`（未说明返程耗时时按去程对称推算，回复里明示请用户核对）。
   - 必须满足 `departureAt <= actualStartAt <= actualEndAt <= returnAt`，否则服务端会 `400` 拦截。
3. **整理工作内容 + 反推简短标题**：
   - `workContent`：条理清晰、专业自然，**绝不编造未提及的故障、型号或序列号**；
   - `issueDescription`：从工作内容反推 8～20 字简短标题（内勤场景下对应「内勤工作事项」，远程场景下对应「月报工作内容」）。
4. **客户模糊/语音同音字处理（绝不瞎猜）**：
   - 直接传 `customerKeyword`（即使语音把「精元」听成「晶圆」也能拼音兜底命中，并按当前工程师历史服务频次排序）；
   - 当接口返回 `status: "needs_confirmation"`（`customer_pinyin_confirm` / `customer_ambiguous`），列出 `candidates` 让用户确认具体 `customerId` 后再落草稿。
5. **联系人、签名、多工程师**：
   - 联系人与可复用历史签名交给后端自动带出；若 `warnings` 提示无历史签名，提醒用户现场签字或切 `customerSignatureMode: "electronic"`（电子签）；
   - 多人协同现场可传 `engineerIds: [4, 8]`（默认自动填当前本人）。
6. **多轮追问增量补齐**：
   - 查看接口返回的 `missingFields` 与 `warnings`，只问真正缺的项；用户答复后带同一 `draftKey` 再次调 `compose` 增量更新。

---

## 五、`POST /api/v1/service-orders/draft/compose` 完整字段契约

### 1. 顶层请求字段

| 字段 | 类型 | 说明 |
|---|---|---|
| `draftKey` | string | 可选；追问补全时传上次返回的 `draftKey`，服务端自动增量合并 |
| `serviceMode` | enum | `onsite` / `remote` / `office`（默认 `onsite`） |
| `customerId` | number | 客户 ID（已知或用户确认候选后传；`office` 模式可选） |
| `customerKeyword` | string | 客户简称或语音词（支持简繁+拼音兜底；未传 `customerId` 时使用） |
| `customerAddress` | string | 可选；不传自动带客户档案地址 |
| `contactName` / `contactPhone` | string | 可选；不传自动带当前工程师最常用联系人 |
| `serviceModules` | string[] | 现场：`repair`/`install`/`inspect`/`replacement`；远程：`repair`/`replacement`；内勤：`office_materials` |
| `serviceType` | string | 可选；不传自动从 `serviceModules` 推导（允许：`repair`/`install`/`maintain`/`inspect`/`training`/`other`） |
| `timesheetCategory` | string | 可选；远程自动 `排障`（含 `replacement` 为 `协调`），内勤自动 `方案与资料` / `内部支持` |
| `priority` | enum | 可选：`low` / `normal`（默认）/ `high` / `urgent` |
| `issueDescription` | string | **简短工单标题 / 需求说明**（8～20 字） |
| `workContent` | string | **详细技术处理记录 / 工作内容** |
| `departureAt` / `actualStartAt` / `actualEndAt` / `returnAt` | string | 时间点 `YYYY-MM-DD HH:mm` 或 `YYYY-MM-DDTHH:mm` |
| `result` | enum | 现场/远程必填：`resolved`（已完成）/ `unresolved`（未完成）/ `follow_up_required`（需后续跟进）；内勤不填 |
| `resultDescription` | string | 可选，结果补充说明 |
| `customerConfirmName` | string | 可选，客户确认人姓名（默认同 `contactName`） |
| `customerSignatureMode` | enum | `onsite`（默认）/ `electronic`（电子签确认函） |
| `reuseCustomerSignature` | boolean | 默认 `true`；现场单自动查找并复用本人最近历史客户签名 |
| `engineerIds` | number[] | 可选，参与工程师 ID 数组（默认当前本人） |
| `targetDeviceIds` | number[] | 目标设备 ID 快捷数组（已有设备；仅用于 `repair`/远程支持/`office_materials` 且无 `replacement`） |
| `targetDevices` | object[] | 目标设备完整数组（支持**已有设备**与**手动登记新设备**，见下表 2） |
| `installDevices` | object[] | **安装设备数组**（仅用于现场 `install` 模块，见下表 3） |
| `parts` | object[] | **备件更换 / 硬件部件安装明细数组**（用于 `replacement` 或 `install` 装硬件部件，见下表 4） |

### 2. 目标设备 `targetDevices[]` 字段结构（现场 `repair` / 远程 `repair` / 内勤 `office_materials`，且未选 `replacement`）

| 字段 | 类型 | 必填规则 | 说明 |
|---|---|---|---|
| `inputMode` | enum | 可选 | `"existing"`（已有设备，有 `deviceId` 时自动判为 existing）或 `"manual"`（手动登记新设备） |
| `deviceId` | number / string | `existing` 模式必填 | 客户名下已有设备 ID（从 `customerDevices` 选） |
| `model` | string | `manual` 模式**必填** | 设备型号，如 `"H3C S6850-56HF"` |
| `serialNo` | string | `manual` 模式**必填** | 设备序列号（目标设备手动模式须同时有型号+序列号） |
| `pn` | string | 可选 | 设备料号 / PN |
| `remark` | string | 可选 | 备注（如机柜位置、主机名） |

### 3. 安装设备 `installDevices[]` 字段结构（现场 `install` 模块）

| 字段 | 类型 | 必填规则 | 说明 |
|---|---|---|---|
| `id` | string | 可选 | 行稳定 ID（如 `"inst-1"`）；若同单 `parts[]` 有 `actionType: "installation"` 部件装在该设备上，用 `installDeviceDraftId` 引用此 ID |
| `inputMode` | enum | 可选 | `"manual"`（新设备安装，默认）或 `"existing"`（客户已有设备） |
| `deviceId` | number / string | `existing` 模式必填 | 客户档案中已有设备 ID |
| `model` | string | `manual` 模式**必填** | 新装设备型号，如 `"HPE ProLiant DL380 Gen11"` |
| `pn` | string | 可选 | 设备料号 / PN |
| `serialNo` | string | 强烈建议 | 设备序列号 |
| `remark` | string | 可选 | 安装位置/机柜/备注 |

> **jian 定（2026-12-10）：安装设备行只填三个栏位——`model`、`serialNo`、`remark`，不传 `pn`、不额外加字段**（网页端空白行就这三栏；用 `existing`+`deviceId` 展开会多出一个独立「设备型号」栏，不许）。新装设备一律 `manual` 模式。型号与型号库规范名有差异时：型号栏填规范名，**实际型号写进 `remark`**（如「实际型号：Cisco Catalyst 9300-48T-A（铭牌 PID：C9300-48T-A），型号库仅有系列型号 Cisco Catalyst 9300，请确认是否修改。」），等工程师自行确认要不要改，不许静默替代。

### 4. 备件与硬件部件 `parts[]` 字段结构（`replacement` 备件更换 / `install` 硬件部件安装）

只要用户口述提到更换或安装备件（如**硬盘、电源、内存、光模块、风扇等及 PN/料号、数量**），**必须结构化填入 `parts[]`**，不得只写进 `workContent` 纯文本：

| 字段 | 类型 | 必填规则 | 说明与示例 |
|---|---|---|---|
| `draftId` | string | 可选 | 行稳定 ID（如 `"part-1"`），供同单其他备件行通过 `newDeviceRefDraftId` 复用同一台现场新设备 |
| `actionType` | enum | 必填（默认 `replacement`） | `replacement`（备件更换）/ `installation`（硬件部件安装）/ `general`（部件记录） |
| `partName` | string | **必填** | 备件名称/类型，如 `"硬盘"`、`"电源模块"`、`"64G DDR5 内存"` |
| `partNo` | string | 口述提到 PN 必填 | 备件料号 / PN，如 `"270-301"` |
| `quantity` | number / string | 必填（> 0，默认 `"1"`） | 数量，如 `1` 或 `2` |
| `unit` | string | 可选（默认 `"个"`） | 单位，如 `"块"`、`"根"`、`"个"`、`"套"` |
| `remark` | string | 可选 | 槽位、旧件/新件序列号等，如 `"Slot 0 故障盘更换"` |
| `installDeviceDraftId` | string | `installation` 关联新装设备时填 | 对应上方 `installDevices[].id` |
| `deviceInputMode` | enum | 可选（默认 `"existing"`） | `"existing"`（客户档案已有设备）或 `"new"`（现场登记新设备） |
| `deviceId` | number / string | `existing` 模式提交必填 | 客户名下已有设备 ID（从 `customerDevices` 选取） |
| `newDeviceRefDraftId` | string | 同单多行换件共用新设备时填 | 引用本单前一条已填新设备信息的 `parts[].draftId`（同一台新设备换多个件时只填一次型号/序列号） |
| `newDeviceModel` | string | `new` 模式提交必填 | 现场登记新设备型号，如 `"HPE 3PAR 8400"` |
| `newDeviceSerialNo` | string | `new` 模式提交必填 | 现场登记新设备序列号，如 `"2M28120001"` |
| `newDeviceName` / `newDeviceRemark` | string | 可选 | 新设备别名与备注 |

---

## 六、全场景 `compose` 示例（可直接套用）

### 场景 1：现场巡检（`onsite` + `inspect`）
```bash
node scripts/oms-draft.mjs compose <<'JSON'
{
  "customerId": 42,
  "serviceMode": "onsite",
  "serviceModules": ["inspect"],
  "issueDescription": "常熟精元例行现场设备巡检",
  "workContent": "1. 现场对客户机房核心设备进行例行健康检查；\n2. 运行状态、散热、电源及告警日志均正常，未发现异常。",
  "departureAt": "2026-12-01T09:00",
  "actualStartAt": "2026-12-01T10:00",
  "actualEndAt": "2026-12-01T12:00",
  "returnAt": "2026-12-01T13:00",
  "result": "resolved"
}
JSON
```

### 场景 2：现场技术处理（`onsite` + `repair`，关联已有或手动目标设备）
```bash
node scripts/oms-draft.mjs compose <<'JSON'
{
  "customerId": 42,
  "serviceMode": "onsite",
  "serviceModules": ["repair"],
  "issueDescription": "核心交换机端口丢包故障排查与恢复",
  "workContent": "1. 现场检查交换机接口错误计数与光功率；\n2. 重新规划链路并更新端口配置，丢包告警消除，业务恢复正常。",
  "departureAt": "2026-12-01T09:00",
  "actualStartAt": "2026-12-01T10:00",
  "actualEndAt": "2026-12-01T11:30",
  "returnAt": "2026-12-01T12:30",
  "result": "resolved",
  "targetDevices": [
    { "inputMode": "existing", "deviceId": 40 }
  ]
}
JSON
```

### 场景 3：现场新设备安装 + 硬件部件安装（`onsite` + `install`）
```bash
node scripts/oms-draft.mjs compose <<'JSON'
{
  "customerId": 42,
  "serviceMode": "onsite",
  "serviceModules": ["install"],
  "issueDescription": "新购 DL380 服务器上架安装与内存扩容",
  "workContent": "1. 完成 HPE ProLiant DL380 Gen11 上架、接电与网络连线；\n2. 安装 2 根 64G 内存并完成开机自检与阵列初始化。",
  "departureAt": "2026-12-01T09:00",
  "actualStartAt": "2026-12-01T10:00",
  "actualEndAt": "2026-12-01T14:00",
  "returnAt": "2026-12-01T15:00",
  "result": "resolved",
  "installDevices": [
    {
      "id": "inst-1",
      "inputMode": "manual",
      "model": "HPE ProLiant DL380 Gen11",
      "pn": "P52534-AA1",
      "serialNo": "CN74100088",
      "remark": "机房 B03 机柜"
    }
  ],
  "parts": [
    {
      "actionType": "installation",
      "installDeviceDraftId": "inst-1",
      "partName": "64G DDR5 内存",
      "partNo": "P43331-B21",
      "quantity": 2,
      "unit": "根",
      "remark": "插槽 A1/B1"
    }
  ]
}
JSON
```

### 场景 4：现场备件更换（`onsite` + `replacement`，硬盘 PN `270-301`）
```bash
node scripts/oms-draft.mjs compose <<'JSON'
{
  "customerId": 42,
  "serviceMode": "onsite",
  "serviceModules": ["replacement"],
  "issueDescription": "更换故障硬盘（PN 270-301）",
  "workContent": "1. 现场核查存储告警，确认故障硬盘；\n2. 更换备件硬盘（PN: 270-301），确认 RAID 重建正常。",
  "departureAt": "2026-12-01T09:00",
  "actualStartAt": "2026-12-01T10:00",
  "actualEndAt": "2026-12-01T11:30",
  "returnAt": "2026-12-01T12:30",
  "result": "resolved",
  "parts": [
    {
      "draftId": "part-1",
      "actionType": "replacement",
      "partName": "硬盘",
      "partNo": "270-301",
      "quantity": 1,
      "unit": "块",
      "deviceInputMode": "existing",
      "deviceId": 40,
      "remark": "故障盘更换"
    }
  ]
}
JSON
```

### 场景 5：远程技术支持（`remote` + `repair`，无出发/返程与客户签名）
```bash
node scripts/oms-draft.mjs compose <<'JSON'
{
  "customerId": 42,
  "serviceMode": "remote",
  "serviceModules": ["repair"],
  "timesheetCategory": "排障",
  "issueDescription": "远程排查存储节点告警并确认更换方案",
  "workContent": "1. 远程审阅客户采集的 3PAR showsys/shownode/checkhealth 日志；\n2. 定位 Node 1 故障并输出控制器移植与 Node Rescue 操作步骤。",
  "actualStartAt": "2026-12-01T14:00",
  "actualEndAt": "2026-12-01T15:30",
  "result": "resolved"
}
JSON
```

### 场景 6：内勤方案与资料（`office` + `office_materials`，客户可选、无 `result`、无签名）
```bash
node scripts/oms-draft.mjs compose <<'JSON'
{
  "serviceMode": "office",
  "serviceModules": ["office_materials"],
  "customerId": 42,
  "issueDescription": "编写客户存储控制器更换方案文档",
  "workContent": "1. 结合客户设备硬件配置整理控制器移植前置核查表；\n2. 输出完整命令级更换与验收文档。",
  "actualStartAt": "2026-12-01T15:30",
  "actualEndAt": "2026-12-01T17:00"
}
JSON
```

### 其他常用命令
```bash
# 搜索客户（支持语音同音字拼音兜底 + 本人常去优先）
node scripts/oms-draft.mjs search-customers "晶圆"

# 查看全部草稿 / 删除草稿
node scripts/oms-draft.mjs list-drafts
node scripts/oms-draft.mjs delete-draft "<draftKey>"
```

---

## 七、给用户的最终回复格式建议

草稿保存成功后，用精炼清单向用户汇报并附上 `draftUrl` 直达链接：
1. **客户与联系人**：客户全称、自动带出的联系人及电话（内勤未选客户可省略）
2. **方式与模块**：如「现场服务 / 备件更换」「远程服务 / 排障」
3. **工单标题**：反推生成的 `issueDescription`
4. **时间**：标明哪些为自动推算（如返程时间）
5. **设备 / 备件明细**：列出已填入的 `installDevices` / `targetDevices` / `parts`（含 PN、数量、关联设备）
6. **签名、缺项与附件提醒**：
   - 是否已自动复用历史签名（或需现场签/电子签）；
   - 列出 `missingFields`（如有）；
   - 如涉及现场照片、巡检文档、截图日志或方案附件，提醒用户在打开网页草稿后补充上传；
7. **一键核对提交链接**：`draftUrl`

---

## 十、设备新增与编辑（令牌 `devices:create` / `devices:update`，拍照识别 → 核对 → 入库/修改）

> 前置：令牌需带 **`devices:create`** scope（新增）或 **`devices:update`** scope（编辑），在「我的设置 → API 令牌」勾选签发。环境变量沿用 `OMS_BASE_URL` / `OMS_API_TOKEN` / `OMS_ADMIN_BASE_PATH`。
> **jian 定的流程口径：识别 → 列字段给 jian 核对（含设备属于哪个客户）→ 他点头才调 add-device/update-device，绝不凭照片直接入库。**

### 10.1 端点契约

**新增设备** `POST /api/v1/devices`（字段与网页端契约一致）：

| 字段 | 必填 | 说明 |
|---|---|---|
| `customerId` | 是 | 客户归属（客户必须存在） |
| `model` | 是 | 设备型号（必须配合种子库 device_model_catalog：命中则归一化为规范名落库，未命中后台起归一化任务，**不强制命中**） |
| `serialNo` | 是 | 序列号（归一化比对：大小写/分隔符/全角差异） |
| `name` / `pn` / `mrNo` / `remark` / `maintenanceType` / `maintenancePartyId` / `maintenanceStart` / `maintenanceEnd` / `location` | 否 | 其余可选字段 |

**编辑设备** `PUT /api/v1/devices/:id`（2026-12-10 佬拍板，令牌 `devices:update`）：改型号/序列号/名称/备注等网页端可改字段，沿用型号规范化逻辑（命中 catalog 归一化、未命中后台任务）。只能改令牌所属用户权限范围内的设备；**删除设备仍不给令牌**。

> **⚠️ PUT 是全字段校验语义（2026-12-18 实测坑）**：即使只改维保字段，payload 也**必须带全 `customerId` + `model` + `serialNo` 三个必填字段**（值不变也照带），否则报 `设备型号不能为空` / `客户、设备型号和 S/N 序列号不能为空`。标准做法：先 `find-device` 查到设备现有值，再在完整字段上叠加要改的字段提交。

**查重/查询** `GET /api/v1/devices?keyword=<SN>`（按序列号/型号/客户名模糊查）。

**目录查询** `GET /api/v1/device-model-catalog/suggestions?keyword=<品牌 型号>`（对 devices:create 令牌放行，查种子库精确/近似候选）。

### 10.2 校验与报错对照（服务端报错原文 → 含义）

| 报错原文 | 含义 |
|---|---|
| `客户、设备型号和 S/N 序列号不能为空` | customerId/model/serialNo 缺失 |
| `SN <序列号> 已存在，当前属于设备 #<id>（<客户名>），关联工单：<工单号列表>` | L1 全局精确去重命中（序列号重复） |
| `检测到 N 台疑似重复设备，请核对后确认` | L2 同客户疑似重复（SN 宽松相似 + 型号相似），`force=1` 可跳过软拦截 |
| `客户不存在或无权使用` | customerId 无效或无权限 |
| `API 令牌缺少所需权限范围：devices:create` / `devices:update` | 令牌无对应设备 scope（见 10.5 的 403 处理） |
| `设备型号不能为空` | PUT 只传了维保等可选字段、没带全必填三字段 → 必须带全 customerId+model+serialNo（见 10.1 警告与 10.5 示例） |
| `维护类型不合法` | maintenanceType 传了枚举外的值 → 只能用 10.5 枚举表四值 |

### 10.3 型号 catalog 匹配（jian 2026-12-10 定）

- **精确命中**：识别出的品牌/型号文本按归一化别名（小写、连字符/下划线转空格、多空格合一）匹配 `device_model_aliases.normalized_alias`，命中则归一化为 `device_model_catalog.canonical_model` 落库。
- **近似匹配**（jian 定）：没有精确命中时返回**最接近的候选**（同品牌、型号最接近，按归一化包含/变体核/编辑距离匹配）；种子库没有就按最接近的类别/型号填。
- **近似匹配必须在给 jian 的核对清单里显式标明**「型号为近似匹配（库中无此型号，用了 X 代替）」，不许静默替代。

### 10.4 CLI（scripts/oms-device.mjs）

```bash
# 新增设备
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-device.mjs add-device <<<'{"customerId":1,"model":"Fortinet FortiGate 81F","serialNo":"FG81F-TEST-001"}'

# 编辑设备（改型号/序列号/名称/备注等，PUT）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-device.mjs update-device 42 <<<'{"model":"Fortinet FortiGate 81F","serialNo":"FG81F-TEST-001"}'

# 按序列号查重/查询
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-device.mjs find-device --serial FG81F-TEST-001

# 按品牌/型号文本查目录（精确命中直接用，近似返回最接近候选）
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-device.mjs find-model Fortinet FG-81F
```

### 10.5 更新维保（2026-12-18 补充，工程师 AI 实测两坑后的标准口径）

**标准 payload：原厂保固到某日**（先 `find-device` 查现有 customerId/model/serialNo，原值照带再叠加维保字段）：

```bash
# 例：设备 #42 更新为「原厂维保，保固到 2027-12-31」
OMS_BASE_URL=... OMS_API_TOKEN=... node scripts/oms-device.mjs update-device 42 <<<'{"customerId":1,"model":"Fortinet FortiGate 81F","serialNo":"FG81F-TEST-001","maintenanceType":"original_manufacturer","maintenanceEnd":"2027-12-31"}'
```

- **坑①**：只传 `{"maintenanceType":...,"maintenanceEnd":...}` 会报 `设备型号不能为空`——PUT 必须带全 `customerId`+`model`+`serialNo`（见 10.1 警告）。
- **坑②**：`maintenanceType` 只能取下表四值，传错（如 `original` / `manufacturer` / 中文）报 `维护类型不合法`。
- `maintenanceStart` / `maintenanceEnd` 日期格式 `YYYY-MM-DD`；开始日期可省（只改截止日就单带 `maintenanceEnd`）。

**maintenanceType 枚举表**：

| 值 | 含义 | 常用搭配 |
|---|---|---|
| `pending_confirmation` | 待确认（默认，未核实维保状态） | — |
| `none` | 无维保 | — |
| `original_manufacturer` | 原厂维保（原厂保固） | `maintenanceEnd` 保固截止日 |
| `our_maintenance` | 我方维保 | `maintenancePartyId` 维保方 + `maintenanceStart`/`maintenanceEnd` |

**403 缺 `devices:update` 怎么办**：报 `API 令牌缺少所需权限范围：devices:update` 说明令牌是只读档——**重新跑 `node scripts/oms-draft.mjs setup`** 走设备授权，在批准页选 **「编辑」或「完全」档**（这两档才含 `devices:update`；只读档不含），批准落盘新令牌后重试即可，不用手改配置文件。

---

## 十一、细化权限 scope（2026-12-10 佬拍板追加，与 devices:update 同一批）

> 命名与现有风格一致，「我的设置 → API 令牌」可勾选签发。明确不做：新增/编辑客户、提交工单、审批假勤、删除设备/客户、签发/吊销令牌、改账号设置。

### 11.1 四项细化 scope

| scope | 说明 | 放行端点 |
|---|---|---|
| `attendance:read` | 查自己的假勤申请状态（只读，仅本人申请） | `GET /attendance/requests`、`GET /attendance/requests/:id` |
| `attendance:withdraw` | 撤回/删除自己未审批的假勤申请（仅本人、仅未审批状态，已审批/已驳回不可动） | `POST /attendance/requests/:id/withdraw`、`DELETE /attendance/requests/:id` |
| `orders:delete-draft` | 删除自己保存的工单草稿（仅本人草稿） | `DELETE /service-orders/draft/self-report` |
| `orders:read-submitted` | 查自己已提交工单的状态（只读，仅本人） | `GET /service-orders`、`GET /service-orders/:id` |

### 11.2 CLI 影响

- `oms-attendance.mjs`：`my-requests` / `request <id>` 用 `attendance:read`；`withdraw <id>` / `delete-request <id>` 用 `attendance:withdraw`
- `oms-draft.mjs`：`delete-draft <draftKey>` 用 `orders:delete-draft`；`list-drafts` / 查工单状态用 `orders:read-submitted`

---
