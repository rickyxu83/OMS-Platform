# ERP 整合里程碑 1：客户镜像 + 按需绑定 + ERP 只读速查 spec（v2，徐拍板采 AGY 方案）

> **修订 2026-12-23（徐拍板）**：库存速查 tab 与 `erp_raw_inventory` 采集同步已下线——公司没有设备库存，ERP 库存表实为料号主档+公司资产，对 OMS 无用。镜像表保留不删（含历史 21k 行），健康灯不再报它；本文 §1/§4/§5/§7/§11 中库存相关内容作废，仅作历史参考。

- 状态：**v2 待徐过目**（v1 为"全量灌入 + ERP 覆盖"方案，已按徐 2026-12-21 拍板改为 AGY 的「镜像表 + 按需绑定」；过目后才开发）
- 分支：`feat/erp-integration`（worktree `~/projects/oms-erp`）
- 日期：2026-12-21（v2 修订）
- 环境红线：**只连 ERP 测试库 VM121（172.18.8.28，Oracle9i）**；禁止任何生产 ERP 连接；凭据走环境变量不入代码/日志；**VM 快照打完前不改 VM120/121 任何配置**（代码开发不受限）。

## 1. 方案核心（徐拍板，替代 v1）

1. **客户全量镜像，不全量灌入**：ERP `CUS_CUS_MAS` 全部 ~890 家镜像到 OMS 库内 `erp_raw_customers`；OMS `customers` 主列表**只绑定真正有业务往来的客户**（现有 91 家活跃运维客户优先），**不把 890 家灌进主列表**（避免工程师填单下拉、客户统计、巡检/月报被无运维服务的历史交易客户淹没）。
2. **瘦 JDBC 采集器 + 库内原始镜像层**：Java 采集器只做「连 Oracle → GBK 解码 → 原样写 `erp_raw_*`」，**不含任何业务判断**；对齐、绑定、查询、报表全部在 OMS Node/MariaDB 侧完成——以后新需求永远不用再动脆弱的 Oracle9i 连接层。
3. **只读查询（库存/采购/出货）提前到 M1**：不只同步客户名——接通 ERP 采购/库存/出货 + OMS 现有 `mr` 与手机端，是整合最立竿见影的回报。

## 2. 范围与非目标

**M1 做**：
- `erp_raw_customers` 全量镜像（~890 家，含原始快照可重放）
- 现有 OMS 客户（91 家）按需绑定 `erp_customer_no`：首次对齐 + 人工确认清单
- ERP 只读速查页（桌面+手机）：查客户 / 查库存 / 查采购（在途与历史价）/ 查出货
- 同步运行健康灯（借鉴 tech-intel 源健康灯）；总开关可关

**不做**：
- 不回写 ERP（只读为源）；不碰 CSV 客服等废弃模块
- 不删 OMS 已有客户；**不改写 service_orders / mr_orders 已落盘的历史客户名快照**
- 不做 MR 关联采购单状态、出货 SN 回流设备、经营报表联动（P2/P3，镜像层已为其打底）
- 不做任何 ERP 账务回写（P4 另立项评审）

## 3. 技术连接约束（2026-12-21 联调实测修订定稿）

- Oracle9i 走 **JDBC（ojdbc8 + JDK17）**，实测连接参数：
  - `ERP_JDBC_URL=jdbc:oracle:thin:@172.18.8.28:1521:ORCL`（SID=**ORCL**，不是 NBDB）
  - 业务角色 **DEFROLE**（不是 COMUSR）：每次建连后 `SET ROLE DEFROLE`（重连也要重新执行）
  - JVM 必须加 **`-Duser.timezone=GMT+08:00`**（否则 ORA-01882 timezone region not found）
  - 业务表需加 schema 前缀 **`STARK.`**（如 `STARK.CUS_CUS_MAS`；无同义词）
- **字符集实测修订**：JDBC 层 **`rs.getString()` 直接返回正确中文**（驱动按数据库字符集自动转 Unicode；`getBytes()+GBK` 反而乱码——GBK 字节解码是非 JDBC 直连工具的要求，JDBC 不需要）。抽样验证生僻字/繁体/全角括号正常。
- 凭据走环境变量：`ERP_DB_USER` / `ERP_DB_PASSWORD` / `ERP_DB_ROLE`；未配齐且开关打开时采集器拒绝启动（env 门禁）。
- MariaDB 连接串由采集器自动附加 `useAffectedRows=true`（否则 ON DUPLICATE 无变化也计 changed，统计失真）；uber-jar 需 shade `ServicesResourceTransformer` + 显式 `Class.forName` 注册双驱动。

### 架构

```
VM121 Oracle9i（只读账号 + SET ROLE）
   │ JDBC（ojdbc8 / JDK17 / GBK 解码）
   ▼
erp-collector（极瘦 Java sidecar，独立容器，~256MB，总开关）
   │ 定时全量拉取 → 原样写镜像表（含 row_hash / last_synced_at），零业务判断
   ▼
OMS MariaDB：erp_raw_customers / erp_raw_inventory / erp_raw_purchase / erp_raw_shipment
   │ 纯 SQL / Node：对齐绑定、只读查询、健康灯（可重放、零 Oracle 压力）
   ▼
OMS 业务模块：customers（绑定）/ mr / report / ERP 速查页（桌面+手机）
```

- 采集器**直写 OMS MariaDB 镜像表**（不经业务 API）；故障彻底隔离：Oracle/IPsec 断了 OMS 照常查镜像缓存。
- `ERP_SYNC_ENABLED=false` 时采集器容器不启动，OMS 既有功能 100% 不受影响。

## 4. 数据模型变更（ensure* 惰性迁移）

| 对象 | 变更 |
|---|---|
| `erp_raw_customers`（新表） | ERP 客户全量镜像：`cus_no` 主键、全部业务原始列（DESCRIBE 后定）、`row_hash CHAR(64)`（变更检测）、`last_synced_at`；保留原始快照随时重放/改规则不用重拉 Oracle |
| `erp_raw_inventory` / `erp_raw_purchase` / `erp_raw_shipment`（新表） | 库存/采购/出货镜像，结构按测试库实列定（§11 待确认）；同样带 row_hash / last_synced_at |
| `customers` | 加 `erp_customer_no VARCHAR(32) NULL` + 唯一索引；加 `erp_synced_at DATETIME NULL`。**仅绑定时写入，不同步灌入** |
| `erp_customer_align`（新表） | 首次对齐人工确认清单：erp_customer_no、erp_name、候选 oms_customer_id、match_type（exact/fuzzy/none）、评分、状态（pending/confirmed/rejected）、确认人/时间 |
| `erp_sync_runs`（新表） | 每表每次运行一行：table_name、run_at、mode（full）、fetched、changed、errors、耗时、错误摘要 → 页面健康灯数据源 |

## 5. 同步策略（不假设有 UPDATE_DATE）

老 ERP 很多表只有建档日期 `KEYIN_DATE`、修改不更新时间戳——**不用不可靠的增量游标**，数据量小直接全量：

| 表 | 频率 | 方式 |
|---|---|---|
| `erp_raw_customers` | 每 15 分钟（可配） | 全量拉取 + `row_hash` 对比写变更；890 行秒级完成 |
| `erp_raw_inventory` | 每 15 分钟（可配） | 全量覆盖 + row_hash（库存是即时状态，直接覆盖最稳） |
| `erp_raw_purchase` / `erp_raw_shipment` | 每 30~60 分钟（可配） | 近 N 个月窗口全量 + row_hash（窗口大小按行数核实后定，§11） |

- **幂等可重放**：同一份 Oracle 数据重跑结果一致；row_hash 不变不写库（减少无效 IO）。
- **重试**：连接失败指数退避 3 次（1m/5m/15m）；单表失败不影响其他表；连续失败/超时未更新在速查页与绑定页**显式黄/红灯**（含"数据截至 X"时间戳），绝不静默显示过时库存误导报货。

## 6. 首次对齐与按需绑定规则

**首次对齐（仅针对 OMS 现有 91 家客户）**：
1. **L1 精确（自动）**：OMS `name_key` 与镜像客户名归一化完全一致且双方唯一 → 自动绑定 `erp_customer_no`。
2. **L2 模糊（人工）**：归一化包含 / 去公司后缀 / 编辑距离近似 → 进 `erp_customer_align` 清单（含双方名称、地址、电话对照与评分），**不自动绑定**。
3. **重名保护**：两个 ERP 编号归一化后重名、或绑定会撞 `uk_customers_name_key` → 挂起进人工清单，**不报错中断整批**。
4. rejected 组合永久跳过。

**按需引入（新业务客户）**：工程师/业务在 OMS 需要某个 ERP 客户时，从镜像表检索 → 「引入为 OMS 客户」按钮才插入 `customers` 并绑定（code 自动编号）；主列表永远只有真实业务客户。

**绑定后的数据口径（v2 修订，替代 v1 的 ERP 覆盖）**：
- 绑定只做映射，**OMS 字段不被自动覆盖**（name/地址/电话等保持 OMS 现值）。
- 客户详情抽屉新增「**ERP 档案对照**」区块：并排展示 ERP 侧名称/地址/电话/业务员/最近出货摘要，与 OMS 字段对照；如需以 ERP 为准改名/改地址，走人工确认动作（写审计日志）。
- ERP 客户改名/停用在对照区块与站内徽章提示，不自动改 OMS。

## 7. ERP 只读速查页（M1 提前交付，桌面+手机）

四个查询入口（全部只读镜像表，带权限控制）：

| 查询 | 内容 | 典型场景 |
|---|---|---|
| 查客户 | 全量 890 家检索（名称/编号/地址/电话），支持「引入为 OMS 客户」 | 新业务客户核对与引入 |
| 查库存 | 料号/品名模糊查，现库存量、库位、数据截至时间 | 客户现场/微信沟通时手机查有没有货；工程换件前查备件 |
| 查采购 | 在途采购单（料号、数量、预计到货）、历史采购价 | MR 报价参考上次采购价；跟踪到货 |
| 查出货 | 按客户/料号查历史出货（日期、数量、单价） | 上次卖多少钱、什么时候出过货 |

- 每页显式「数据截至 X · 健康灯」（来自 erp_sync_runs）；黄/红灯时顶部横幅提示数据可能过时。
- 手机端复用 OMS 移动端抽屉/卡片体系；查询权限走现有角色（工程师/业务/内勤可读，行政只读同现有约定）。

## 8. 开关与回滚

- `ERP_SYNC_ENABLED`（默认 `false`）总开关：关闭时采集器不启动、速查页显示"未启用"、绑定写入拒绝。
- 回滚：关开关即停；错误绑定可在对齐界面解绑重对齐；不删 OMS 客户；镜像表与新增列保留（可重放）。
- 运行日志保留 90 天定时清理。

## 9. 界面（OMS 管理端）

- 客户列表：`erp_customer_no` 绑定标记（仅已绑定客户显示）。
- 「ERP 客户对齐」抽屉：待确认清单 + 确认/拒绝/改选/标记引入。
- 客户详情：「ERP 档案对照」区块。
- 「ERP 速查」新页面：四个查询 tab + 数据截至与健康灯。

## 10. 验收与测试

- 全部在 **rn 测试服 + VM121 测试库**验证；正式服开启须只读账号 + IPsec 就绪并经徐单独批准。
- 用例：全量镜像首跑（~890 家、GBK 生僻字/繁体/全角抽样）、row_hash 变更检测（改名能捕获）、重跑幂等零写入、91 家 L1/L2 对齐与人工清单、重名挂起不中断、按需引入、四个速查页（含手机端）、断 Oracle 后缓存可查+健康灯变红、开关关闭零写入零影响。
- 性能：客户全量镜像 < 1 分钟；速查页查询 < 500ms。

## 11. 联调已核实项（2026-12-21 只读测试库实测）

**连接与首跑**：客户全量镜像 **876 行 ~0.9 秒**，幂等重跑 **changed=0**；库存镜像（JOIN 料号主档带品名）**21078 行首跑 25 秒**，中文品名正常、JSON_EXTRACT 可查。

**真实表定位**（schema 均 STARK）：

| 业务 | 表 | 关键列 |
|---|---|---|
| 客户 | `CUS_CUS_MAS`（876 行在用） | `CUS_NBR` 编号、`CUS_FN` 全称、`CUS_SN` 简称、`CUS_ADD1/2` 地址、`CUS_CONN` 联系人、`CUS_TEL1/2` 电话、`CUS_TAXNO` 税号、`CUS_STATUS` 状态、`KEYIN_DATE`、`CREATE_DATE`、`MEMO` 备注（共 37 列） |
| 库存 | `INV_ITM_DTL` + `INV_ITM_MAS`（料号主档） | 明细：`INV_ITEM_NBR` 料号、`INV_WHS_NBR` 仓库、`INV_QTY` 库存、`INV_ALLOCATE` 已分配；主档：`INV_ITEM_DESC` 品名、`INV_ITEM_SPEC` 规格、`INV_UNIT`、`INV_LAST_PRICE` 最近采购价、`INV_LAST_PUR`/`INV_LAST_SHP` 最近采购/出货日 |
| 采购 | `PUR_ORD_MAS` + `PUR_ORD_DTL` | 采购订单主/明细 |
| 出货 | `INV_NOT_MAS` + `INV_NOT_DTL`（出货/退货通知单） | 主表：`NOT_NBR` 单号、`CUS_NBR` 客户、`SEND_FN` 送货客户名、`SEND_ADDRESS` 送货地址、`NOT_CONN`/`NOT_TEL`、`RMA_NO`、`KEYIN_DATE` |

**采集器配置**：`ERP_TABLES` 支持 `source`（整表）或 `sourceSql`（只读 SELECT，库存用于 JOIN 带品名）；`pk` 多列逗号分隔。

## 12. 待确认项（剩余，不阻塞开发）

1. 采购/出货明细行数与历史量级（决定镜像窗口与频率）——开发采购/出货镜像时实测。
2. `CUS_STATUS` 状态值口径（"1"=在用？其余值含义）——对齐时按在用过滤。
3. 业务员映射：客户表 `CUS_OWNER` 为法定代表人非业务员；业务员在 `EMPNO`/`KEYIN_EMPNO` 或销售表，M1 只做对照展示不做映射。
4. 出货单是否含设备型号/SN（P2 设备回流预留，M1 不做）。

## 13. 与后续阶段衔接（镜像层已打底，不在 M1 做）

- P2：MR 关联 ERP 采购/出货状态；出货 SN 一键转入 devices。
- P3：`erp_raw_*` 汇总数据集接入 OMS report 智能报表（客户产值 vs 运维投入、续保商机、高频故障件）。
- P4：财务回写另立项评审，程序绝不自动改 Oracle 账表。
