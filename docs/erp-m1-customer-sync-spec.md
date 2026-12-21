# ERP 整合里程碑 1：客户主数据同步 spec（ERP → OMS 单向）

- 状态：**待徐过目**（过目后才开发）
- 分支：`feat/erp-integration`（worktree `~/projects/oms-erp`）
- 日期：2026-12-21
- 环境红线：**只连 ERP 测试库 VM121（172.18.8.28，Oracle9i）**；禁止任何生产 ERP 连接；账号密码走环境变量，不入代码/日志。

## 1. 背景与目标

ERP 客户主数据 `CUS_CUS_MAS` 约 890 家在用客户，OMS 已有自己的客户库（customers 表，含工单/设备关联）。目标：客户主数据以 ERP 为准单向同步到 OMS，OMS 侧通过 `erp_customer_no` 建立映射，为后续里程碑（设备/工单/合同整合）打底。

## 2. 范围与非目标

**做**：
- 首次全量对齐（已有 OMS 客户 ↔ ERP 客户）+ 人工确认清单
- 增量定时同步（新增/变更客户 ERP → OMS）
- 同步日志与运行状态可见；功能开关可整体关闭

**不做（非目标）**：
- 不回写 ERP（单向只读源）
- 不碰已废弃的 CSV 客户服务模块
- 不同步联系人子表到 ERP 结构（OMS 自有 customer_contacts 保持现状）
- 不删 OMS 已有客户（包括 ERP 里没有的）
- 不做设备/工单/合同（后续里程碑）

## 3. 技术连接约束（调研已确认）

- Oracle9i 只能走 **JDBC（ojdbc8 + JDK17）**；python-oracledb / Instant Client Thin 均不可行。
- VARCHAR 字段需按 **GBK 解码字节**（中文不乱码的关键）。
- 账号登录后需 **SET ROLE** 启用业务角色才能读业务表。
- 凭据走环境变量：`ERP_JDBC_URL` / `ERP_DB_USER` / `ERP_DB_PASSWORD` / `ERP_DB_ROLE`；未配齐且开关打开时同步服务拒绝启动（env 门禁，与 OMS 现有约定一致）。

### 架构：独立同步 sidecar + OMS 内部 API

```
VM121 Oracle9i ──JDBC(ojdbc8/JDK17, GBK)──> erp-sync sidecar（Java，独立容器）
                                                │  定时拉取 / 增量游标 / 重试
                                                ▼  HTTP（内网，内部令牌）
                                     OMS backend /internal/erp/customers/*
                                                │  映射 / 幂等 upsert / 对齐清单 / 日志
                                                ▼
                                          OMS MySQL
```

- **erp-sync sidecar（Java）**：只做读 Oracle、解码、增量拉取、调内部 API；不含业务映射规则（规则集中 OMS 侧，便于维护）。
- **OMS backend**：新增 `erp-integration` 模块，承载内部写入 API、对齐确认界面 API、同步日志、开关。
- sidecar 部署进 docker-compose（模式同 device-catalog 的 browser sidecar）；`ERP_SYNC_ENABLED=false` 时不启动。

## 4. 数据模型变更（ensure* 惰性迁移）

| 对象 | 变更 |
|---|---|
| `customers` | 加 `erp_customer_no VARCHAR(32) NULL` + 唯一索引 `uk_customers_erp_no`；加 `erp_synced_at DATETIME NULL` |
| 新表 `erp_customer_align` | 对齐确认清单：id、erp_customer_no、erp_name、erp_keyin_date、候选 oms_customer_id、match_type（exact/fuzzy/none）、候选评分、状态（pending/confirmed/rejected）、确认人、确认时间、created_at |
| 新表 `erp_customer_sync_log` | 每次运行一行：id、run_at、mode（full/incr）、fetched、created、updated、skipped、conflicts、errors、cursor_before/after、耗时 ms、错误摘要 |
| 新表 `erp_sync_state` | 单例行：增量游标（last_keyin_date）、最近全量时间、最近成功时间 |

## 5. 字段映射（ERP 列名以开发首日 DESCRIBE 测试库核实为准）

| ERP（预期列） | OMS | 规则 |
|---|---|---|
| `CUS_NO` 客户编号 | `erp_customer_no` | 映射键，唯一 |
| `CUS_NAME` 客户全称 | `name` + `name_key` | name_key 走 OMS 现有归一化 |
| 地址类列 | `address` | GBK 解码后 trim |
| 电话类列 | `contact_phone` | 仅文本，不做格式强校验 |
| 联系人类列 | `contact_name` | 仅主联系人字段，不写 customer_contacts 子表 |
| 业务员列 | `salesperson` | 文本映射；映射不上留空并进待确认清单（见 §9 待确认） |
| `KEYIN_DATE` | 增量游标 | 不同步到客户字段 |
| 状态/停用列 | 过滤条件 | 仅在用客户进入同步（口径待核实，见 §9） |
| 其余 ERP 列 | 不落库 | 需要时后续补 |

**OMS 独有字段绝不动**：`level`、地图坐标/POI、`sales_delivery_address`、`code`（OMS 自动编号）、`remark`、联系人子表。

## 6. 首次对齐规则（全量 + 人工确认清单）

1. **L1 精确匹配（自动）**：`name_key` 与 ERP 客户名归一化后完全一致，且双方均唯一 → 自动绑定 `erp_customer_no`，不写确认清单。
2. **L2 模糊匹配（人工确认）**：归一化包含 / 去公司后缀（"有限公司""股份有限公司"等）/ 编辑距离近似 → 写入 `erp_customer_align`（match_type=fuzzy，含候选与评分），**不自动绑定**；界面确认后才绑定。
3. **无匹配**：作为新客户写入 OMS（`erp_customer_no` 直接绑定，`code` 自动编号），记 sync_log created。
4. **一对多/多对一**：同一名称对应多个 ERP 编号、或一个 ERP 编号对应多个 OMS 候选 → 一律进人工清单，不自动。
5. 已被确认 rejected 的组合永久跳过（不再出现在清单）。

## 7. 冲突规则（以 ERP 为准，但防清场）

- 已绑定客户的 `name`/`address`/`contact_phone`/`contact_name` 与 ERP 不一致时：**以 ERP 为准覆盖**，记 sync_log updated。
- **ERP 字段为空时不覆盖 OMS 非空值**（防止 ERP 缺数据把 OMS 清空）。
- OMS 侧手工改过这些字段也会被下次同步覆盖——界面上对已绑定客户这些字段显示"ERP 同步"来源标记（只读提示）。

## 8. 增量策略、幂等与重试

- **定时**：每 15 分钟（`ERP_SYNC_INTERVAL_MINUTES` 可配）按 `KEYIN_DATE > 游标` 拉增量；**每日 03:30 全量兜底**防漏（游标只增不减）。
- **幂等**：以 `erp_customer_no` 唯一键 upsert；同一批重跑结果一致；运行中崩溃重跑安全。
- **游标推进条件**：整批成功才推进游标；部分失败记错误明细，游标停在失败前，下轮重试。
- **重试**：网络/连接失败指数退避最多 3 次（1m/5m/15m）；连续失败在同步日志标红，不发邮件轰炸（M2 再接通知）。
- **同步与对齐解耦**：增量同步只处理已绑定与新客户；未确认的对齐清单项不参与自动更新。

## 9. 开关与回滚

- `ERP_SYNC_ENABLED`（默认 `false`）：总开关，关闭时 sidecar 不启动、内部 API 拒绝写入（403）。
- **回滚**：关开关即全部停止；错误绑定可在对齐界面解绑后重对齐；不删任何 OMS 已有客户；DB 新增列/表保留不删（惰性迁移惯例）。
- 同步日志保留最近 90 天（定时清理）。

## 10. 界面（OMS 管理端）

- 客户列表：`erp_customer_no` 列 + "ERP 同步"来源标记。
- 新页面/抽屉「ERP 客户对齐」：待确认清单（ERP 名 ↔ OMS 候选名、评分、双方地址电话对照），操作：确认绑定 / 拒绝 / 改选其他 OMS 客户 / 标记为新客户。
- 同步状态卡：最近运行时间、最近全量/增量结果、错误摘要、开关状态。

## 11. 验收与测试

- 全部在 **rn 测试服 + VM121 测试库**验证；正式服开启前徐单独批准。
- 用例：全量首跑（对齐清单数量合理）、L1 自动绑定准确、模糊清单确认/拒绝、增量新增客户、增量改名覆盖、ERP 空字段不覆盖、幂等重跑、断网重试、开关关闭后零写入。
- 性能：890 家全量 < 1 分钟；增量秒级。

## 12. 待确认项（开发首日核实，不阻塞 spec 过目）

1. `CUS_CUS_MAS` 实际列清单（DESCRIBE + 采样 2 行，只读测试库）——映射表按实列修订。
2. 在用/停用状态列与口径（哪些状态值算"在用"）。
3. 业务员字段形式（工号还是姓名）→ `salesperson` 映射规则。
4. 增量是否只需 `KEYIN_DATE`（修改是否回写该字段；如有独立 UPDATE_DATE 则改用之）。
5. 同步频率 15 分钟是否满足业务；全量兜底时间 03:30 是否避开 ERP 批处理窗口。
