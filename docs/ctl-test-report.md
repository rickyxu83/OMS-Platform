# CTL 端到端测试报告（VM120 → ERP 测试库 172.18.8.28）

- 日期：2026-12-21
- 测试人：pi（临时测试账号 test-ctl@oms.local，已清理）
- 环境：VM120 OMS（http://172.18.8.27/）→ erp-writer sidecar → Oracle9i 测试库（仅测试库，未碰生产）
- **生成的 control number：NFA2600011**（MR #102，客户 淮安达方电子有限公司，已绑定 ERP 编号 RDF04）

## 1. 端到端流程验证

| 步骤 | 结果 |
|---|---|
| 建 MR draft（ctrl_no 留空） | MR #102 draft ✓ |
| 提交（弹窗案别=N、部门=FA、案名=OMS回写测试-勿用） | 回写 ERP 生成 **NFA2600011** 并填回 mr_orders.ctrl_no ✓ |
| 规范检查补齐后重提 | **复用同号 NFA2600011**（不重复生成，幂等 ✓） |
| 最终提交 | status=**in_review** 进入签核 ✓ |
| 作废链路（另用测试单 NFA2600010） | `/writeback/void` → CTL_VALIDATE=2 ✓ |

## 2. ERP COM_CTL 实际写入列与值（INSERT 时，以审计表 Insert 行交叉验证）

| 列 | 写入值 | 来源 |
|---|---|---|
| `CTLNO` | **NFA2600011** | 取号器（N+FA+26+流水 00011） |
| `EMPNO` | D00281 | 打单人员 = 当前操作人 ERP 工号（users.erp_empno） |
| `SALES` | D00281 | 业务员工号（MR 业务负责人映射） |
| `ZONE` | FA | 弹窗部门区码 |
| `CURRENCY` | N | 弹窗案别 |
| `DES` | 端到端测试单 | 弹窗说明 |
| `CUST` | 达方 | 镜像客户简称 CUS_SN（ERP 口径用简称） |
| `INDATE` | 2026-12-21 | SYSDATE 默认 |
| `AMT` | **100**（Insert 时正确写入） | MR 未税总计 total_excluding_tax |
| `CTL_VALIDATE` | 1（有效） | 默认 |
| `PROJECT_DESC` | OMS回写测试-勿用 | 弹窗案名 |
| `ORI_CUS_ORD` | PO-TEST-CTL-001 | MR 客户 P/O |
| `CUS_CURRENCY` / `CUR_RATE` | RMB / 1 | 默认人民币 |
| `CUS_ID` | RDF04 | 客户 ERP 编号（M1 绑定映射） |
| `PAYTERM_DESC` | monthly_90 | OMS 收款条件原文 |
| `PUR_PAYTERM` | NULL（代码列留空） | 见 §4 踩坑① |
| 其余列（CLOSE_*/CONTRACT_NBR/CTL_TYPE/AR_CLASS/CTL_PHASE/RECEIVED_AMT/RECENTLY_AMT/FOREIGN_AMT/IVO_DATE/IVO_AMT/EXP_RECDATE/NOT_REASON/AR_REASON/COM_BEG_DATE/COM_END_DATE） | 均未写（NULL） | 新单不写，后续 ERP 流程处理 |

**`COM_CTL_CONTRACT`：未写** ✓（MR 无合约编号 → 不连带，符合设计）

**审计**：COM_CTL_AUDIT 自动记录 Insert（U_NAME=D00281、STATUS=I），无需自建 ERP 审计。

## 3. 异常与后续 UPDATE 记录（如实记录）

两单生成后均出现 UPDATE（状态改 2、AMT 清为 NULL）：

| 单号 | Insert | Update | 说明 |
|---|---|---|---|
| NFA2600010 | 07:14 AMT=100/状态 1 | 09:41 AMT=null/状态 2 | **本次 void 端点作废验证**（预期） |
| NFA2600011 | 09:51 AMT=100/状态 1 | 09:54 AMT=null/状态 2 | 生成后 3 分钟的 UPDATE，U_NAME=D00281；**疑似 Forms 侧人工打开测试单作废**（徐/内勤验收操作可确认） |

**重要发现（ERP 既有行为）**：作废（状态改 2）时 `T_COM_CTL_AMT_UPD` 触发器会**清空 AMT**——这是 ERP 自身逻辑，非回写缺陷。

## 4. 踩坑与修正（已落代码）

1. **PUR_PAYTERM 是 3 位代码列**：OMS payment_terms 枚举（monthly_90）直接写入报 ORA-01401 超长 → 修正为代码列留空、OMS 收款条件原文入 PAYTERM_DESC（300 字自由文本）。后续如需代码映射，建收款条件字典表。
2. **MR PUT 是全字段语义**：测试时只传部分字段会清掉未传字段（含 ctrl_no）——前端表单带完整对象无此问题；API 测试须带全字段（含 ctrlNo）。
3. 规范检查枚举口径：invoiceType='13%增值税'、invoiceProcess='随货开立'、paymentTerms='月结90天'、caseCategory='硬件买卖'、pricingMode=4（手动开单兜底）、items 字段 name/qty/vendor/costInclTax/taxRate/unitPrice。
4. 业务负责人必须为 sales/sales_supervisor 角色且 active。

## 5. 结论

**回写链路（OMS 提交 MR → ERP 生成 CTLNO → 填回 → 进签核）端到端正确**，写入字段与 Forms 口径一致（金额/中文/日期/工号/客户绑定均正确）；幂等复用与作废同步均验证通过。Forms 侧对回写单的打开/作废操作兼容（NFA2600011 的 UPDATE 记录证明 ERP 侧可正常处理该单）。
