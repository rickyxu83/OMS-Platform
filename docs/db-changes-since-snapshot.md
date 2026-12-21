# ERP 测试库变化清单（PVE 基线快照 baseline-20261221 12:45 CST 之后）

- 日期：2026-12-21
- 范围：VM121 Oracle9i 测试库（172.18.8.28），快照 `baseline-20261221`（2026-12-21 12:45 CST）之后
- 方法：①全部 `*_AUDIT` 审计触发表逐表扫描快照后记录（T_DATE/业务时间列 ≥ 12:45）；②COM_CTL 主表交叉验证；③OMS 回写日志（erp_ctl_writeback_log）与 erp-writer 容器日志交叉核对。只读查询，未写任何数据。

## 结论（一句话）

**快照后全库唯一有行级变化的表是 `STARK.COM_CTL`**：新增 2 行（NFA2600010、NFA2600011），随后 2 行各被 UPDATE 作废一次（状态 1→2、AMT 被触发器清空）。**无任何 DELETE**；其余全部审计表（客户/库存/采购/出货/财务等 30+ 张）快照后**零变化**。

## 逐行变化明细（COM_CTL_AUDIT 审计记录）

| # | 单号 | 操作 | 时间（CST） | 操作账号 | 关键字段 |
|---|---|---|---|---|---|
| 1 | NFA2600010 | **INSERT** | 15:14:18 | D00281 | AMT=100、CTL_VALIDATE=1、CUST=测试客户-OMS回写、EMPNO/SALES=D00281、ZONE=FA、CURRENCY=N |
| 2 | NFA2600010 | **UPDATE（作废）** | 17:41:36 | D00281 | CTL_VALIDATE 1→2、AMT 100→null（作废触发器 T_COM_CTL_AMT_UPD 清金额） |
| 3 | NFA2600011 | **INSERT** | 17:51:41 | D00281 | AMT=100、CTL_VALIDATE=1、CUST=达方、CUS_ID=RDF04、ORI_CUS_ORD=PO-TEST-CTL-001、PROJECT_DESC=OMS回写测试-勿用 |
| 4 | NFA2600011 | **UPDATE（作废）** | 17:54:41 | D00281 | CTL_VALIDATE 1→2、AMT 100→null |

### COM_CTL 主表当前状态
- `NFA2600010`：存在，CTL_VALIDATE=2（作废）、AMT=null
- `NFA2600011`：存在，CTL_VALIDATE=2（作废）、AMT=null
- `NFA2600012`：**不存在**（未生成过；取号器从未取到该号）

## 变化归因（与 OMS 回写日志/writer 日志一致）

| 变化 | 归因 |
|---|---|
| INSERT NFA2600010 | pi 的 writer 首次回写测试单（标"OMS回写测试-勿用"） |
| UPDATE 作废 NFA2600010 | pi 的 `/writeback/void` 端点作废测试（预期动作） |
| INSERT NFA2600011 | pi 的 MR #102 端到端测试（提交时生成，审批前置验证） |
| UPDATE 作废 NFA2600011 | **pi 代码缺陷误伤**：`voidCtlInErpIfNeeded` 误挂到 MR submit 尾部（尾部模式与 voidOrder 相同导致锚定错误），MR 提交成功后误调作废。**已修复**：改挂 voidOrder/decideVoid（1429/1504 行），submit 内已移除，VM120 backend 已重建部署 |

## 其他表

- 全部 `*_AUDIT` 审计表（CUS_CUS_MAS_AUDIT、INV_NOT_MAS/DTL_AUDIT、PUR_ORD_MAS/DTL_AUDIT、INV_ITM_MAS_AUDIT、INV_MOV_DTL_AUDIT、PUR_PAY_*、ACC 相关等 30+ 张）快照后**均无新增审计记录**。
- CSV_PART_STOK_AUDIT（按 CSV_KEYIN_DATE）、INV_ADJ_MAS_AUDIT（按 ADJ_DATE）单列补查也是 0。
- OMS 侧镜像表（erp_raw_*）在 VM120 MariaDB，不属于 ERP 测试库变化范围。

## 覆盖范围说明

- 行级变化追踪依赖 ERP 自有审计触发器（`*_AUDIT` 表）；主要业务表均有审计覆盖。无审计的表若有修改无法行级追踪（但今日所有写入操作均来自本整合链路且有日志，无其他写入来源）。
