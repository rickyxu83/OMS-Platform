# OMS 设备档案「维保日期双轨」设计方案

> **文档状态**：设计稿（仅设计，不涉及代码修改与数据库变更）  
> **适用项目**：OMS（运维智管 / OMS-Platform）  
> **日期**：2026-12-02

---

## 0. 背景与现状诊断

### 0.1 现有实现梳理（基于当前代码库）

| 层面 | 现有实现 | 关键文件 |
|---|---|---|
| **数据表 `devices`** | 单轨维保日期：`maintenance_start DATE NULL`、`maintenance_end DATE NULL`；维保类型：`maintenance_type ENUM('pending_confirmation','none','original_manufacturer','our_maintenance') NOT NULL DEFAULT 'pending_confirmation'`；维保方：`maintenance_party_id`（外键 `maintenance_parties.id`）；订单追溯：`mr_no VARCHAR(128)`；另有历史僵尸列 `warranty_until DATE NULL`（主读写已弃用，仅残留在 `schema.sql`、`seed-demo.js` 与智能报表 `report/datasets.js`） | `backend/schema.sql`、`backend/scripts/ensure-device-maintenance-columns.js`、`backend/src/modules/devices/controller.js` |
| **设备 CRUD 与客户设备接口** | `GET/POST /api/v1/devices`、`GET/PUT /api/v1/devices/:id`、`PUT /api/v1/devices/batch` 及 `GET /api/v1/customers/:id/devices`（已开放给外部 API Token `orders:read` scope）均仅读写单轨 `maintenanceStart` / `maintenanceEnd` | `backend/src/modules/devices/controller.js`、`backend/src/modules/customers/controller.js`、`backend/src/modules/api-tokens/lib/scopes.js` |
| **原厂维保批量导入** | `POST /api/v1/devices/maintenance-import/preview` & `/apply` 支持从厂商表自动识别 SN + 起止列（同 SN 自动取最晚截止日），但落库时会强写 `maintenance_type='original_manufacturer'` 及单轨 `maintenance_start/end`，因此被迫对 `our_maintenance` 和 `none` 设备报 `conflict` 拒绝更新 | `backend/src/modules/devices/maintenance-import.js`、`backend/src/modules/devices/controller.js` |
| **前端台账与表单** | 列表“维保方 / 截止”列仅展示单个 `maintenanceEnd`；详情“维保信息”仅展示单个周期；表单仅提供单个“维保开始 / 维保截止”；`Devices.tsx` 列表中的“状态”列无对应库列（仅前端残留，恒显示“在用”） | `frontend-admin/src/pages/Devices.tsx`、`frontend-admin/src/pages/devices/{types,constants,utils}.ts`、`frontend-admin/src/pages/MaintenanceParties.tsx` |
| **到期提醒与数据完善提醒** | ① 每天 08:00 检查 `DATEDIFF(maintenance_end, CURDATE()) = N`（默认 30 天，精确单日匹配），向客户销售与固定收件人发同一封邮件；② 每周一 08:30 检查 `pending_confirmation` 或有维保类型但 `maintenance_end IS NULL` 的设备，提醒销售及安装工单工程师补齐 | `backend/src/services/scheduler.js`、`backend/src/services/mail.js`、`backend/src/modules/settings/controller.js`、`frontend-admin/src/pages/SystemSettings.tsx` |
| **智能报表** | `devices` 数据集暴露 `created_at`、`warranty_until`（僵尸列）、`maintenance_end` 三个时间字段，无双轨与敞口维度 | `backend/src/modules/report/datasets.js` |

### 0.2 单字段造成的核心问题（对应 381 台设备普查结论）

实际业务中，一台已交付设备**同时存在两条独立的时间线**：
1. **上游原厂口径（原厂维保）**：自设备出厂或原厂服务合同起算，可通过 Dell / 华三 / 联想等原厂系统按 SN 查实，决定**硬件坏了能不能找原厂免费换件/修**。
2. **下游客户口径（我方承诺维保）**：自设备交付/安装验收或维保合同生效日起算，决定**我方对客户有没有履约义务、何时该找客户谈续约**（通常比原厂晚几个月，或对齐合同自然年末/半年末）。

强行塞进单个 `maintenance_end` 格子已经直接导致 4 类问题：
1. **混填掩盖脱保风险**：部分设备类型填「原厂维保」，日期却填了客户承诺日（典型如 `2026-12-31`），原厂实际已过保，系统却仍显示“在保”。
2. **原厂多合同覆盖漏记**：只录了原厂基础保修，漏了更长的原厂延保/服务合同；且系统无核验来源与核验时间，分不清是“原厂查实”还是“人工估算”。
3. **承诺日期缺乏依据**：同一客户多台设备共用 `2027-06-30` 等来历不明的未来日期，原厂侧查无覆盖，也无法追溯对应合同/订单。
4. **背靠背维保被强行互斥**：我方维保设备（`our_maintenance`）底层往往仍享有原厂保修，但现有原厂导入为了保护我方日期只能把这类设备当作冲突跳过，导致无法监控“原厂先过保、我方继续兜底”的**裸奔敞口期**。

---

## 1. 字段设计

### 1.1 起止日期是否双轨都要？

**结论：推荐双轨均保留「开始 + 到期」（共 4 个 `DATE` 字段），其中「开始日期」均为选填、「到期日期」为各自轨道的核心管控字段。**

| 轨道 | 推荐结构 | 理由 |
|---|---|---|
| **原厂维保轨** | `oem_warranty_start`（选填）+ `oem_warranty_end`（核心） | ① Dell / 华三 / 联想等原厂导出清单及现有 `maintenance-import.js` 均成对提供起止日（`maintenance-import.js` 甚至依赖起止日做 `start <= end` 校验与同 SN 较晚服务期择优）；② 保留开始日可快速核对出厂日 vs 延保合同起算日及保修年限（3 年/5 年）；③ 人工查官网若只看到到期日，允许开始日留空，不增加录入阻力。 |
| **客户承诺轨** | `customer_warranty_start`（选填）+ `customer_warranty_end`（核心） | ① 销售/维保合同通常约定“自验收日起 X 年”或“2026-01-01 至 2026-12-31”，留存开始日可直接解释“为何承诺到期比原厂晚 4 个月”，方便合同对账；② 存量老设备若只记得承诺截止日，允许开始日留空。 |

> **命名约定说明**：OMS 既有表 `mr_items` 中已使用 `vendor` 表示采购供应商/渠道商、`oem_spec` 表示原厂规格。为避免与代理商/维保方（`maintenance_party` / `vendor`）混淆，原厂轨统一采用 **`oem_warranty_*`**，客户承诺轨统一采用 **`customer_warranty_*`**。

### 1.2 `devices` 表新增 / 调整字段清单

> 注：OMS 数据库结构变更遵循惰性迁移函数机制（`ensure*`），不引入独立迁移框架；以下新增字段尽量使用 `VARCHAR(32)` 替代 `ENUM`，避免后续新增取值时反复 `ALTER TABLE MODIFY ENUM` 锁表。

#### A. 新增字段（9 列，其中日常表单仅展示前 5 列）

| 类别 | 中文名 | 数据库列名 | API 字段名（camelCase） | MySQL 类型 | 是否必填（库层） | 默认值 | 说明 |
|---|---|---|---|---|---|---|---|
| 原厂轨 | 原厂维保开始 | `oem_warranty_start` | `oemWarrantyStart` | `DATE` | 否 | `NULL` | 原厂系统查实或原厂合同生效日 |
| 原厂轨 | 原厂维保到期 | `oem_warranty_end` | `oemWarrantyEnd` | `DATE` | 否 | `NULL` | 原厂最晚有效覆盖截止日（含原厂延保合同） |
| 客户轨 | 承诺维保开始 | `customer_warranty_start` | `customerWarrantyStart` | `DATE` | 否 | `NULL` | 我方对客户承诺维保的起算日（交付/验收/合同生效日） |
| 客户轨 | 承诺维保到期 | `customer_warranty_end` | `customerWarrantyEnd` | `DATE` | 否 | `NULL` | 我方对客户承诺的维保截止日（对外履约口径） |
| 依据 | 承诺依据 | `warranty_commitment_ref` | `warrantyCommitmentRef` | `VARCHAR(128)` | 否 | `NULL` | 销售合同号 / 维保合同号 / 客户 PO 号（详见第 2.2 节） |
| 核验元信息（系统维护） | 原厂核验来源 | `oem_warranty_source` | `oemWarrantySource` | `VARCHAR(32)` | 否 | `NULL` | 约定值：`manual`（手工录入）、`oem_import`（原厂表导入）、`oem_lookup`（原厂官网/API 查实）、`migrated`（存量迁移） |
| 核验元信息（系统维护） | 原厂核验时间 | `oem_warranty_verified_at` | `oemWarrantyVerifiedAt` | `DATETIME` | 否 | `NULL` | 最近一次原厂查实或原厂导入写入时间；手工修改原厂日期时清空或保持 `manual` 语义 |
| 治理标记（系统维护） | 维保复核状态 | `warranty_review_status` | `warrantyReviewStatus` | `VARCHAR(32)` | **是** | `'confirmed'` | 约定值：`confirmed`（已确认）、`needs_review`（待人工核实，主要用于存量迁移疑似混填条目） |
| 治理标记（系统维护） | 维保复核说明 | `warranty_review_note` | `warrantyReviewNote` | `VARCHAR(255)` | 否 | `NULL` | 记录待核实原因（如“原单字段 2026-12-31 晚于原厂查实日”）；人工确认后清空 |

#### B. 现有字段调整与处置

| 现有列 | 处置方案 | 说明 |
|---|---|---|
| `maintenance_type` | **保留（收窄语义）** | 保持现有 4 个枚举值不变，明确只表示「当前服务责任归属」，详见第 3 节 |
| `maintenance_party_id` | **保留** | 与 `maintenance_type` 联动，关联原厂服务商或合作维保方 |
| `mr_no` | **保留** | 继续专职记录内部「客户订购申请（MR）」单号，不与外部销售/维保合同号混用 |
| `maintenance_start`、`maintenance_end` | **过渡期保留并双写，远期只读/废弃** | Phase 1~3 作为旧接口/旧报表的向后兼容投影列，写入新字段时自动按规则同步回写（详见第 7.1 节）；待全量切换稳定后再评估下线 |
| `warranty_until` | **维持废弃，移出智能报表白名单** | 主业务从未读写该僵尸列；在 `report/datasets.js` 中下线以避免 AI 报表误选 |

#### C. 新增索引

| 索引名 | 字段 | 用途 |
|---|---|---|
| `idx_devices_oem_warranty_end` | `(oem_warranty_end)` | 原厂到期预警查询、列表按原厂到期排序、敞口风险筛选 |
| `idx_devices_customer_warranty_end` | `(customer_warranty_end)` | 客户承诺到期预警查询、列表按承诺到期排序 |
| `idx_devices_warranty_review_status` | `(warranty_review_status)` | 快速筛选 `needs_review` 待核实设备清单 |

---

## 2. 界面命名、帮助文本与「承诺依据」论证

### 2.1 表单区块与字段文案（面向填单同事）

在「新增 / 编辑设备」及「批量编辑」表单中，建议将原厂与客户承诺视觉分区（两张浅灰/淡色分组框或两行清晰小标题），从交互上杜绝填反：

| 区块 | 界面字段名 | 内部字段名 | 占位符（Placeholder） | 字段下方帮助文本（Help Text / Tooltip） |
|---|---|---|---|---|
| 责任归属 | **维保类型** | `maintenanceType` | 选择维保类型 | 决定出故障找谁负责以及是否提醒补齐：待确认＝尚未核实；无维保＝明确不纳入服务；原厂维保＝由原厂直接负责；我方维保＝由我方对客户履约（仍可同时填原厂到期日以监控兜底风险）。 |
| 责任归属 | **维保方** | `maintenancePartyId` | 选择维保方 | 对应原厂服务商或我方合作维保方，仅在「原厂维保 / 我方维保」时可选。 |
| **原厂维保（上游）** | **原厂维保开始** | `oemWarrantyStart` | 选填，如 2023-08-16 | 按序列号在原厂系统查到的生效日（出厂日或原厂服务合同起算日），查不到可留空。 |
| **原厂维保（上游）** | **原厂维保到期** | `oemWarrantyEnd` | 选填，按原厂查询填写 | 以原厂官网（Dell / 华三 / 联想等）按 SN 查到的**最晚有效**截止日为准；同时有标准保修和原厂延保合同时，填更晚的那个。**不要填对客户的合同承诺日期。** |
| **客户承诺维保（对客户）** | **承诺维保开始** | `customerWarrantyStart` | 选填，如 2023-12-01 | 按销售或维保合同向客户承诺的起算日（通常为交付或安装验收日），可留空。 |
| **客户承诺维保（对客户）** | **承诺维保到期** | `customerWarrantyEnd` | 选填，按客户合同填写 | 我方在销售/维保合同中向客户承诺的截止日（对外履约口径，通常晚于原厂到期），**客户续约提醒以此为准**。 |
| **客户承诺维保（对客户）** | **承诺依据** | `warrantyCommitmentRef` | 选填，如合同号 / 客户 PO 号 | 填写支撑上述承诺日期的销售合同号、维保合同号或客户订单号，方便后续核对；内部订购单号请填上方「MR单」。 |

> 表单细节：若设备已有 `oemWarrantySource = 'oem_lookup'` 或 `'oem_import'`，在「原厂维保」分组标题右侧展示只读徽章（如 `已通过原厂查询核实 · 2026-12-01`），提醒填单同事该日期为权威核验值。

### 2.2 「承诺依据」要不要做成独立字段？

**结论：强烈推荐做成独立字段 `warranty_commitment_ref`（选填，`VARCHAR(128)`）。**

| 方案 | 评估 | 结论 |
|---|---|---|
| 方案 A：复用现有 `mr_no` | `mr_no` 对应 OMS 内部「订购申请（MR）」单号，仅覆盖新购走 MR 的场景；续保服务合同、年度维保协议、客户框架 PO、历史存量设备往往无 MR 单号，或一份续保合同覆盖多张历史 MR 单。混填会污染 MR 追溯链。 | ❌ 不推荐 |
| 方案 B：写入 `remark` 备注 | 备注栏目前混存机柜位置、配置说明、客户合并历史等自由文本，无法在填写「承诺维保到期」时就地引导填依据，也无法在导出/审计时按合同号批量排查“为何这几台都是 2027-06-30”。 | ❌ 不推荐 |
| **方案 C：新增独立选填字段 `warranty_commitment_ref`** | 与 `mr_no` 正交分工（`mr_no`＝内部采购/订购单；`warranty_commitment_ref`＝对外客户合同/订单依据），单列成本极低，可在填承诺到期日时顺手填上，从源头消灭普查中发现的“来历不明的未来日期”。 | ✅ **推荐** |

---

## 3. 与现有「维保类型（`maintenance_type`）」的关系

### 3.1 方案对比与取舍

| 方案 | 做法 | 优点 | 致命问题 / 代价 | 结论 |
|---|---|---|---|---|
| **方案 A：废除 `maintenance_type`，纯由两个日期推导** | 删掉枚举，用日期有值/过期自动推状态 | 表面字段更少 | ① 双日期皆空时**无法区分「刚装机待确认（需每周催销售）」和「明确无维保（需静音不打扰）」**；② 双日期皆有值时**无法区分「原厂直保」还是「我方承保+原厂背靠背」**，导致 `maintenance_party_id` 不知选原厂还是合作维保方；③ 破坏 `maintenance_parties`、StatStrip、每周一提醒、智能报表全部既有逻辑。 | ❌ 否决 |
| **方案 B：重做复合枚举** | 扩展枚举为 `oem_active`/`our_active`/`oem_expired_our_active` 等 | 看似直观 | 把“静态业务归属”与“随每天日期变化的动态状态”耦合进数据库枚举，需定时任务刷新状态或导致数据陈旧，且全面破坏现有筛选/导入/报表。 | ❌ 否决 |
| **方案 C：保留现有 4 值枚举 + 职责正交解耦** | `maintenance_type` 只负责回答**「谁承担服务责任 / 是否纳入维保管理」**；**「在保 / 临期 / 过保 / 敞口」全部由双轨日期与当天实时推导** | ① 零破坏兼容现有权限、维保方目录、待完善提醒、报表与导入模板；② 彻底解开 `our_maintenance` 与原厂日期的互斥死结；③ 语义清晰不歧义。 | 需在帮助文本和 UI 上把“归属”和“日期”分开解释（1 句话即可讲清）。 | ✅ **推荐** |

### 3.2 解耦后的语义矩阵

| `maintenance_type` | 服务责任含义 | `maintenance_party_id` | 原厂维保日期 | 客户承诺维保日期 | 每周一待完善提醒口径 |
|---|---|---|---|---|---|
| `pending_confirmation`（待确认） | 尚未核实是否纳入维保（安装工单默认） | 不可选（NULL） | 可先录入/原厂导入 | 可先录入 | **始终提醒**（需确认维保类型） |
| `none`（无维保） | 明确不纳入我方维保服务 | 不可选（NULL） | **允许保留/导入**（仅作资产事实记录，不触发预警） | 通常留空（不触发预警） | **不提醒**（静音） |
| `original_manufacturer`（原厂维保） | 由原厂直接承担维保责任 | 选原厂服务商 | **核心必填口径** | 选填（若我方额外给了交付顺延承诺可填） | `oem_warranty_end` 为空时提醒补齐 |
| `our_maintenance`（我方维保） | 由我方或合作维保方对客户履约 | 选合作/我方维保方 | **鼓励同步填写/导入**（监控背靠背原厂兜底与脱保敞口） | **核心必填口径** | `customer_warranty_end` 为空时提醒补齐 |

### 3.3 双轨实时推导状态（计算属性，不落库）

基于当天日期 `today`（上海时区 `Asia/Shanghai`），前后端统一可推导以下只读标签：
- **原厂态**：`未填写` / `在保`（`oem_warranty_end >= today`）/ `即将到期`（距到期 `<= 60` 天）/ `已过保`（`oem_warranty_end < today`）。
- **客户承诺态**：`未填写` / `履约中`（`customer_warranty_end >= today`）/ `即将到期`（距到期 `<= 90` 天）/ `已到期`（`customer_warranty_end < today`）。
- **敞口风险（核心管理红利）**：
  - **已裸奔（高危）**：`customer_warranty_end >= today` **且** `oem_warranty_end IS NOT NULL` **且** `oem_warranty_end < today`（原厂已经过保，我方仍在承诺期内，坏硬件需我方自担费用）。
  - **未来敞口（提示）**：`customer_warranty_end > oem_warranty_end` 且两者均未过保，敞口天数 `exposureDays = DATEDIFF(customer_warranty_end, oem_warranty_end)`（提前预警“原厂过保后还有 N 天需我方兜底”）。

---

## 4. 录入与校验规则

遵循 OMS 现有“**建档低阻力（先录资产、后补维保），落数严逻辑（填了就校对）**”的设计原则，校验严格区分**强拦截（400）**与**软警告（可确认保存）**。

### 4.1 必填规则分层

1. **创建 / 编辑表单提交时**：
   - 保持客户、型号、SN 为唯一强必填；双轨日期均允许暂时留空（避免安装现场或合同归档前无法保存设备）。
   - 当用户将 `maintenance_type` 设为 `original_manufacturer` 且 `oemWarrantyEnd` 为空，或设为 `our_maintenance` 且 `customerWarrantyEnd` 为空时，表单在对应日期框下方显示**琥珀色提示**（“未填写该到期日将持续触发每周一待完善提醒”），不硬阻塞保存。
2. **数据完整度检查（每周一提醒）**：
   - `pending_confirmation` → 缺“维保类型确认”；
   - `original_manufacturer` → 缺 `oem_warranty_end`；
   - `our_maintenance` → 缺 `customer_warranty_end`；
   - `none` → 不纳入待完善提醒。

### 4.2 强拦截规则（前后端一致，HTTP 400）

| 编号 | 规则 | 报错文案 |
|---|---|---|
| E1 | 任意日期字段非空时，必须符合 `YYYY-MM-DD` 且为真实合法日历日期 | `{字段名}格式应为 YYYY-MM-DD 且为有效日期` |
| E2 | `oemWarrantyStart` 与 `oemWarrantyEnd` 均非空时，必须满足 `oemWarrantyStart <= oemWarrantyEnd` | `原厂维保开始日期不能晚于到期日期` |
| E3 | `customerWarrantyStart` 与 `customerWarrantyEnd` 均非空时，必须满足 `customerWarrantyStart <= customerWarrantyEnd` | `承诺维保开始日期不能晚于到期日期` |
| E4 | `warrantyCommitmentRef` 长度不超过 128 字符 | `承诺依据不能超过 128 个字符` |

### 4.3 软警告与防呆规则（前端实时提示，不阻塞保存）

| 编号 | 触发条件 | 提示级别 | 提示文案与处理意图 |
|---|---|---|---|
| W1 | **承诺到期早于原厂到期**（`customerWarrantyEnd < oemWarrantyEnd`） | 琥珀色警告 | `承诺维保到期（{C}）早于原厂维保到期（{O}），请确认未将两个日期填反；如仅为我方首年服务合同可忽略。` |
| W2 | **承诺到期晚于原厂到期超过 30 天**（`customerWarrantyEnd > oemWarrantyEnd + 30天`） | 蓝色/琥珀色信息 | `原厂到期后仍有 {N} 天由我方兜底承诺，建议填写承诺依据并提前关注续保/备件风险。` |
| W3 | **手工在原厂到期填入年中/年末整齐日**（`MM-DD ∈ {'12-31','06-30'}` 且 `customerWarrantyEnd` 为空） | 轻量防呆提示 | `原厂保修通常按出厂日推算，较少正好落在年中/年末；若为对客户的合同承诺日，请改填至「承诺维保到期」。` |
| W4 | **修改高可信度原厂查实日期**（原 `oemWarrantySource ∈ {'oem_lookup','oem_import'}` 且用户手动改动原厂日期） | 二次确认提示 | `当前原厂日期来自原厂核验（{日期}），手动修改后来源将变更为「手工录入」，请确认原厂是否已续保。`（确认保存后更新 `oem_warranty_source = 'manual'`、`oem_warranty_verified_at = NULL`） |
| W5 | **填了承诺到期但无依据**（`customerWarrantyEnd` 非空，且 `warrantyCommitmentRef` 与 `mrNo` 均为空） | 灰色温和提示 | `建议填写合同号/订单号或 MR 单号，方便后续核对承诺来源。` |
| W6 | **异常年份防御**（任一到期日 `< 2010-01-01` 或 `> 当前年 + 15`） | 琥珀色警告 | `日期年份异常，请核对是否误输入。` |

### 4.4 双轨防互相覆盖铁律

1. **禁止跨轨覆盖**：单台编辑、批量编辑、资产导入、原厂维保导入、后端 API 均**绝不允许**用原厂日期自动覆盖客户承诺日期，也不允许反向覆盖或自动复制。
2. **原厂维保批量导入（`maintenance-import`）行为升级**：
   - 只写 `oem_warranty_start`、`oem_warranty_end`、`oem_warranty_source = 'oem_import'`、`oem_warranty_verified_at = NOW()`；
   - **绝不触碰** `customer_warranty_*`、`warranty_commitment_ref`；
   - **不再对 `our_maintenance` / `none` 报 `conflict` 阻断**——允许把原厂保修期安全补齐到所有设备，且**保持原 `maintenance_type` 不变**（仅当原 `maintenance_type = 'pending_confirmation'` 时，由用户在导入确认页决定是否顺带设为 `original_manufacturer`，默认“仅更新原厂日期，不改维保类型”以防误伤我方维保）。
3. **资产 Excel 导入（`devices/import`）行为**：延续 `device-import-merge.js` 的“已存在 SN 只补空字段、不覆盖已有值”策略，原厂轨 2 列与承诺轨 2 列 + 承诺依据各自独立判空补齐。

---

## 5. 展示与提醒设计

### 5.1 列表、移动端卡片与详情展示

#### A. 设备列表（桌面端 `Devices.tsx`）
- 现有表格“状态”列（宽 10%）无对应数据库字段，恒显示“在用”，建议**释放该列宽度**，将原“维保方 / 截止”拆分为清晰的展示结构：
  - **维保归属列（约 15%）**：第 1 行「维保类型」指示器（可点击筛选）；第 2 行「维保方」链接（可点击筛选）。
  - **维保到期（原厂 / 承诺）列（约 21%）**：固定紧凑双行排版，一眼扫清两条线：
    - 第 1 行：`原厂 2026-08-15`（已过保用红/深灰删除感或 `过保` 微标，60 天内临期用琥珀色，未填浅灰 `原厂 -`）
    - 第 2 行：`承诺 2027-03-31`（90 天内临期用琥珀色，已到期用灰，未填浅灰 `承诺 -`）
    - 异常微标（按优先级最多显示 1 个紧凑角标，hover 看详情）：
      - **`原厂脱保`**（红底白字/浅红描边）：当 `oem_warranty_end < 今天 <= customer_warranty_end` 时高亮，直接暴露裸奔风险；
      - **`待核实`**（琥珀色）：当 `warranty_review_status = 'needs_review'` 时展示。
- **统计条与快捷筛选增强**：
  - 顶部 `StatStrip` 在现有 5 项基础上增加 2 个风险治理入口：**`原厂脱保敞口 N 台`**、**`待核实 N 台`**（为 0 时可置灰或折叠，不增加日常干扰）；
  - 筛选栏新增下拉「到期风险」：`全部` / `原厂60天内到期` / `原厂已过保` / `承诺90天内到期` / `原厂脱保敞口` / `待人工核实`；支持按原厂到期日或承诺到期日升序排列。

#### B. 移动端卡片（`renderDeviceCard`）
- 保持紧凑 3~4 行：
  - 行 1：型号 + 维保类型图标 + 操作菜单
  - 行 2：客户名称 + SN（一键复制）
  - 行 3：`原厂 YYYY-MM-DD` · `承诺 YYYY-MM-DD`（有 `原厂脱保` 或 `待核实` 时并列显示微型徽章）
  - 行 4（可选）：维保方 + MR 单 / 承诺依据

#### C. 设备详情弹窗（`Devices.tsx` 详情区）
- 右侧「维保信息」卡片升级为**归属头 + 双轨对比卡 + 差值摘要**：
  1. **待核实提示条**（仅 `warranty_review_status === 'needs_review'` 时出现）：黄色横幅展示 `warranty_review_note`，提供「去编辑修改」与「确认无误」（`device.edit` 权限一键置 `confirmed` 并清空说明）。
  2. **双轨并排卡片**：
     - **原厂维保卡**：起止日期、实时在保/剩余天数胶囊、核验来源与时间（如 `原厂查实 · 2026-12-01`）。
     - **客户承诺维保卡**：起止日期、实时履约/剩余天数胶囊、承诺依据（合同/订单号；未填时顺带展示 `MR单` 便于参照）。
  3. **敞口提示行**（双轨到期日均有值时展示）：
     - 若 `customer_warranty_end > oem_warranty_end`：提示「承诺到期晚于原厂 **N 天**（原厂过保后需由我方兜底）」；若原厂已过保则升红提示「⚠️ 原厂已于 YYYY-MM-DD 过保，当前处于我方自担风险期」。
     - 若 `customer_warranty_end < oem_warranty_end`：提示「承诺到期早于原厂 N 天（请核对是否为阶段性服务合同）」。

### 5.2 到期提醒分路设计（2 路独立到期预警 + 1 路完善提醒）

将现有单一的 `maintenanceExpiry` 拆分为**职责、提前量、收件人完全独立的两路预警**，并建议把触发条件从“单一提前天数”升级为**多阶梯提醒（逗号分隔天数，如 `60,15`）**，避免单次提醒被忽略或错过窗口：

| 配置维度 | 通道 A：原厂维保到期预警（续保采购 / 备件风控） | 通道 B：客户承诺维保到期预警（商务续约） |
|---|---|---|
| **面向动作** | 评估原厂是否续保、找代理商询价、提 MR 采购或准备第三方/自备件兜底方案 | 销售联系客户推动维保续约报价、走客户采购与签章流程 |
| **筛选范围** | `oem_warranty_end IS NOT NULL` 且 `maintenance_type <> 'none'`（**包含 `our_maintenance`**，确保背靠背设备原厂过保前必预警） | `customer_warranty_end IS NOT NULL` 且 `maintenance_type <> 'none'` |
| **提前量建议** | **默认 `60,15` 天**（两档可配）<br>• **提前 60 天**：原厂续保涉及询价、审批、下单与原厂系统激活，常需 3~6 周，30 天偏紧；60 天足以从容决策。<br>• **提前 15 天**：最终截单提醒，确认已完成续保或已做好自担风险预案。 | **默认 `90,30` 天**（两档可配）<br>• **提前 90 天**：B2B 客户续约常需跨季度审批/预算/招采，提前 1 个季度启动商务跟进最稳妥。<br>• **提前 30 天**：签约冲刺提醒，防止到期断保或无合同提供免费服务。 |
| **触发时间** | 每天 `08:00`（Asia/Shanghai） | 每天 `08:05`（与原厂邮件错开，主题独立） |
| **收件人** | ① 系统设置的固定收件人（工程主管 / 运维负责人 / 采购 / 运维助理）；<br>② 可选开关：**存在敞口时自动抄送对应客户销售**（默认开） | ① **自动匹配对应客户销售**（`customers.salesperson`）；<br>② 系统设置的固定收件人（销售主管 / 运营负责人） |
| **邮件主题示例** | `【原厂维保到期预警】N 台设备原厂即将过保（含 M 台我方承诺敞口）` | `【客户维保续约提醒】N 台客户设备承诺维保即将到期` |
| **邮件表格关键列** | 客户、型号/SN、原厂到期日、距到期天数、**客户承诺到期日**、**敞口风险标注（置顶标红）**、维保类型与维保方 | 客户、型号/SN、承诺到期日、距到期天数、**承诺依据（合同/MR）**、原厂到期日（供销售核算续保成本）、维保类型 |
| **系统设置键名** | `notification.oemWarrantyExpiryEnabled`<br>`notification.oemWarrantyExpiryDays`（默认 `'60,15'`）<br>`notification.oemWarrantyExpiryRecipients`<br>`notification.oemWarrantyExpiryCcSales`（默认 `'true'`） | `notification.customerWarrantyExpiryEnabled`<br>`notification.customerWarrantyExpiryDays`（默认 `'90,30'`）<br>`notification.customerWarrantyExpiryRecipients` |

> **防漏发进阶建议（可选增强）**：现有 `scheduler.js` 使用 `DATEDIFF(end, CURDATE()) = N` 精确等号，若当天 SMTP 异常或容器恰好重启会永久漏发。建议新增轻量去重表 `device_warranty_reminder_logs (device_id, track, threshold_days, target_end_date, sent_at)`，查询条件放宽为“距到期 `<= threshold_days` 且 `> 下一档阈值`（或 `>= 0`）且该 `(device_id, track, threshold_days, target_end_date)` 尚未发过”，既保证每档只发一次不骚扰，又天然具备故障补发能力。

- **第 3 路既有提醒同步升级：每周一 08:30「维保信息待完善提醒」**：
  - 缺失项文案精准区分：「确认维保类型」/「原厂维保到期」/「承诺维保到期」；
  - 迁移过渡期内，可选在同一封邮件末尾附带「待核实历史维保（`needs_review`）」小节，推动销售与运维快速清零存量疑点。

---

## 6. 存量数据迁移方案（381 台设备分拣）

### 6.1 输入数据与前置预处理

1. **源 A（OMS 存量库）**：381 条 `devices` 记录（`id, customer_id, serial_no, maintenance_type, maintenance_start, maintenance_end, mr_no, remark`）。
2. **源 B（原厂普查结果集）**：已完成原厂公开渠道核对的 145 个 SN 的核查结果表（结构建议：`serial_no, lookup_status [found|not_found|no_coverage], oem_start, oem_end, oem_entitlement_desc, verified_at`）。
   - **前置预处理 1（SN 归一化匹配）**：复用后端 `normalizeSerialNo`（繁转简、NFKC、大写、去空格与分隔符）；对库内含 `;` 多 SN 的复合设备，**不自动匹配**，强制打标 `needs_review` 交人工处理，防止错绑。
   - **前置预处理 2（原厂多合同取最晚覆盖）**：若同一 SN 在原厂侧同时存在“基础硬件保修”与“原厂延保/服务合同”，先按 `oem_end DESC, oem_start DESC` 取**最晚有效覆盖**作为该 SN 的权威 `V_end`（及对应 `V_start`），从根源修正普查发现的“漏录原厂服务合同”问题。

### 6.2 可执行分拣判定规则（R1~R6 互斥决策树）

定义 3 个可编程判定函数：
- `datesMatch(d1, d2)`：`ABS(DATEDIFF(d1, d2)) <= 7`（允许 7 天内激活/时区误差）。
- `isNeatDate(d)`：`DATE_FORMAT(d, '%m-%d') IN ('12-31', '06-30', '03-31', '09-30')`（年末/季末整齐合同日特征，重点为 `12-31`、`06-30`）。
- `isSharedSuspiciousFutureDate(row, allRows)`：同一 `customer_id` 下存在 `>= 2` 台设备拥有完全相同的未来 `maintenance_end`（`> 迁移基准日`），且原厂查无该覆盖或与原厂查实日偏差 `> 7` 天。

```mermaid
flowchart TD
    S["381 台存量设备"] --> Q1{"在 145 台原厂普查清单中?"}
    Q1 -->|是| Q2{"原厂查实有效/历史日期 V?"}
    Q2 -->|查实日期 V| Q3{"比对 OMS 现 maintenance_end"}
    Q3 -->|"OMS 为空 或 |OMS - V| <= 7天"| R1["R1: 写原厂轨=V (oem_lookup)<br/>our_maintenance 则保留承诺轨<br/>状态: confirmed"]
    Q3 -->|"OMS > V + 7天<br/>(含 12-31 等整齐日/原厂已过保)"| R2["R2: 写原厂轨=V (oem_lookup)<br/>原 OMS 迁入承诺轨<br/>状态: needs_review"]
    Q3 -->|"OMS < V - 7天"| R3["R3: 写原厂轨=V (oem_lookup)<br/>our_maintenance 留承诺轨,原厂类留空<br/>状态: needs_review (疑似漏延保)"]
    Q2 -->|查无有效覆盖| Q4{"OMS 有可疑未来日?<br/>(整齐日 / 同客户共享如 2027-06-30)"}
    Q4 -->|是| R4["R4: 原厂轨留空<br/>原 OMS 暂迁承诺轨<br/>状态: needs_review"]
    Q4 -->|否| R5["按 R5/R6 规则兜底<br/>(有旧日期则暂迁承诺轨并标 needs_review)"]

    Q1 -->|否 (余下约 236 台)| Q5{"OMS maintenance_end 非空?"}
    Q5 -->|否| R6["R6: 双轨皆空<br/>状态: confirmed"]
    Q5 -->|是| Q6{"按现有 maintenance_type 与日期特征分拣"}
    Q6 -->|"our_maintenance"| R5a["R5a: 迁入承诺轨<br/>原厂轨留空<br/>状态: confirmed"]
    Q6 -->|"original_manufacturer 且非整齐/非共享可疑日"| R5b["R5b: 迁入原厂轨 (migrated)<br/>承诺轨留空<br/>状态: confirmed"]
    Q6 -->|"original_manufacturer 且为 12-31/06-30 或同客户共享未来日"| R5c["R5c: 原厂轨留空<br/>暂迁承诺轨<br/>状态: needs_review"]
    Q6 -->|"pending_confirmation / none"| R5d["R5d: 原厂轨留空<br/>暂迁承诺轨<br/>状态: needs_review"]
```

#### 分拣规则明细表

| 规则 | 适用条件 | 写入原厂轨 | 写入承诺轨 | `oem_warranty_source` | `warranty_review_status` & 写入说明 |
|---|---|---|---|---|---|
| **R1** | 原厂查实 `V`，且 OMS 日期为空或与 `V` 差 ≤7 天 | `V_start` / `V_end` | 仅当 `maintenance_type='our_maintenance'` 且 OMS 非空时保留迁入 | `oem_lookup` | `confirmed` |
| **R2** | 原厂查实 `V`，且 `OMS_end > V_end + 7天` | **`V_start` / `V_end`** | **原 OMS `start/end`** | `oem_lookup` | `needs_review`；`原日期({OMS_end})晚于原厂查实({V_end})，疑似客户承诺日，已拆分双轨，请核对合同与维保类型` |
| **R3** | 原厂查实 `V`，且 `OMS_end < V_end - 7天` | **`V_start` / `V_end`** | 若 `our_maintenance` 保留 OMS；若 `original_manufacturer` 留空 | `oem_lookup` | `needs_review`；`原厂查实({V_end})晚于原记录({OMS_end})，疑似此前漏录原厂延保合同，请确认` |
| **R4** | 原厂查无覆盖，且 OMS 有未来日期（整齐日或同客户共享未来日如 `2027-06-30`） | 留空 | **原 OMS `start/end`** | `NULL` | `needs_review`；`原厂查无有效覆盖，原日期({OMS_end})疑似客户承诺或来历不明，已暂迁承诺轨，请核查合同依据` |
| **R5a** | 未查原厂，`our_maintenance`，OMS 非空 | 留空 | 原 OMS `start/end` | `NULL` | `confirmed`（后续按需走原厂批量查询补齐原厂轨） |
| **R5b** | 未查原厂，`original_manufacturer`，OMS 非空且**非** `12-31`/`06-30`、**非**同客户共享可疑未来日 | 原 OMS `start/end` | 留空 | `migrated` | `confirmed` |
| **R5c** | 未查原厂，`original_manufacturer`，OMS 为 `12-31`/`06-30` 或同客户共享可疑未来日 | 留空（宁缺毋假在保） | **原 OMS `start/end`** | `NULL` | `needs_review`；`未查原厂且原日期({OMS_end})为典型合同边界/共享日期，已暂迁承诺轨，请核对原厂与合同` |
| **R5d** | 未查原厂，`pending_confirmation` 或 `none`，OMS 非空 | 留空 | 原 OMS `start/end` | `NULL` | `needs_review`；`维保类型为待确认/无维保但存在历史日期({OMS_end})，请核实归属` |
| **R6** | 未查原厂（或查无覆盖）且 OMS 日期为空 | 留空 | 留空 | `NULL` | `confirmed` |

> **关键设计原则**：
> 1. **不自动修改 `maintenance_type`**：即便 R2 发现类型是 `original_manufacturer`、日期却是客户承诺日，迁移脚本也只把日期拆对并打 `needs_review`，由业务确认这台机器到底应改为 `our_maintenance`（我方继续兜底）还是确实已过保；避免脚本擅自改变维保责任归属。
> 2. **绝对零数据丢失**：旧列 `maintenance_start` / `maintenance_end` 迁移时原封不动保留；任何非空旧日期在 R1~R5 中都必有落脚处，不会静默清空。

### 6.3 迁移执行流程、风险与回滚

1. **四步执行**：
   - **Step 1 备份快照**：执行前 `mysqldump` 备份 `devices` 表，并建同库备份表 `CREATE TABLE devices_warranty_backup_YYYYMMDD AS SELECT id, serial_no, maintenance_type, maintenance_start, maintenance_end, updated_at FROM devices;`（保留至少 30 天）。
   - **Step 2 Dry-Run 演练与人工审表**：脚本支持 `--dry-run`，输出完整 381 行分拣对比 CSV/Excel（含命中规则、旧值、拟写新双轨值、拟写复核说明）和汇总统计，由运维/业务逐条复核 R2、R3、R4、R5c 后签字放行。
   - **Step 3 单事务幂等写入**：按 `devices.id` 单事务执行 `UPDATE`，只写新增列，不删改旧列；输出校验断言：
     - 断言 1：`总处理数 = 381`；
     - 断言 2：`SELECT COUNT(*) FROM devices WHERE maintenance_end IS NOT NULL AND oem_warranty_end IS NULL AND customer_warranty_end IS NULL` 必须为 `0`（零丢失）；
     - 断言 3：各规则命中计数与 Dry-Run 100% 一致。
   - **Step 4 后续消项**：前端上线后，筛选 `待核实` 列表，业务逐条补充「承诺依据」或修正类型/日期，点击「确认无误」清零。

2. **风险与应对**：
   - **多 SN 设备错配**：库内存在以 `;` 分隔多序列号的记录（见 `controller.js:251`），迁移脚本遇到含 `;` 的记录跳过自动匹配并标 `needs_review` 人工处理。
   - **合法年末原厂合同被归入 R5c**：R5c 仅是暂放承诺轨并打标复核，不丢失数据，人工确认后移回原厂轨即可，且避免了“误以为原厂在保”的更高风险。
   - **上线首日邮件轰炸**：Phase 2 迁移时新两路到期预警默认保持关闭，待 Phase 4 先跑一次“试算预览”确认命中台数合理后再开启正式发信。

3. **秒级回滚方案**：
   - **数据回滚**：因旧列 `maintenance_start` / `maintenance_end` 与 `maintenance_type` 均未破坏，随时可执行一条 SQL 将全部新列归零重跑：
     ```sql
     UPDATE devices
     SET oem_warranty_start = NULL,
         oem_warranty_end = NULL,
         customer_warranty_start = NULL,
         customer_warranty_end = NULL,
         warranty_commitment_ref = NULL,
         oem_warranty_source = NULL,
         oem_warranty_verified_at = NULL,
         warranty_review_status = 'confirmed',
         warranty_review_note = NULL;
     ```
     如遇极端情况（例如后续人工误批量改坏旧列），直接用 `devices_warranty_backup_YYYYMMDD` 按 `id` 关联回灌恢复。
   - **应用回滚**：Phase 1~3 全程保持旧列双写同步，代码回退到上一版本即可无缝恢复旧展示与旧提醒。

---

## 7. 影响评估与分期实施建议

### 7.1 各模块影响全景评估

| 模块 / 接口 | 涉及文件 | 影响等级 | 具体影响与兼容策略 |
|---|---|---|---|
| **客户设备列表 API**<br>`GET /api/v1/customers/:id/devices` | `backend/src/modules/customers/controller.js`<br>`backend/src/modules/api-tokens/lib/scopes.js` | **高（含外部 API Token 调用方）** | 该接口已开放给外部 `orders:read` API 令牌。必须严格遵循**只增不删**：保留 `maintenanceStart` / `maintenanceEnd`（由新字段按双写规则派生），新增返回双轨 4 日期 + `warrantyCommitmentRef` + 核验/复核字段，不破坏任何现有外部集成或 AI Skill。 |
| **设备 CRUD / 批量编辑 API**<br>`/api/v1/devices/*` | `backend/src/modules/devices/controller.js` | **高** | 读接口返回双轨字段并保留旧字段；列表新增到期风险/复核状态筛选及排序、`stats` 新增敞口与待核实计数。写接口实行**双向兼容双写**（见下方规则）。 |
| **原厂维保批量导入**<br>`/api/v1/devices/maintenance-import/*` | `backend/src/modules/devices/maintenance-import.js`<br>`backend/src/modules/devices/controller.js`<br>`backend/tests/device-maintenance-import.test.js` | **高（正向解耦）** | 改为专写 `oem_warranty_start/end` + `oem_warranty_source='oem_import'` + `oem_warranty_verified_at`；取消对 `our_maintenance` / `none` 的冲突拦截；不改 `maintenance_type` 与客户承诺轨；同步更新预览对比字段与单测。 |
| **设备资产 Excel 导入/导出** | `backend/src/modules/devices/controller.js`<br>`backend/src/modules/devices/device-import-merge.js`<br>`frontend-admin/src/pages/devices/utils.ts`<br>`backend/tests/device-import-merge.test.js` | **中** | 导入模板与导出表升级为双轨列 + 承诺依据列；后端保留旧表头「维保开始/维保截止」兼容解析（按行内维保类型自动映射至原厂轨或承诺轨），避免老模板报错；SN 已存在时各轨独立“只补空不覆盖”。 |
| **维保方目录与关联设备**<br>`GET /api/v1/maintenance-parties/:id` | `backend/src/modules/maintenance-parties/controller.js`<br>`frontend-admin/src/pages/MaintenanceParties.tsx` | **中** | 详情页计算某维保方下设备是否在保（`inWarranty`）：`party_type='original_manufacturer'` 按 `oem_warranty_end >= CURDATE()` 判定，`party_type='our_maintenance'` 按 `customer_warranty_end >= CURDATE()` 判定（为空时兜底旧列）；前端同步展示对应轨道到期日。 |
| **前端设备台账页面** | `frontend-admin/src/pages/Devices.tsx`<br>`frontend-admin/src/pages/devices/{types,constants,utils}.ts` | **高** | 桌面表格释放僵尸“状态”列换取双轨到期展示与敞口/待核实微标；移动端卡片补充双轨日期；详情页双轨对比卡 + 一键「确认无误」；表单分区展示 + W1~W6 软警告；批量编辑支持独立勾选原厂轨或承诺轨。 |
| **定时提醒与系统设置** | `backend/src/services/scheduler.js`<br>`backend/src/services/mail.js`<br>`backend/src/modules/settings/controller.js`<br>`frontend-admin/src/pages/SystemSettings.tsx` | **中** | 拆分为原厂到期（默认 `60,15` 天）与客户承诺到期（默认 `90,30` 天）两路独立定时任务、邮件模板和设置项；旧 `maintenanceExpiryRecipients` 平滑继承至客户承诺提醒默认值；升级每周一待完善提醒口径。 |
| **智能报表语义层** | `backend/src/modules/report/datasets.js`<br>`frontend-admin/src/pages/SmartReport.tsx` | **中** | `devices` 数据集新增时间字段 `oem_warranty_end`、`customer_warranty_end`，新增维度/筛选 `warranty_exposure`（原厂脱保敞口）与 `warranty_review_status`；移除僵尸列 `warranty_until`，过渡保留 `maintenance_end`。 |
| **工单模块（派单/自报/草稿）** | `backend/src/modules/service-orders/controller.js`<br>`backend/src/modules/service-orders/draft-compose.js` | **极低（无破坏）** | 安装/换件自动建档仅写 `maintenance_type='pending_confirmation'`，不涉日期列，新列自动取默认值 `NULL` / `'confirmed'`；`draft-compose` 读取设备列表不依赖维保日期。后续可作为增值点在报修选设备时只读展示在保状态。 |
| **客户删除预览** | `backend/src/modules/customers/controller.js` | **极低** | `loadCustomerDeletePreview` 读取 `maintenance_end`，过渡期自动受益于双写投影，必要时可补显双轨到期日。 |

#### 过渡期旧列 `maintenance_start` / `maintenance_end` 双写派生规则

在 Phase 1~3 过渡期内，保证新老读写完全一致：
1. **新客户端写入（请求含任意 `oemWarranty*` 或 `customerWarranty*` 字段）**：写入新列后，后端自动计算并同步写入旧列：
   - 若 `maintenance_type = 'our_maintenance'`：旧列优先投影 `customer_warranty_start/end`（若为空则回退 `oem_warranty_start/end`）；
   - 若 `maintenance_type = 'original_manufacturer'`：旧列优先投影 `oem_warranty_start/end`（若为空则回退 `customer_warranty_start/end`）；
   - 若 `maintenance_type IN ('pending_confirmation', 'none')`：旧列优先投影客户承诺轨，否则原厂轨。
2. **旧客户端写入（请求仅传 `maintenanceStart/End`、未传任何新日期字段）**：写入旧列的同时，按 `maintenance_type` 写入对应新轨（`original_manufacturer` → 原厂轨；`our_maintenance` → 承诺轨；`pending_confirmation` → 暂写承诺轨并标记 `needs_review`）。

### 7.2 分期实施路线图

> 本改造命中仓库「难回退标准」（修改数据库表结构 + 跨 5 个以上模块），正式动工前建议按 `AGENTS.md` 规范在 `specs/023-device-warranty-dual-date/` 下固化 `spec.md` 与 `data-model.md`，经确认后分 4 期滚动推进，每期均走 `feature 分支 → rn 测试服验收 → PR 合 main → tencent 生产部署`：

| 阶段 | 范围与产出 | 验收门槛 | 回滚代价 |
|---|---|---|---|
| **Phase 1：底座加列 + 后端双写 + 原厂导入解耦** | ① `devices` 惰性加列与建索引；② 设备/客户设备 API 返回双轨字段并实现双写兼容；③ `maintenance-import` 改为专写原厂轨、解除 `our_maintenance` 冲突；④ 补齐 `device-maintenance-import`、`device-import-merge` 单测。 | 全量后端测试与类型检查绿；现有前端页面与外部 API 令牌调用行为 100% 不变；在 `rn` 实测原厂导入可安全更新我方维保设备的原厂日期。 | 极低（旧列无损，界面未动） |
| **Phase 2：381 条存量数据分拣与迁移** | ① 编写幂等迁移脚本（支持 `--dry-run`）；② 结合 145 台原厂普查数据产出分拣预览表，人工复核 R2/R3/R4/R5c；③ 建备份快照表后单事务执行生产迁移并跑 3 项校验断言。 | 381 台分拣 0 丢失；原厂已过保但旧表填 `2026-12-31` 的记录全部拆出原厂真实日与承诺日并标 `needs_review`。 | 极低（单条 SQL 清空新列或按快照表还原） |
| **Phase 3：前端双轨展示、表单与导入导出切换** | ① `Devices.tsx` 双轨列、敞口/待核实徽章与 StatStrip、详情双轨对比卡、一键「确认无误」消标；② 新增/编辑/批量编辑双轨表单与 W1~W6 软警告；③ Excel 模板与导出升级；④ `MaintenanceParties` 联动在保口径。 | `rn` 测试服由业务实测桌面端+移动端录入、软警告、导入导出与待核实消项；生产上线后 1~2 周内推进业务清零存量 `needs_review`。 | 低（前端切回旧版即可回退到旧列展示） |
| **Phase 4：双路到期提醒 + 智能报表升级 + 收口** | ① 上线原厂（`60,15` 天）与客户承诺（`90,30` 天）两路独立预警及 `SystemSettings.tsx` 配置面板；② 升级每周一待完善提醒口径；③ `report/datasets.js` 增加双轨到期与敞口维度、移除僵尸列 `warranty_until`；④ 稳定运行 1~2 个月后再评估停止旧列双写（建议长期保留只读投影或待外部调用方全部升级后再下线）。 | 两路邮件在 `rn` 实测样式、收件人路由与敞口高亮无误；智能报表可准确回答“原厂过保但承诺在保的设备清单”。 | 低（系统设置开关可随时独立启停两路提醒） |
