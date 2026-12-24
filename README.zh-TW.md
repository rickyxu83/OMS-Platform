# OMS Platform 運維智管

<p align="right">
  <a href="./README.md">🌐 English</a> ·
  <a href="./README.zh-CN.md">🇨🇳 简体中文</a> ·
  <strong>🌏 繁體中文</strong>
</p>

OMS Platform（中文名：**運維智管**）是一套面向現場維運、售後服務、客戶資產與內部協同的開源全端管理平台（GPL-3.0）。系統採用統一管理工作臺，並將工程師「工單填寫」入口整合其中，涵蓋**服務工單閉環、訂購申請（MR）簽核、巡檢計畫、假勤管理、客戶與設備資產、智能報表**等業務模組。

![運營總覽](docs/screenshots/dashboard.png)

> **功能與上線狀態說明（如實說明）**
>
> | 模組 | 目前狀態 | 說明 |
> | --- | --- | --- |
> | 服務工單 / 工單填寫 / 客戶與設備資產 / 維保方目錄 | 已上線 | 已在 `main` 分支與正式服執行 |
> | 訂購申請（MR） | 已上線 | 報價匯入辨識、電子簽核、作廢審批、採購填寫、歸檔輸出等已在正式服執行 |
> | 巡檢計畫 | 已上線 | 週期巡檢計畫、到期工單產生、逾期郵件提醒已在正式服執行 |
> | 假勤管理 | **內測中（已部署正式服內測）** | 已合入 `main` 並在正式服開放內測，側邊欄選單帶「內測」標識；規則與體驗仍在持續調整 |
> | 智能報表 / AI 運營總結 / AI 報價辨識與報價輔導 | 已上線（AI 能力需設定模型） | 報表與頁面入口已上線；AI 問數、AI 辨識等需設定可用的模型服務（系統設定或 `AI_*` 環境變數）後生效 |
> | **ERP 整合** | **僅本地測試環境驗證，尚未上線** | 程式碼位於未合併功能分支 `feat/erp-integration`（截至 2026-12 尚未合入 `main`）。僅在**內網本地 OMS 測試實例 + Oracle9i ERP 測試庫**完成聯調實測，**未部署雲端測試服或正式服，未連線生產 ERP**。詳見下方專節。 |

## 介面預覽

> 以下截圖均取自**雲端測試服**（畫面頂部帶測試環境提示），已使用虛構客戶名、演示聯絡人、演示單號，並對金額、簽名圖片與地理點位等敏感內容做替換或實心遮罩，不包含生產真實業務資料。

<table>
  <tr>
    <td width="50%"><b>工單處理</b><br/><img src="docs/screenshots/service-orders.png" alt="工單處理"/></td>
    <td width="50%"><b>新建現場服務記錄（工單填寫）</b><br/><img src="docs/screenshots/service-report-new.png" alt="新建現場服務記錄"/></td>
  </tr>
  <tr>
    <td width="50%"><b>訂購申請（MR）列表</b><br/><img src="docs/screenshots/mr-list.png" alt="訂購申請列表"/></td>
    <td width="50%"><b>訂購申請簽核文件預覽</b><br/><img src="docs/screenshots/mr-preview.png" alt="訂購申請簽核文件預覽"/></td>
  </tr>
  <tr>
    <td width="50%"><b>巡檢計畫</b><br/><img src="docs/screenshots/inspection-schedules.png" alt="巡檢計畫"/></td>
    <td width="50%"><b>假勤管理（內測）</b><br/><img src="docs/screenshots/attendance.png" alt="假勤管理"/></td>
  </tr>
  <tr>
    <td width="50%"><b>客戶檔案</b><br/><img src="docs/screenshots/customers.png" alt="客戶檔案"/></td>
    <td width="50%"></td>
  </tr>
</table>

## 使用說明

- [English user guide](docs/wiki/user-guide.en.md)
- [使用說明（中文）](docs/wiki/user-guide.md)
- [简体中文使用说明](docs/wiki/user-guide.zh-CN.md)
- [繁體中文使用說明](docs/wiki/user-guide.zh-TW.md)

> 使用說明文件主要涵蓋早期工單流程，MR、假勤與智能報表等較新模組以目前介面和本 README 說明為準。

## 核心能力

### 1. 服務工單與服務記錄

- **三種服務方式**：現場服務、遠端服務、內勤工作；現場支援**技術處理、安裝、巡檢、備件更換**四類服務模組，遠端與內勤依場景開放對應模組。
- **派發工單 + 自報工單**：支援事前派單給工程師，也支援工程師完工後自報補建工單與服務記錄；自報告支援草稿儲存、草稿整理與一鍵審單。
- **多人協作與時間節點**：一張工單可加入多名參與工程師共同編輯同一份服務記錄，各自記錄工作內容與出發／到達／返回等時間。
- **客戶簽署閉環**：現場簽名、產生連結由客戶稍後遠端簽署、或在客戶明確允許後複用其歷史簽名；遠端與內勤記錄免客戶簽署。服務記錄提交且必要簽署完成即可結案，流程不要求主管二次審核。
- **簽署與匯出**：支援工程師簽名採集、客戶簽名連結（`/customer-signature/:token`）、PDF 服務記錄產生（含多頁續排）、附件上傳與列表 Excel 匯出。
- **AI Agent 工單草稿 Skill**：內建可分發 Skill 套件（`docs-api/oms-service-order-skill/`），供支援 HTTP/Skill 的 AI Agent 透過自然口述整理工單草稿（支援同音字客戶辨識、時間段推算、簡短標題產生與審單直達連結），後端提供 Skill 套件下載與升級介面（`/api/v1/skill`）。

### 2. 訂購申請（MR）

- **報價匯入與辨識**：支援上傳報價檔案進行結構化解析（獨立 Python OCR 服務 + 可設定 AI 模型辨識），自動擷取品名、型號料號、數量、單價稅率與供應商資訊，支援辨識規則設定與辨識回饋沉澱。
- **手動開單兜底**：無報價檔案或特殊情境可切換手動計價模式直接錄入明細。
- **報價規範與毛利校驗**：提交時自動校驗交付日期、採購／開票資訊、毛利率口徑等必填與合規項；支援「報價輔導」（Quote Coach）對話輔助與經驗規則蒸餾（需設定 AI 模型）。
- **完整簽核流**：涵蓋草稿、簽核中、作廢審批中、已通過、已駁回、已作廢狀態流轉；支援簽核、駁回、撤回、改派業務負責人、催辦提醒（含排程自動提醒）與作廢審批。
- **合約、採購與歸檔輸出**：支援合約編號補錄、採購單號填寫與採購任務分派、簽單主體管理、自訂版式／列印規則；簽核文件線上預覽、歸檔與 PDF 輸出。

### 3. 假勤管理（內測）

- **申請類型**：請假、加班（含批次加班、司機角色僅加班）、調休；假別可設定，婚假／喪假等按自然日連續計量。
- **假期與餘額**：年假額度階梯設定、調休／年假餘額台帳與變動記錄、法定節假日自動同步與調休補班、三倍工資日規則。
- **審批鏈與代理**：按角色規則產生審批步驟與行政終審；請假／調休可設定同處級單位代理人；最終審批前可撤回、駁回後可修改重提；支援郵件通知提醒。
- **彙總與匯出**：申請明細、月度彙總與考勤報表匯出、團隊日曆、員工與餘額管理。
- **值班津貼與 API**：值班津貼批次產生、提交與行政終審；支援透過介面與 API Token 提交假勤申請（見 `docs-api/attendance-api-design.md`）。

### 4. 巡檢計畫

- **週期計畫與分工**：按客戶與設備群組制定重複巡檢計畫，支援有效期與多條「巡檢分工」（不同設備群組分配給不同工程師）。
- **到期產生與提醒**：支援手動「產生到期巡檢單」與背景排程產生巡檢工單、逾期提醒郵件；刪除計畫會解除關聯工單連結，歷史巡檢工單不隨計畫停用或刪除而消失。

### 5. 客戶、設備與維保資產

- **客戶檔案**：客戶基礎資訊、多聯絡人、送貨地址與地圖補全（高德地圖）、客戶合併與曾用名識別、客戶工商資訊對照區塊、負責業務與等級管理。
- **設備資產**：序號與保固日期（雙日期設計見 `docs/warranty-dual-date-design.md`）、安裝來源工單追溯、備件／部件更換記錄關聯、設備 Excel 批次匯入與配對合併。
- **維保方與型號目錄**：維保方目錄（原廠／合作維保方及聯絡方式）；設備型號 catalog 支援多關鍵字搜尋、別名正規化與 H3C/HPE/NetBox 等 fixture 同步（`scripts/deploy-seed.sh`）。

### 6. 運營總覽、智能報表與技術情報

- **運營總覽**：今日／本月服務與客戶統計、客戶地理分布圖、最近工單、待辦中心與 AI 運營總結。
- **智能報表**：白話自然語言產生報表定義——AI 只輸出白名單結構化 JSON（資料集／篩選／分組／指標），由後端校驗執行、不直接產生 SQL；支援多業務資料集、資料對比、下鑽明細、訂閱推送與 Excel 匯出。
- **技術情報**：資安漏洞情報（CVE）與客戶動態聚合，支援嚴重度／廠商篩選、訂閱審核、來源健康度提示與工程師誤報回饋排除詞表。

### 7. 安全、權限與個人化

- **統一認證**：電子郵件／別名 + 密碼登入，支援 WebAuthn / 通行密鑰（Passkey）免密碼登入與受信任裝置授權審批；登入限流與帳號鎖定、首次登入強制改密、工程師首次簽名引導。
- **角色權限體系**：14 種內建角色 + 細粒度權限點；預設權限定義在 `backend/src/permissions/catalog.js`，並支援在「成員與角色」頁面線上調整角色權限矩陣（儲存於資料庫）。
- **稽核與 API Token**：操作稽核日誌（含請求路徑、操作者與 IP 歸屬地）、公告管理、個人 API Token 自助簽發與撤銷（供外部腳本與 AI Agent 呼叫介面）。
- **體驗與在地化**：簡體中文 / 繁體中文 / English 三語切換（OpenCC 簡繁轉換）、多主題與頁面效果切換、左側選單欄摺疊狀態帳號級跨裝置同步、行動裝置響應式版面與觸控互動最佳化。

## ERP 整合（本地測試階段，尚未上線）

> **重要聲明**：本節內容均為**本地測試環境的聯調驗證結果**，不代表已在正式服或生產 ERP 上線。相關程式碼在未合併分支 `feat/erp-integration` 上開發；雲端測試服與正式服目前執行的 `main` 不包含 ERP 回寫功能。

### 本地測試驗證進展

在隔離的本地測試環境（內網本地 OMS 測試實例 + 獨立 Oracle9i ERP 測試庫虛擬機）已完成以下端到端驗證：

- **唯讀鏡像採集器（Sidecar）**：獨立 Java（JDK 17 + ojdbc JDBC）採集器透過內網連線 Oracle9i（業務角色 `SET ROLE`），將客戶主檔、員工部門、採購單明細、出貨單明細等同步至 OMS 的 `erp_raw_*` 鏡像表（全量 `row_hash` 變更偵測、同步批次日誌、`ERP_SYNC_ENABLED` 總開關）。庫存鏡像已按業務決策移除。
- **ERP 速查與客戶對齊**：ERP 速查頁提供客戶／採購／出貨明細檢索、員工工號查詢、每表同步健康燈與資料截至時間提示；支援同名／近似客戶多候選檔案並排對比、系統推薦評分與人工確認綁定、按需引入新客戶，以及多廠區綁定同一 ERP 客戶編號。
- **員工工號與區碼對應**：按姓名（去空格正規化）自動配對鏡像員工工號（唯一匹配自動綁定、多候選／無匹配人工兜底，自動剔除密碼欄），並按員工部門自動帶出預設區碼。
- **工單完工回寫 ERP 報修單（CAL/CALL）**：工單完工提交時回寫 ERP 報修主表並回填 OMS 工單 ERP 報修單號；按工程師歷史派生部門，現場單寫出／到／返行程時間、遠端與內勤不寫出發／返回；確定性缺失（客戶未綁定、缺工號）在提交前攔截，不消耗 ERP 編號。自報告完工鏈路同樣觸發回寫。
- **MR 控制號（CTL）產生與作廢回寫**：MR 提交時自動產生 ERP 控制號填回 OMS 後再進入簽核（冪等複用同一控制號、編號主鍵衝突自動重試）；OMS 手動作廢生效時同步將 ERP 對應列標記作廢（`CTL_VALIDATE=2`，不實體刪列），保留稽核觸發器紀錄。
- **斷線待同步佇列（Outbox）**：模擬 ERP 鏈路中斷時，工單照常提交成功並入佇列待同步（與提交前確定性預檢攔截區分提示），鏈路恢復後自動重試回寫並回填單號；斷線期間的 MR 停在「待產生控制號」狀態，恢復後自動產生控制號並進入簽核。重複重試經冪等防重，不產生重複 ERP 單。
- **API 令牌全權代理模式（僅測試環境開關）**：本地測試開關 `OMS_TOKEN_SUBMIT_ENABLED` 開啟時允許 PAT 令牌以屬主全權代理提交 MR／工單（仍受規範校驗與稽核約束），正式服預設不開啟。

### 尚未完成 / 上線前置條件

- 程式碼尚未合併 `main`，未經過雲端測試服驗收與正式服部署。
- **網路通道未實施**：未來正式架構為雲端 OMS 經 VPN 閘道與內網防火牆建立 IPsec VPN 連線內網鏡像／寫入服務；目前本地測試為區域網路直連，未搭建 VPN。
- **資料庫最小權限帳號**：目前測試寫入路徑仍使用帶較大業務角色的測試帳號，最小權限專用帳號的權限清單已盤點並申請 DBA 建號，尚未切換。
- 部分歷史口徑欄位（如 ERP 後續結案標誌後續流程歸屬）按目前保守口徑處理，正式啟用前需與財務／業務最終確認。

## 專案結構

```text
.
├── backend/                     # Node.js + Express 5 + MySQL/MariaDB API（ensure* 惰性資料表遷移）
│   ├── src/modules/             # service-orders、mr、attendance、inspection-schedules、report、auth 等模組
│   ├── src/permissions/         # 角色與預設權限點目錄
│   └── scripts/                 # create-admin、seed-demo、型號目錄同步等腳本
├── frontend-admin/              # React 18 + TypeScript + Vite + Tailwind CSS 4 統一管理端
├── ocr/                         # 報價單 OCR 輔助 Python 服務（PDF/PNG/JPEG）
├── scripts/                     # deploy.sh 部署、deploy-seed.sh 型號目錄 fixture、檢查腳本
├── docs/                        # 公開文件、假勤制度文件與 wiki 使用說明
├── docs-api/                    # 考勤介面設計文件、AI Agent 工單 Skill 分發套件
├── specs/                       # 歷史功能規格存檔
├── AGENTS.md                    # 公開部署、權限與發布工作流約定
├── CONTEXT.md                   # 業務領域術語與統一語言定義
└── README.md
```

## 本地啟動

### 環境依賴

- Node.js 22+ 與 npm
- MySQL 8 / MariaDB 10.6+
- 選用：Python 3（`ocr/server.py` 報價 OCR 服務）
- 選用：相容 OpenAI 介面的大模型服務（AI 報價辨識、報價輔導、智能報表 AI 問數、AI 運營總結）

### 後端

```bash
cd backend
npm install
cp .env.example .env   # 依需求修改 DB_HOST / DB_USER / DB_PASSWORD / JWT_SECRET 等
npm start
```

預設 API 位址：`http://127.0.0.1:3000/api/v1`（健康檢查 `GET /api/v1/health` 回傳 `{"ok":true}`）。

資料庫初始化：包含 `ensure*` 惰性遷移邏輯，基礎建表可參考 [backend/schema.sql](backend/schema.sql)。

建立管理員與寫入演示資料：

```bash
cd backend
ADMIN_PASSWORD='replace-with-a-strong-password' npm run create-admin
SEED_DEMO_PASSWORD='replace-with-a-strong-password' node scripts/seed-demo.js
```

選用 AI / OCR 設定（未設定時基礎工單／客戶等功能不受影響）：

- AI 模型：可在管理端「系統設定」頁面填寫（資料庫值優先），或設定環境變數 `AI_API_URL`、`AI_API_KEY`、`AI_MODEL`；報價 AI 辨識另受 `AI_QUOTE_RECOGNITION_ENABLED` 開關控制。
- OCR 服務：部署 `ocr/` 服務後設定後端環境變數 `MR_OCR_URL` 指向該服務。

### 管理端（統一入口）

```bash
cd frontend-admin
npm install
VITE_API_BASE_URL=http://127.0.0.1:3000/api/v1 npm run dev
```

`VITE_BASE_PATH` 可指定部署子路徑（預設 `/`）。工程師登入後開啟左側「工單填寫」；客戶遠端簽署透過公開連結 `/customer-signature/:token` 開啟。

## 測試與建置檢查

根目錄提供統一檢查入口：

```bash
npm install
npm run check     # tsc 型別檢查 + dependency-cruiser 邊界 + 複用檢查 + 後端語法檢查
npm test          # check + 前端 MR 表單邏輯測試 + 後端完整測試套件
```

也可分端個別執行：

```bash
cd backend && npm run check
cd frontend-admin && npx tsc --noEmit
cd frontend-admin && npm run build
```

## 部署

真實 SSH 目標、遠端目錄、網域、Cookie 網域與 CORS 白名單屬於私有部署資訊，不寫入公開倉庫。請放在 `AGENTS.local.md`、`docs/deploy.local.md`、本地 `scripts/deploy.local.env` 以及各端 `.env.local` / `.env.production` 檔案。

部署腳本從 shell 環境或本地 `scripts/deploy.local.env` 讀取設定，支援以 `DEPLOY_<PROFILE>_*` 定義多套命名環境：

| 變數 | 說明 |
|---|---|
| `DEPLOY_SSH_TARGET` | SSH 主機別名或目標 |
| `DEPLOY_REMOTE_ROOT` | 遠端專案根目錄 |
| `DEPLOY_BACKEND_RELATIVE` | 後端目錄相對遠端根目錄位置，預設 `app/backend` |
| `DEPLOY_SITE_RELATIVE` | 前端站點目錄相對遠端根目錄位置，預設 `app/site` |
| `DEPLOY_BACKEND_CONTAINER` | 後端容器名（`deploy-seed.sh` 或健康檢查用） |
| `DEPLOY_PROJECT_SLUG` | 臨時封存檔名前綴，預設 `oms-platform` |
| `DEPLOY_BRANCH` | Git 部署分支，預設目前分支 |
| `CORS_ALLOWED_ORIGINS` | 後端允許的 Origin 白名單，逗號分隔 |
| `SESSION_COOKIE_DOMAIN` | 跨子網域共享登入狀態時設定 |
| `DEPLOY_REQUIRE_MAIN` | 設為 `1` 時強制要求目前分支為已同步的 `main` |

常用指令：

```bash
bash scripts/deploy.sh <profile> all
bash scripts/deploy.sh <profile> backend
bash scripts/deploy.sh <profile> admin
bash scripts/deploy.sh <profile> unlock
bash scripts/deploy-seed.sh
```

### 發布流程與限制

- **分支保護**：`main` 禁止直接 push 與 force push，所有變更透過短命分支（`feat/...` / `fix/...`）+ Pull Request（`--merge`）合入。
- **先測試後生產**：feature 分支先部署測試服驗收，驗收通過並合入 `main` 後才部署生產（受保護 profile 有腳本硬檢查）。
- **不自動提交**：`deploy.sh` 會先推送目前分支到 GitHub，工作區有未提交變更會直接報錯退出。
- **部署鎖**：目標伺服器寫入 `.deploy-lock`（預設 12 小時過期），鎖未過期且屬於其他分支時拒絕部署；同分支自動續期，`main` 自然接管。
- **版本號自動注入**：管理端版本號由 `deploy.sh` 建置時自動注入 `VITE_APP_VERSION`（格式 `YY.MMDD.HHmm`），無需手改 `package.json` / `app.ts` fallback。
- **提交規範**：提交訊息使用中文，一行主題概括動作與對象；按邏輯單元拆分提交。

部署後腳本本身不做健康檢查，請在伺服器上驗證：

```bash
docker ps --filter name=backend --format '{{.Status}}'
docker logs --tail 20 <backend-container-name>
docker exec <backend-container-name> wget -qO- http://127.0.0.1:3000/api/v1/health
# 期望回傳 {"ok":true}
```

資料庫結構變更透過程式內的 `ensure*` 惰性遷移函式執行，無獨立遷移工具。撰寫時注意 `query()` 直接回傳 rows，而 `connection.execute()` 回傳 `[rows, fields]`。

## 角色與權限

系統內建 14 種角色（完整預設權限見 `backend/src/permissions/catalog.js`，並可在「成員與角色」中按權限點調整）：

| 角色識別 | 名稱 | 預設權限概況 |
|---|---|---|
| `admin` | 管理員 | 全部權限，含角色權限矩陣設定、假勤終審與系統設定 |
| `assistant` | 助理 | 工單派發／處理、客戶與設備維護、MR 建立與跟單、假勤審批等 |
| `assistant_supervisor` | 助理主管 | 助理範圍業務管理、假勤審批／彙總與終審、MR 可見範圍擴展 |
| `dispatcher` | 調度 | 工單派發／處理、客戶設備維護、成員檢視 |
| `operations_director` | 營運負責人 | 全部工單檢視與審批、運營總覽、客戶資產、稽核與設定、MR 簽核 |
| `engineering_supervisor` | 工程主管 | 全部工單檢視／派單、本人工單填寫、MR 檢視與簽核、值班津貼管理與申請 |
| `administrative_supervisor` | 行政主管 | 業務資料唯讀（不可派單／編輯／刪除）；依預設矩陣負責假勤審批與行政終審、MR 作廢審批 |
| `sales_supervisor` | 業務主管 | 業務團隊客戶／工單檢視、MR 簽核與可見範圍、假勤審批等 |
| `sales` | 業務 | 本人客戶與工單檢視、MR 建立／編輯與節點簽核、客戶合併 |
| `engineer` | 工程師 | 預設進入「工單填寫」；介面按本人過濾（前端帶 `?mine=1`，後端對應 `effectiveEngineerId`）；可刪除派給本人的 draft/assigned/rejected 工單、作廢本人已結案工單（產品有意設計） |
| `purchaser` | 採購 | MR 檢視、採購單號填寫與採購處理 |
| `driver` | 司機 | 運營總覽檢視、提交加班申請（僅加班）及本人密碼／資料自助 |
| `finance` | 財務 | 運營總覽、客戶與設備唯讀；可提交假勤申請 |
| `import_export` | 進出口 | 運營總覽、客戶與設備唯讀；可提交假勤申請 |

## 隱私與截圖規範

本倉庫為公開倉庫，請勿在 README、Issue 或提交截圖中暴露真實營運資料。必須替換、打碼或刪除的內容包括：

- 客戶名稱／簡稱、聯絡人、電話、電子郵件、詳細地址、經緯度與地圖客戶點位
- 工單編號、服務描述中的客戶資訊、內部備註與審核意見
- 設備序號、資產編號、內網 IP／主機名、客戶合約號／PO 號與價格成本金額
- 員工與工程師真實姓名、電子郵件別名、頭像、手機號碼與手寫簽名
- 稽核日誌明細、上傳檔案名、Token、Cookie、密碼、API Key、`.env` 內容與內部伺服器 IP/SSH 別名

公開 README 建議優先使用：統一登入頁、純演示資料清單／表單，或對測試服頁面做整頁文字替換 + 實心遮罩後的截圖。發布前請逐張人工複核。

## 授權與維護

OMS Platform 是依據 **GNU General Public License v3.0（GPL-3.0）** 發布的開放原始碼軟體（見 [LICENSE.md](LICENSE.md)）。您可以在 GPL-3.0 條款下使用、學習、修改與再發布本軟體；任何修改版或再發布版本都必須繼續遵循 GPL-3.0 授權並依要求提供原始碼。

公開部署與權限約定見 [AGENTS.md](AGENTS.md)；領域統一術語見 [CONTEXT.md](CONTEXT.md)。
