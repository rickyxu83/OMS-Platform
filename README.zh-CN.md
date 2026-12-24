# OMS Platform 运维智管

<p align="right">
  <a href="./README.md">🌐 English</a> ·
  <strong>🇨🇳 简体中文</strong> ·
  <a href="./README.zh-TW.md">繁體中文</a>
</p>

OMS Platform（中文名：**运维智管**）是一套面向现场运维、售后服务、客户资产与内部协同的开源全栈管理平台（GPL-3.0）。系统采用统一管理端工作台，并将工程师「工单填写」入口整合其中，覆盖**服务工单闭环、订购申请（MR）签核、巡检计划、假勤管理、客户与设备资产、智能报表**等业务模块。

![运营总览](docs/screenshots/dashboard.png)

> **功能与上线状态说明（如实说明）**
>
> | 模块 | 当前状态 | 说明 |
> | --- | --- | --- |
> | 服务工单 / 工单填写 / 客户与设备资产 / 维保方目录 | 已上线 | 已在 `main` 分支与正式服运行 |
> | 订购申请（MR） | 已上线 | 报价导入识别、电子签核、作废审批、采购填写、归档输出等已在正式服运行 |
> | 巡检计划 | 已上线 | 周期巡检计划、到期工单生成、逾期邮件提醒已在正式服运行 |
> | 假勤管理 | **内测中（已部署正式服内测）** | 已合入 `main` 并在正式服开放内测，侧边栏菜单带「内测」标识；规则与体验仍在持续打磨 |
> | 智能报表 / AI 运营总结 / AI 报价识别与报价辅导 | 已上线（AI 能力需配置模型） | 报表与页面入口已上线；AI 问数、AI 识别等需配置可用的模型服务（系统设置或 `AI_*` 环境变量）后生效 |
> | **ERP 整合** | **仅本地测试环境验证，尚未上线** | 代码位于未合并功能分支 `feat/erp-integration`（截至 2026-12 尚未合入 `main`）。仅在**内网本地 OMS 测试实例 + Oracle9i ERP 测试库**完成联调实测，**未部署云端测试服或正式服，未连接生产 ERP**。详见下方专节。 |

## 界面预览

> 以下截图均取自**云端测试服**（界面顶部带测试环境提示），已使用虚构客户名、演示联系人、演示单号，并对金额、签名图片与地理点位等敏感内容做替换或实心遮罩，不包含生产真实业务数据。

<table>
  <tr>
    <td width="50%"><b>工单处理</b><br/><img src="docs/screenshots/service-orders.png" alt="工单处理"/></td>
    <td width="50%"><b>新建现场服务记录（工单填写）</b><br/><img src="docs/screenshots/service-report-new.png" alt="新建现场服务记录"/></td>
  </tr>
  <tr>
    <td width="50%"><b>订购申请（MR）列表</b><br/><img src="docs/screenshots/mr-list.png" alt="订购申请列表"/></td>
    <td width="50%"><b>订购申请签核文件预览</b><br/><img src="docs/screenshots/mr-preview.png" alt="订购申请签核文件预览"/></td>
  </tr>
  <tr>
    <td width="50%"><b>巡检计划</b><br/><img src="docs/screenshots/inspection-schedules.png" alt="巡检计划"/></td>
    <td width="50%"><b>假勤管理（内测）</b><br/><img src="docs/screenshots/attendance.png" alt="假勤管理"/></td>
  </tr>
  <tr>
    <td width="50%"><b>客户档案</b><br/><img src="docs/screenshots/customers.png" alt="客户档案"/></td>
    <td width="50%"></td>
  </tr>
</table>

## 使用说明

- [English user guide](docs/wiki/user-guide.en.md)
- [使用说明（中文）](docs/wiki/user-guide.md)
- [简体中文使用说明](docs/wiki/user-guide.zh-CN.md)
- [繁體中文使用說明](docs/wiki/user-guide.zh-TW.md)

> 使用说明文档主要覆盖早期工单流程，MR、假勤与智能报表等新模块以当前界面和本 README 说明为准。

## 核心能力

### 1. 服务工单与服务记录

- **三种服务方式**：现场服务、远程服务、内勤工作；现场支持**技术处理、安装、巡检、备件更换**四类服务模块，远程与内勤按场景开放对应模块。
- **派发工单 + 自报工单**：支持事前派单给工程师，也支持工程师完工后自报补建工单与服务记录；自报告支持草稿保存、草稿整理与一键审单。
- **多人协作与四段工时**：一张工单可加入多名参与工程师共同编辑同一份服务记录，各自记录工作内容与出发/到达/返回等时间节点。
- **客户签署闭环**：现场签名、生成限时链接由客户稍后远程签署、或在客户明确允许后复用其历史签名；远程与内勤记录免客户签署。客户签署完成后即可结案，流程不要求主管二次审核。
- **签署与导出**：支持工程师签名采集、客户签名链接（`/customer-signature/:token`）、PDF 服务记录生成（含多页续排）、附件上传与列表 Excel 导出。
- **AI Agent 工单草稿 Skill**：仓库内置可分发 Skill 包（`docs-api/oms-service-order-skill/`），供支持 HTTP/Skill 的 AI Agent 通过自然口述整理工单草稿（支持同音字客户识别、时间段推算、简短标题生成与审单直达链接），后端提供 Skill 包下载与升级接口（`/api/v1/skill`）。

### 2. 订购申请（MR）

- **报价导入与识别**：支持上传报价文件进行结构化解析（独立 Python OCR 服务 + 可配置 AI 多模态/文本模型识别），自动提取品名、型号料号、数量、单价税率与供应商信息，支持识别规则配置与识别反馈沉淀。
- **手动开单兜底**：无报价文件或特殊场景可切换手动计价模式直接录入明细。
- **报价规范与毛利校验**：提交时自动校验交付日期、采购/开票信息、毛利率口径等必填与合规项；支持「报价辅导」（Quote Coach）对话辅助与经验规则蒸馏（需配置 AI 模型）。
- **完整签核流**：覆盖草稿、签核中、作废审批中、已通过、已驳回、已作废状态流转；支持签核、驳回、撤回、改派业务负责人、催办提醒（含定时自动提醒）与作废审批。
- **合同、采购与归档输出**：支持合同编号补录、采购单号填写与采购任务分派、签单主体管理、自定义版式/打印规则；签核文件在线预览、归档与 PDF 输出。

### 3. 假勤管理（内测）

- **申请类型**：请假、加班（含批量加班、司机角色仅加班）、调休；假别可配置，婚假/丧假等按自然日连续计量。
- **假期与余额**：年假额度阶梯配置、调休/年假余额台账与变动记录、法定节假日自动同步与调休补班、三倍工资日规则。
- **审批链与代理**：按角色规则生成审批步骤与行政终审；请假/调休可设置同处级单位代理人；最终审批前可撤回、驳回后可修改重提；支持邮件通知提醒。
- **汇总与导出**：申请明细、月度汇总与考勤报表导出、团队日历、员工与余额管理。
- **值班津贴与 API**：值班津贴自动批次生成、提交与行政终审；支持通过接口与 API Token 提交假勤申请（见 `docs-api/attendance-api-design.md`）。

### 4. 巡检计划

- **周期计划与分工**：按客户与设备组制定重复巡检计划，支持有效期与多条「巡检分工」（不同设备组分配给不同工程师）。
- **到期生成与提醒**：支持手动「生成到期巡检单」与后台定时生成巡检工单、逾期提醒邮件；删除计划会解绑关联工单，历史巡检工单不随计划停用或删除而消失。

### 5. 客户、设备与维保资产

- **客户档案**：客户基础信息、多联系人、送货地址与地图补全（高德地图）、客户合并与曾用名识别、客户工商信息对照区块、负责业务与等级管理。
- **设备资产**：序列号与保修日期（双日期口径设计见 `docs/warranty-dual-date-design.md`）、安装来源工单追溯、备件/部件更换记录关联、设备 Excel 批量导入与匹配合并。
- **维保方与型号目录**：维保方目录（原厂/合作维保方及联系方式）；设备型号 catalog 支持多关键词搜索、别名归一化与 H3C/HPE/NetBox 等 fixture 同步（`scripts/deploy-seed.sh`）。

### 6. 运营总览、智能报表与技术情报

- **运营总览**：今日/本月服务与客户统计、客户地理分布图、最近工单、待办中心与 AI 运营总结。
- **智能报表**：大白话自然语言生成报表定义——AI 只输出白名单结构化 JSON（数据集/筛选/分组/指标），由后端校验执行、不直接生成 SQL；支持多业务数据集、数据对比、下钻明细、订阅推送与 Excel 导出。
- **技术情报**：安全漏洞情报（CVE）与客户动态聚合，支持严重度/厂商筛选、订阅审核、来源健康度提示与工程师误报反馈排除词表。

### 7. 安全、权限与个性化

- **统一认证**：邮箱/别名 + 密码登录，支持 WebAuthn / 通行密钥（Passkey，指纹/人脸/PIN）免密码登录与受信设备授权审批；登录限流与账号锁定、首次登录强制改密、工程师首次签名引导。
- **角色权限体系**：14 种内置角色 + 细粒度权限点；默认权限定义在 `backend/src/permissions/catalog.js`，并支持在「成员与角色」页面在线调整角色权限矩阵（保存于数据库）。
- **审计与 API Token**：操作审计日志（含请求路径、操作者与 IP 属地）、公告管理、个人 API Token 自助签发与吊销（供外部脚本与 AI Agent 调用接口）。
- **体验与本地化**：简体中文 / 繁體中文 / English 三语切换（OpenCC 简繁转换）、多主题与页面效果切换、左侧菜单栏折叠状态账号级跨设备同步、移动端响应式布局与触屏交互优化。

## ERP 集成（本地测试阶段，尚未上线）

> **重要声明**：本节内容均为**本地测试环境的联调验证结果**，不代表已在正式服或生产 ERP 上线。相关代码在未合并分支 `feat/erp-integration` 上开发；云端测试服与正式服当前运行的 `main` 不包含 ERP 回写功能。

### 本地测试验证进展

在隔离的本地测试环境（内网本地 OMS 测试实例 + 独立 Oracle9i ERP 测试库虚拟机）已完成以下端到端验证：

- **只读镜像采集器（Sidecar）**：独立 Java（JDK 17 + ojdbc JDBC）采集器通过内网只读连接 Oracle9i（业务角色 `SET ROLE`），将客户主档、员工部门、采购单明细、出货单明细等同步至 OMS 的 `erp_raw_*` 镜像表（全量 `row_hash` 变更检测、同步批次日志、`ERP_SYNC_ENABLED` 总开关）。库存镜像已按业务决策移除（不使用 ERP 库存表作为公司设备库存）。
- **ERP 速查与客户对齐**：ERP 速查页提供客户/采购/出货明细检索、员工工号查询、每表同步健康灯与数据截至时间告警；支持同名/近似客户多候选档案并排对比、系统推荐评分与人工确认绑定、按需引入新客户，以及多厂区绑定同一 ERP 客户编号。
- **员工工号与区码映射**：按姓名（去空格归一化）自动匹配镜像员工工号（唯一匹配自动绑定、多候选/无匹配人工兜底，自动剔除密码列），并按员工部门自动带出默认区码。
- **工单完工回写 ERP 报修单（CAL/CALL）**：工单完工提交时回写 ERP 报修主表并回填 OMS 工单 ERP 报修单号；按工程师历史派生部门，现场单写出/到/返行程时间、远程与内勤不写出发/返回；确定性缺失（客户未绑定、缺工号）在提交前拦截，不消耗 ERP 编号。自报告完工链路同样触发回写，已在本地测试库对多类工单完成实测。
- **MR 控制号（CTL）生成与作废回写**：MR 提交时自动生成 ERP 控制号填回 OMS 后再进入审批（幂等复用同一控制号、编号主键冲突自动重试）；OMS 手动作废生效时同步将 ERP 对应行置为作废（`CTL_VALIDATE=2`，不物理删行），保留审计触发器留痕。
- **断线待同步队列（Outbox）**：模拟 ERP 链路中断时，工单照常提交成功并入队待同步（与提交前确定性预检拦截区分提示），链路恢复后自动重试回写并回填单号；断线期间的 MR 停在「待生成控制号」状态，恢复后自动生成控制号并进入审批。重复重试经幂等键与日志防重，不产生重复 ERP 单。
- **API 令牌全量代理模式（仅测试环境开关）**：本地测试开关 `OMS_TOKEN_SUBMIT_ENABLED` 开启时允许 PAT 令牌以属主全权代理提交 MR/工单（含规范校验与审计记录），正式服默认不开启。

### 尚未完成 / 上线前置条件

- 代码尚未合并 `main`，未经过云端测试服验收与正式服部署。
- **网络通道未实施**：未来正式架构为云端 OMS 经腾讯云 VPN 网关与内网 FortiGate 建立 IPsec VPN 连接内网镜像/写服务；目前本地测试为局域网直连，未搭建 VPN。
- **数据库最小权限账号**：当前测试写路径仍使用带较大业务角色的测试账号，最小权限专用账号 `OMS_SYNC` 的权限清单已盘点并申请 DBA 建号，尚未切换。
- 部分历史口径字段（如 ERP 后续结案标志 `CLOSE='2'` 的后续流程归属、部分非必填列）按当前保守口径处理，正式启用前需与财务/业务最终确认。

## 项目结构

```text
.
├── backend/                     # Node.js + Express 5 + MySQL/MariaDB API（模块化模块、惰性表结构迁移）
│   ├── src/modules/             # service-orders、mr、attendance、inspection-schedules、report、auth 等业务模块
│   ├── src/permissions/         # 角色与默认权限点目录
│   └── scripts/                 # create-admin、seed-demo、型号目录同步等脚本
├── frontend-admin/              # React 18 + TypeScript + Vite + Tailwind CSS 4 统一管理端
├── ocr/                         # 报价单 OCR 辅助 Python 服务（PDF/PNG/JPEG，供 MR 报价识别调用）
├── scripts/                     # deploy.sh 部署、deploy-seed.sh 型号目录 fixture、主题/复用检查脚本
├── docs/                        # 部署/假勤制度文档、wiki 使用说明、领域模型 CONTEXT.md 引用文档
├── docs-api/                    # 考勤接口设计文档、AI Agent 工单 Skill 分发包
├── specs/                       # 历史功能规格存档（轻量 spec 存档目录）
├── AGENTS.md                    # 公开部署、权限与发布工作流约定
├── CONTEXT.md                   # 业务领域术语与统一语言定义
└── README.md
```

## 本地启动

### 环境依赖

- Node.js 22+（开发环境建议与容器一致的 Node 22）、npm
- MySQL 8 / MariaDB 10.6+
- 可选：Python 3（`ocr/server.py` 报价 OCR 服务，依赖 poppler/tesseract 等系统工具）
- 可选：兼容 OpenAI 接口的多模态/文本大模型服务（AI 报价识别、报价辅导、智能报表 AI 问数、AI 运营总结）

### 后端

```bash
cd backend
npm install
cp .env.example .env   # 按需修改 DB_HOST / DB_USER / DB_PASSWORD / JWT_SECRET 等
npm start
```

默认 API 地址：`http://127.0.0.1:3000/api/v1`（健康检查 `GET /api/v1/health` 返回 `{"ok":true}`）。

数据库表结构：系统启动与请求处理中包含 `ensure*` 惰性迁移逻辑，初始建表参考 [backend/schema.sql](backend/schema.sql)。

创建管理员与写入演示数据：

```bash
cd backend
ADMIN_PASSWORD='replace-with-a-strong-password' npm run create-admin

# 写入轻量演示客户/工单数据
SEED_DEMO_PASSWORD='replace-with-a-strong-password' node scripts/seed-demo.js
```

可选 AI / OCR 配置（未配置时基础工单/客户等功能不受影响）：

- AI 模型：可在管理端「系统设置」页面填写（数据库优先），或设置环境变量 `AI_API_URL`、`AI_API_KEY`、`AI_MODEL`；报价 AI 识别另受 `AI_QUOTE_RECOGNITION_ENABLED` 开关控制。
- OCR 服务：部署 `ocr/` 服务后设置后端环境变量 `MR_OCR_URL` 指向该服务。

### 管理端（统一入口）

```bash
cd frontend-admin
npm install
VITE_API_BASE_URL=http://127.0.0.1:3000/api/v1 npm run dev
```

`VITE_BASE_PATH` 可指定部署子路径（默认 `/`；生产/测试环境通过部署脚本注入）。工程师登录后通过左侧「工单填写」进入服务记录填写页；客户远程签署通过公开链接 `/customer-signature/:token` 打开。

## 测试与构建检查

根目录提供统一检查入口（边界依赖检查、复用检查、后端语法检查、前端类型检查与测试）：

```bash
npm install
npm run check     # typecheck + dependency-cruiser 边界 + 复用检查 + backend npm run check
npm test          # check + 前端 MR 表单逻辑测试 + 后端完整测试套件
```

也可以单独执行各端检查：

```bash
cd backend && npm run check
cd frontend-admin && npx tsc --noEmit
cd frontend-admin && npm run build
```

## 部署

真实 SSH 目标、远程目录、域名、Cookie 域名和 CORS 白名单属于私有部署信息，不写入公开仓库。请放在 `AGENTS.local.md`、`docs/deploy.local.md`、本地 `scripts/deploy.local.env` 以及各端 `.env.local` / `.env.production` 文件中。

部署脚本从当前 shell 环境或本地 `scripts/deploy.local.env` 读取配置，支持通过 `DEPLOY_<PROFILE>_*` 定义多套命名环境：

| 变量 | 说明 |
|---|---|
| `DEPLOY_SSH_TARGET` | SSH 主机别名或目标 |
| `DEPLOY_REMOTE_ROOT` | 远程项目根目录 |
| `DEPLOY_BACKEND_RELATIVE` | 后端目录相对远程根目录位置，默认 `app/backend` |
| `DEPLOY_SITE_RELATIVE` | 前端站点目录相对远程根目录位置，默认 `app/site` |
| `DEPLOY_BACKEND_CONTAINER` | 后端容器名（`deploy-seed.sh` 或健康检查用） |
| `DEPLOY_PROJECT_SLUG` | 临时归档名前缀，默认 `oms-platform` |
| `DEPLOY_BRANCH` | Git 部署分支，默认当前分支 |
| `CORS_ALLOWED_ORIGINS` | 后端允许的 Origin 白名单，逗号分隔 |
| `SESSION_COOKIE_DOMAIN` | 跨子域共享登录态时配置 |
| `DEPLOY_REQUIRE_MAIN` | 设为 `1` 时强制要求当前分支为已同步的 `main` |

常用命令：

```bash
# 指定私有 profile：all / backend / admin / front
bash scripts/deploy.sh <profile> all
bash scripts/deploy.sh <profile> backend
bash scripts/deploy.sh <profile> admin

# 释放目标环境部署锁（确认对方已废弃后使用）
bash scripts/deploy.sh <profile> unlock

# 部署设备型号目录 fixture
bash scripts/deploy-seed.sh
```

### 发布流程与约束

- **分支保护**：`main` 禁止直接 push 与 force push，所有变更通过短命分支（`feat/...` / `fix/...`）+ Pull Request（`--merge`）合入。
- **先测试后生产**：feature 分支先部署测试服验收，验收通过并合入 `main` 后才部署生产。部署生产前脚本硬检查当前分支为 `main` 且与远端同步。
- **不自动提交**：`deploy.sh` 会先把当前分支推送到 GitHub，工作区有未提交变更会直接报错退出，请先自行审查并提交。
- **部署锁**：脚本在目标服务器写入 `.deploy-lock`（分支/操作者/时间/目标），锁未过期（默认 12h）且属于其他分支时拒绝部署；同分支自动续期，`main` 自然接管。
- **版本号自动注入**：管理端版本号由 `deploy.sh` 构建时自动注入 `VITE_APP_VERSION`（部署时间格式 `YY.MMDD.HHmm`），无需手改 `package.json` / `app.ts` fallback。后端包发布语义变更时再同步 `backend/package.json` 与 lock 文件。
- **提交规范**：提交信息使用中文，一行主题概括动作与对象；按安全/性能/清理等逻辑单元拆分提交。

部署后脚本本身不做健康检查，请在服务器上验证：

```bash
docker ps --filter name=backend --format '{{.Status}}'
docker logs --tail 20 <backend-container-name>
docker exec <backend-container-name> wget -qO- http://127.0.0.1:3000/api/v1/health
# 期望返回 {"ok":true}
```

数据库结构变更通过代码内的 `ensure*` 惰性迁移函数执行（`CREATE TABLE IF NOT EXISTS` 或条件 `ALTER`），无独立迁移工具。编写时注意 `query()` 直接返回 rows，而 `connection.execute()` 返回 `[rows, fields]`。

## 角色与权限

系统内置 14 种角色（完整默认权限见 `backend/src/permissions/catalog.js`，并可在「成员与角色」中按权限点调整）：

| 角色标识 | 名称 | 默认权限概况 |
|---|---|---|
| `admin` | 管理员 | 全部权限，含角色权限矩阵配置、考勤终审与设置管理 |
| `assistant` | 助理 | 工单派发/处理、客户与设备维护、MR 创建与跟单、考勤审批等 |
| `assistant_supervisor` | 助理主管 | 助理范围业务管理、考勤审批/汇总与终审、MR 可见范围扩展 |
| `dispatcher` | 调度 | 工单派发/处理、客户设备维护、成员查看（无考勤审批默认权限） |
| `operations_director` | 运营负责人 | 全部工单查看与审批、运营总览、客户资产、审计与设置、MR 签核 |
| `engineering_supervisor` | 工程主管 | 工程管理视角：全部工单查看/派单、本人工单填写、MR 查看与签核、值班津贴管理与提交申请 |
| `administrative_supervisor` | 行政主管 | 业务数据只读、不可派单/编辑/删除；负责考勤审批与行政终审、MR 作废审批（依默认矩阵） |
| `sales_supervisor` | 业务主管 | 业务团队客户/工单查看、MR 签核与可见范围、考勤审批等 |
| `sales` | 业务 | 本人客户与工单查看、MR 创建/编辑与签核（按流程节点）、客户合并 |
| `engineer` | 工程师 | 默认进入「工单填写」；接口按本人过滤（前端带 `?mine=1`，后端映射 `effectiveEngineerId`）；可删除派给本人的 draft/assigned/rejected 工单、作废本人已结案工单（产品有意设计） |
| `purchaser` | 采购 | MR 查看、采购单号填写与采购处理 |
| `driver` | 司机 | 运营总览查看、提交加班申请（仅加班）及本人密码/资料自助 |
| `finance` | 财务 | 运营总览、客户与设备只读；可提交假勤申请 |
| `import_export` | 进出口 | 运营总览、客户与设备只读；可提交假勤申请 |

## 隐私与截图规范

本仓库为公开仓库，请勿在 README、Issue 或提交截图中暴露真实运营数据。必须替换、打码或删除的内容包括：

- 客户名称/简称、联系人、电话、邮箱、详细地址、经纬度与地图客户点位
- 工单编号、服务描述中的客户信息、内部备注与审核意见
- 设备序列号、资产编号、内网 IP/主机名、客户合同号/PO 号与价格成本金额
- 员工与工程师真实姓名、邮箱别名、头像、手机号和手写签名
- 审计日志明细、上传文件名、Token、Cookie、密码、API Key、`.env` 内容与内部服务器 IP/SSH 别名

公开 README 推荐优先使用：统一登录页、纯演示数据列表/表单、或对真实测试库页面做整页文本替换 + 实心遮罩后的截图。发布前请逐张人工复核。

## 许可与维护

OMS Platform 是依据 **GNU General Public License v3.0（GPL-3.0）** 发布的自由软件（见 [LICENSE.md](LICENSE.md)）。你可以在 GPL-3.0 条款下使用、学习、修改和再发布本软件；任何修改版或再发布版本都必须继续遵循 GPL-3.0 许可并按要求提供源代码。

公开部署、发布工作流与权限约定见 [AGENTS.md](AGENTS.md)；领域统一术语见 [CONTEXT.md](CONTEXT.md)。
