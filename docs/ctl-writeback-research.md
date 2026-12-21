# ERP CONTROL-NO（CTL）场景调研：回写可行性评估（只读测试库 172.18.8.28）

- 日期：2026-12-21
- 范围：只读调研，未写任何数据；凭据走 VM120 采集器 env（未落盘新副本）
- 徐的场景：现流程 ERP Forms「CONTROL-NO 输入」先生成 CTL_NO（如 NFA2600085），再到 OMS MR 手工填 ctrl_no。徐想法：**流程反转——OMS 先填单，最后写入 ERP 生成 ctrl 号**。

## 1. CTL 主表与关联表（实测定稿）

**主表 `STARK.COM_CTL`**（33 列），与 Forms 截图字段对应：

| Forms 字段 | COM_CTL 列 | 备注 |
|---|---|---|
| CONTROL-NO | `CTLNO` VARCHAR2(10)，**主键 PK_CTL** | 编号规则见 §2 |
| 业务员 | `SALES` VARCHAR2(6) | 外键 FK_SALES → **COM_SEC**（员工表），非空 NN_SALES |
| 打单人员 | `EMPNO` VARCHAR2(6) | 外键 FK_EMPNO → COM_SEC，非空 NN_EMPNO |
| 部门别 | `ZONE` VARCHAR2(4) | 外键 FK_ZONE1 → COM_ZON（**DISABLED**） |
| 案别(J/N/F/A/B/M) | `CURRENCY` VARCHAR2(1) | **列名误导：存的是案别不是币别**，非空 NN_CURRENCY |
| 客户代号 | `CUS_ID` VARCHAR2(10) | 关联 CUS_CUS_MAS.CUS_NBR |
| 客户（名） | `CUST` VARCHAR2(100) | 非空 NN_CUST；样本存简称（如"复盛"） |
| 案名 | `PROJECT_DESC` VARCHAR2(100) / `DES` VARCHAR2(1000) | 案名/详细说明 |
| 合约编号 | `CONTRACT_NBR` VARCHAR2(25) | 关联见 COM_CTL_CONTRACT |
| 单据状态 | `CTL_VALIDATE` VARCHAR2(1) | 样本 1=有效、2=停用 |
| 案分类 | `CTL_TYPE` VARCHAR2(2) | 样本 "1" |
| 客户订单号码 | `ORI_CUS_ORD` VARCHAR2(30) | = OMS MR 客户 P/O |
| 人民币金额 | `AMT` NUMBER(10) | |
| 币别汇率/外币金额 | `CUS_CURRENCY`(3) / `CUR_RATE` / `FOREIGN_AMT` | 真正币别在这里（如 RMB/USD） |
| 收款条件/收款说明 | `PUR_PAYTERM` VARCHAR2(3) / `PAYTERM_DESC` VARCHAR2(300) | 代码+自由文本 |
| 预计收款日 | `EXP_RECDATE` DATE | |
| AR 状况分类 | `AR_CLASS` VARCHAR2(3) | 字典 COM_CTL_AR |
| PHASE | `CTL_PHASE` VARCHAR2(2) | |
| 结案型态 | `CLOSE_TYPE` VARCHAR2(1) | 另有 CLOSE_DATE/CLOSE_AMT |
| 发票日期/金额 | `IVO_DATE` / `IVO_AMT` | |
| 收款金额/最近收款 | `RECEIVED_AMT` / `RECENTLY_AMT` | 后续收款流程回写 |
| 合约起迄 | `COM_BEG_DATE` / `COM_END_DATE` | |
| 建档/修改 | `INDATE` / `UPDATEDATE` | |

**关联表**：
- `COM_CTL_CONTRACT`（CONTRACT_NBR ↔ CTLNO，PK_NO 序号）：**仅有关联合约时才需写**。
- `COM_CTL_AR`：AR 分类**字典表**（A=有预计收款日、B=分期付款案），非关联表。
- `COM_CTL_AUDIT`：审计表，由触发器自动写入（见 §3）。
- 收款/发票后续流程另有表（本期不动）。

## 2. 编号规则与取号（并发风险重点）

**构成**：`CTLNO = 案别(1 字母) + 部门(2 字母) + 年份(2 位) + 流水(5 位)`
- 实证：NFA2600085 = N（案别）+ FA（部门）+ 26（2026）+ 00085。
- 前缀分布验证：N/FA、N/BA、N/GA、F/BA、J/FA、T/88 等，前缀字母与 CURRENCY 列值一一对应 ✓。
- 按年重置：NFA25xxx 与 NFA26xxx 并存。

**取号机制**：**未发现 sequence 或计数表**——COM_CTL_PAR（签核文件表）、COM_CTL_PRGFIX（MIS 程序申请单）、COM_ZON.CTLNO（部门表计数列，但测试库无有效部门行）均不是可用取号器。推定 **Forms 应用层 `MAX(CTLNO)+1`** 取号。
- **并发风险**：MAX+1 并发取号会重号；**PK_CTL 主键兜底**（重号插入报主键冲突）。
- 回写必须做：**取号+插入同一事务，主键冲突自动重试**（内部系统并发低，可接受）；不得裸 MAX+1 无重试。

## 3. 触发器、约束、校验归属

- `T_COM_CTL_AUDIT`（AFTER INSERT/UPDATE/DELETE 每行，ENABLED）：**回写会自动产生 ERP 侧审计记录**（好事，不用自己写审计表）。
- `T_COM_CTL_AMT_UPD`（BEFORE UPDATE，ENABLED）：金额更新联动逻辑；**仅 INSERT 不触发**。
- 约束：PK_CTL 主键；NN_CURRENCY/NN_CUST/NN_EMPNO/NN_SALES 非空；FK_EMPNO/FK_SALES ENABLED（员工必须存在于 COM_SEC）；FK_ZONE1 DISABLED。
- **未发现任何 CTL 相关 PACKAGE/PROCEDURE/FUNCTION** → **Forms 校验逻辑（必填组合、字典下拉、状态机）全在应用层，库里看不到**。这是回写最大风险：校验规则只能靠 Forms 截图/实测反推，回写数据若不符合 Forms 口径，ERP 界面可能显示异常但不报错。

## 4. 必填字段与字典来源

**数据库级必填**：案别（CURRENCY）、客户名（CUST）、打单人员（EMPNO）、业务员（SALES）、主键 CTLNO。
**Forms 级必填（截图）**：另含部门、案名、案分类、币别、金额、收款条件等（应用层，需实测确认）。

| 字段 | 字典来源 | 补齐方式 |
|---|---|---|
| 业务员 SALES | COM_SEC（EMPNO/ENAME/STATUS） | OMS 用户 ↔ ERP 工号映射表（缺口，需新建映射） |
| 打单人员 EMPNO | COM_SEC | 同上（当前操作人） |
| 部门 ZONE | COM_ZON（测试库无有效行；生产有） | 业务员部门映射（COM_SEC.EDEP_NO 是 5 位部门号，ZONE 是 4 位区码，**需单独映射表**） |
| 案别 CURRENCY | Forms 下拉 J/N/F/A/B/M | MR 项目分类映射或用户选 |
| 案分类 CTL_TYPE | Forms 下拉（样本 "1"） | 同上 |
| AR 分类 AR_CLASS | COM_CTL_AR（A/B 字典） | 按收款条件默认 A |
| 收款条件 PUR_PAYTERM | 未发现字典表（Forms 硬编码+自由文本） | MR payment_terms 映射 + payment_other 入 PAYTERM_DESC |
| 结案型态/PHASE | Forms 下拉 | 新单默认空 |

## 5. OMS MR ↔ CTL 字段映射与缺口

| OMS mr_orders | COM_CTL | 说明 |
|---|---|---|
| `ctrl_no` | CTLNO | 反转后 ERP 生成回写 |
| `customer_id` → `customers.erp_customer_no` | CUS_ID | **M1 绑定正好用上**：已绑定客户才能回写 |
| `customer_name` | CUST | ERP 存简称，建议用镜像 CUS_SN |
| `sales_owner_id` | SALES | 需用户↔工号映射（缺口①） |
| 当前操作人 | EMPNO | 同上映射 |
| —（部门） | ZONE | 需部门映射（缺口②） |
| `case_category` | CURRENCY（案别）/CTL_TYPE（案分类） | 需字典映射（缺口③） |
| `customer_po` | ORI_CUS_ORD | 直接 |
| `total_excluding_tax` | AMT | 直接（未税人民币） |
| `payment_terms` + `payment_other` | PUR_PAYTERM + PAYTERM_DESC | 代码映射+自由文本 |
| `contract_no` | CONTRACT_NBR + COM_CTL_CONTRACT | 有合约时连带写关联表 |
| 案名（MR 无独立字段） | PROJECT_DESC/DES | 用「客户简称+品项/工单主题」生成 |
| —（结案/收款/发票） | CLOSE_*/RECEIVED_*/IVO_* | 新单不写，后续 ERP 流程处理 |
| 默认值 | CTL_VALIDATE='1'、INDATE=当天、CUS_CURRENCY='RMB'、CUR_RATE=1 | 新单默认 |

**缺口清单**：①用户↔ERP 工号映射表；②部门区码映射；③项目分类→案别/案分类字典映射；④案名生成规则确认（徐定）。

## 6. 回写方案评估

**写入范围**：`INSERT COM_CTL`（单表）+ 有合约时 `INSERT COM_CTL_CONTRACT`。无需写 AR/收款/发票表（后续 ERP 流程）。审计由触发器自动完成。

**事务与回滚**：单事务写入两表，失败整体回滚；已提交后发现错误**不物理删除**（有审计），走 Forms 作废流程（CTL_VALIDATE 状态口径需徐/内勤确认）。

**幂等**：OMS 侧 MR 状态机（未回写/回写中/已回写 + ctrl_no 回写后锁定）；回写前检查 mr_orders.ctrl_no 已有值则拒绝重复；ERP 侧无主从防重约束，靠 OMS 状态机 + 操作审计。

**风险清单**：
1. **Forms 应用层校验不可见**（最大风险）：字典/必填/状态机口径只能实测反推；缓解：先在测试库回写样例并用 Forms 打开验证显示正常。
2. 取号并发：主键冲突重试机制必须实现。
3. 测试库↔生产结构/字典差异：上线前需生产只读复核（只读账号+IPsec 就绪后）。
4. 写错数据进入生产账务链：回写属"写生产 ERP"，**必须徐单独批准 + 灰度（先单业务员/单部门试点）**。
5. 中文写入：JDBC setString 驱动自动处理（已实测读取侧正常，写入侧同样由驱动负责）。
6. 角色权限：当前测试账号只读够用；**回写需要写权限账号**（另配，最小授权仅 COM_CTL/COM_CTL_CONTRACT 两表 INSERT）。

## 7. 只读版（强烈推荐先行）：OMS 建 MR 选 CTL 号自动带入

**做法**：
- 镜像 `STARK.COM_CTL` → `erp_raw_ctl`（新增镜像表，复用现有采集器，pk=CTLNO，15 分钟全量+row_hash）。
- OMS MR 建单/编辑时，ctrl_no 字段改为**可搜索选择器**：输入编号/客户名检索镜像，选中后自动带入：客户（CUS_ID→绑定客户）、客户 P/O（ORI_CUS_ORD）、金额（AMT）、收款条件（PUR_PAYTERM/PAYTERM_DESC）、案别/案分类、合约编号。
- 价值：现流程不变（ERP 先建 CTL），但 MR **不用手抄编号和字段**，选号即带入，杜绝抄错；零写 ERP 风险。
- 工作量：镜像配置 1 条 + MR 选择器组件 + 字段带入映射，约 1 天。

**对比结论**：
| 方案 | 价值 | 风险 | 工作量 |
|---|---|---|---|
| 只读版（选号带入） | 消除手抄、字段自动带出 | **零**（不写 ERP） | ~1 天 |
| 回写版（OMS 生成 CTL） | 流程反转少开一次 Forms | 中（Forms 校验不可见/写生产/取号并发） | 3~5 天 + 试点灰度 |

**建议**：先做只读版（本周可用），回写版按本报告 §6 补齐三个映射表后在测试库试点，徐验收后再评生产。
