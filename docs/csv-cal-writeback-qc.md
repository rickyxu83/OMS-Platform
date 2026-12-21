# CSV_CAL_MAS 完工回写 QC 报告（2026-12-21，VM120 + ERP 测试库 172.18.8.28）

## 1. 测试矩阵与结果

按平常使用习惯造单并完工（操作人 adoflo.im/严子良 D00016，工程主管），OMS 完工流转 `submitted` 触发回写：

| OMS 工单 | 模式/类型 | 客户 | 工程师 | 结果 | ERP CAL_NBR |
|---|---|---|---|---|---|
| 230 TS202608050006 | onsite/inspect 现场巡检 | RSJ04 世巨 | D00246 徐坚 | ✅ | 8665 |
| 675 TS202612220002 | onsite/repair 现场维修 | RHS04 华硕 | D00246 徐坚 | ✅ | 8666 |
| 676 TS202612220003 | onsite/install 现场安装 | RHP03 华普 | D00272 周诚 | ✅ | 8667 |
| 677 TS202612220004 | remote/other 远程支持 | RHX08 禾新 | D00270 吴佳 | ✅ | 8668 |
| 678 TS202612220005 | office/other 内勤 | RHW04 汇旺 | D00246 徐坚 | ✅ | 8669 |

- 5/5 回写成功，编号 8665–8669 **连续无跳号**（此前被护栏拦截的 225 单未烧号 ✓）
- DIVISION 全部按工程师历史分工正确派生：D00246→DASZ1、D00272→DASZ2、D00270→DASZ1 ✓
- 幂等日志 `erp_cal_writeback_log` 5 条 success 齐全

## 2. 回写行字段对照（以 8667 为例）

| 字段 | 值 | 来源 |
|---|---|---|
| CSV_CUS_NBR/SN/FN/ADD/TEL | RHP03/华普/华普电子（常熟）有限公司/常熟东南开发区…/0512-52302255 | 镜像 erp_raw_customers 自动带出 ✓ |
| CSV_EMPNO / COMPLETE | D00272 / D00272 | 工单处理工程师（绑定工号）|
| RC_ENGNBR / RC_ENGNBR2 | D00016 / D00016 | 完工操作人（登记人）|
| QUESTION_DESC | 新装机测试：安装标签打印机两台 | OMS issue_description |
| COMPLETE_DESC | 安装完成并培训客户使用 | OMS internal_note |
| COMPLETE_DATE | 2026-12-21 18:29（CST 墙钟）| OMS submitted_at |
| KEYIN_DATE / RECORD_DATE | 2026-12-21 18:29（CST 墙钟 ✓ 时钟偏差已修）| OMS 服务器本地时间 |
| 固定口径 | STATUS=0、CLOSE=1（处理中）、MTYPE=2、QTYPE=1、CASE_KIND=N、WINDOW=2、LOC=01、SEQ=01、DEPT_NBR=0001 | writer 默认值 |

## 3. 与历史工单对比（2025 年至今 1742 张为参照）

### 一致 / 优于历史

| 字段 | 历史 2025+ 填充率 | 本次回写 | 结论 |
|---|---|---|---|
| QUESTION_DESC | 99.8% | 5/5 | ✓ 一致 |
| CSV_TEL（客户电话）| 46% | 5/5（镜像带出）| ✓ 优于历史 |
| CSV_CONN / CSV_MOBILE | 47% / 1% | 3/5（OMS 有联系人时填）| ✓ 优于历史 |
| MEMO / CAL_MODEL / CAL_SERNO | 0% / 0.06% / 0% | 0 | ✓ 一致（近年已不再登记设备）|
| OUT/ARR/BACK/ENG 等过程时间链 | 0% | 0 | ✓ 一致（2025+ 已弃用）|
| CASE_DATE / CSV_CLOSE=2 结案 | 30% 有 CASE_DATE | 不写（CLOSE=1）| ✓ 结案是 ERP 后续流程，不回写 |

### 偏离历史惯例（需佬裁决）

1. **COMPLETE / COMPLETE_DATE：我们 5/5 填写，但 2025+ 历史 0/1742 填写**。
   全历史（2020 前）67% 填写——近年实务已不再登完工字段，结案只看 CASE_DATE。
   选项：A) 保持现状（语义完整，旧惯例）；B) 去掉完工字段对齐近年实务；C) 完工时只留 CLOSE=1 由 ERP 侧自行补。
2. **DIRECTOR：历史 31%（539/540 = D00016 主管工号），我们未填**。
   规律推测：主管经手/审核的单调 DIRECTOR=主管工号。建议规则：完工操作人是 engineering_supervisor 时 DIRECTOR=操作人工号，否则留空——待佬确认后补。
3. **CSV_MTYPE 固定 '2'**：2025+ 历史 MTYPE=1（843）与 MTYPE=2（889）约各半，语义未明（与 WINDOW/CAL_DESC 无相关）。需要佬提供 MTYPE 口径或字典映射，否则维持 '2'。

### 其他发现

- **8665（首单）KEYIN_DATE=2026-12-22 02:20** 为修时钟偏差前的遗留（DB 服务器时钟 +8h），8666 起已修正为 CST 墙钟；仅影响测试行 8665，生产前可忽略。
- **office（内勤）单 OMS create 有意不落 internal_note**（`internalNote: mode==='office' ? null : …` 既有产品行为），故 8669 COMPLETE_DESC 为空属数据一致，非回写缺陷。
- 8666 的 QUESTION_DESC="test"/COMPLETE_DESC="n" 为探测造单内容，属测试数据。
- 被拦截单（225，工程师未绑工号）在写回前被 400 拦下、不记 writeback 日志（校验失败非写回失败），如需全量审计可补记。

## 4. 结论

回写链路对现场/远程/内勤各类型工单全部可用，客户档案自动带出优于历史填写率，编号与计数表同步正确。剩余 3 个口径裁决点：完工字段是否保留、DIRECTOR 规则、MTYPE 字典。
