# OMS 设备新增接入 API 调研（docs-api/device-create-api-design.md）

> **结论先行**：网页端新增设备走 `POST /api/v1/devices`（`requirePermission('device.create')` → `controller.create`），字段契约宽松（客户/型号/SN 必填，其余可选），序列号唯一性在服务端 L1 全局精确去重 + L2 同客户疑似重复软拦截（force=1 跳过）；型号**不强制命中 device_model_catalog**（命中则自动归一化，未命中后台起归一化任务）。照假勤 API 先例加 `devices:create` scope + 白名单 + 令牌表单勾选项即可。

---

## 一、网页端新增设备的端点与字段契约

**端点**：`POST /api/v1/devices`（`backend/src/modules/devices/routes.js` → `controller.create`）

| 字段 | 必填 | 说明 |
|---|---|---|
| `customerId` | **是** | 客户归属（客户必须存在，`assertSalesCanUseCustomer` 校验） |
| `model` | **是** | 设备型号（自由文本；命中 device_model_catalog 则自动归一化为规范名，未命中后台起归一化任务，**不强制命中**） |
| `serialNo` | **是** | 序列号（归一化比对：大小写/分隔符/全角差异） |
| `name` | 否 | 设备名称 |
| `pn` | 否 | 料号 |
| `mrNo` | 否 | MR 编号 |
| `remark` | 否 | 备注 |
| `maintenanceType` | 否 | 维保类型 |
| `maintenancePartyId` | 否 | 维保方 id |
| `maintenanceStart` / `maintenanceEnd` | 否 | 维保起止 |
| `location` | 否 | 位置 |

**序列号唯一性校验**（服务端两层，全保留）：
- **L1 全局精确去重**：`SELECT id FROM devices WHERE serial_no = :serialNo` + 宽松候选（`LIKE %前12位%`）归一化比对；命中则报错「SN <序列号> 已存在，当前属于设备 #<id>（<客户名>），关联工单：<工单号列表>」（`duplicateSerialNoMessage`）。
- **L2 同客户疑似重复**：SN 宽松相似 + 型号相似（`findSimilarDevices`），命中则 409「检测到 N 台疑似重复设备，请核对后确认」+ `duplicateWarning` 列表；`force=1` 跳过软拦截。

**型号命中 catalog 规则**：`findCatalogMatch(normalizedModel)`——命中则 `localCatalogNormalization` 归一化为规范名（canonical），未命中则 `startModelNormalizationJob` 后台起归一化任务。**不强制命中**，API 同样执行（归一化结果在返回 `modelNormalization`/`message` 中透传）。

**catalog 存法与匹配方式**（jian 2026-12-10 补充口径）：
- 设备表 `devices.model` 存**文本**（非 catalog id 引用）；新增时 `findCatalogMatch` 按**归一化别名**匹配（`device_model_aliases.normalized_alias`，归一化规则：小写、连字符/下划线转空格、多空格合一），命中则归一化为 `device_model_catalog.canonical_model` 落库。
- 目录查询端点：当前**未对令牌放行**（`GET /api/v1/device-model-catalog` 不在白名单）；Muse 侧「按识别出的品牌/型号文本查目录」需最小放行目录查询（建议 `GET /api/v1/device-model-catalog/models?keyword=` 或复用 `GET /api/v1/devices/model-suggestions`，scope=devices:create）。
- **近似匹配规则**（jian 定）：精确命中直接用；没有精确命中时返回**最接近的候选**（同品牌、型号最接近，按归一化编辑距离/变体核匹配）；种子库没有就按最接近的类别/型号填。
- **近似匹配必须在给 jian 的核对清单里显式标明**「型号为近似匹配（库中无此型号，用了 X 代替）」，不许静默替代。

**调研样本（Fortinet FG-81F，jian 指定）**：正式服 `device_model_catalog` 有**精确条目**——id=26320，brand=Fortinet，category=network，canonical_model=`Fortinet FortiGate 81F`，part_number=`FortiGate-81F`；别名表有 `81f`、`81f 防火墙`、`fg 81f` 归一化别名命中。识别出「FG-81F」「FortiGate-81F」「81F」均能精确命中此条目，无需近似替代。

## 二、现有令牌对设备的可达范围

`orders:read` 白名单已放行：
- `GET /api/v1/customers`（查客户）
- `GET /api/v1/customers/:id`（客户详情）
- `GET /api/v1/customers/:id/devices`（客户设备清单）

**新增时查重复序列号够不够用**：**不够**。现有放行端点只能按客户查设备清单，无全局序列号查询端点；L1 精确去重在服务端 `create` 内做（新增时自动拦），但 Muse 侧「先查重再决定要不要新增」需要独立查询端点。最小补充：放行 `GET /api/v1/devices`（`controller.list`，支持 keyword/serialNo 过滤，scope=devices:create 或 orders:read）。

## 三、设备与工单的关联方式

新建设备后工单通过「工单选设备」的搜索端点选用（前端工单表单按客户/型号/序列号搜索设备）。本期**不需要动工单侧**——新建设备后，工单创建/编辑时自然能在设备清单里搜到。

## 四、实现方案（照假勤 API 先例）

| 文件 | 改什么 |
|---|---|
| `backend/src/modules/api-tokens/lib/scopes.js` | `API_TOKEN_SCOPES` 加 `DEVICES_CREATE: 'devices:create'`；`ALL_API_TOKEN_SCOPES` 加入；`PHASE1_ISSUABLE_SCOPES` 加入（自助签发）；`API_SCOPE_RULES` 加 2 条：`POST /api/v1/devices`（新增）、`GET /api/v1/devices`（查重/查询） |
| `frontend-admin/src/components/MySettingsDialog.tsx` | `API_TOKEN_SCOPE_LABELS` 加 `devices:create: '新增设备'` 勾选项 |
| `backend/src/modules/api-tokens/tests/api-tokens.test.js` | 白名单用例加断言 |
| `docs-api/oms-service-order-skill/SKILL.md` | 新增设备一节（端点/字段契约/报错对照/Muse 流程：识别 → 列字段给 jian 核对含客户归属 → 点头才调 add-device，绝不凭照片直接入库） |
| `docs-api/oms-service-order-skill/scripts/oms-device.mjs` | 新 CLI：`add-device`（读 JSON 输出服务端返回）、`find-device --serial <SN>`（查重/查询） |

## 五、测试服验证（六项）

1. 带 devices:create 令牌新增测试设备（客户选测试服已有、序列号用明显测试值）→ 成功且能在设备清单查到。
2. 同序列号再新增一次 → 服务端拦下（记录报错原文）。
3. orders:read 令牌调新增端点 → 403。
4. 客户 id 不存在 → 服务端报错原文。
5. 型号未命中 catalog → 成功但后台起归一化任务（返回 modelNormalizationJob）；型号命中 catalog → 自动归一化。
6. 收尾：测试设备能删则删、不能删注明留痕；测试令牌吊销；正式服未动。

---

*文档版本：v1（2026-12-10）｜只读调研，未改代码*
