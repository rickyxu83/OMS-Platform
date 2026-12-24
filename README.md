# OMS Platform

<p align="right">
  <strong>🌐 English</strong> ·
  <a href="./README.zh-CN.md">🇨🇳 简体中文</a> ·
  <a href="./README.zh-TW.md">🌏 繁體中文</a>
</p>

OMS Platform (运维智管) is an open-source, full-stack operations management platform for field service, after-sales support, customer asset tracking, and internal business workflows. It uses a unified admin workspace with a built-in engineer **Service Report** entry, covering **service orders, Material Requisition (MR) approvals, inspection plans, attendance (beta), customer & device assets, and smart reports**.

![Operations Dashboard](docs/screenshots/dashboard.png)

> **Feature & Release Status (as of 2026-12)**
>
> | Module | Status | Notes |
> | --- | --- | --- |
> | Service Orders / Service Report / Customer & Device Assets / Maintenance Parties | Live | Running on `main` and in production |
> | Material Requisition (MR) | Live | Quotation import & recognition, e-approval workflow, void approvals, purchase entry, archive/PDF output are in production |
> | Inspection Schedules | Live | Recurring plans, due-order generation, and overdue email alerts are in production |
> | Attendance (假勤管理) | **Beta (in production)** | Merged into `main` and open for internal beta on production; tagged `内测` in the sidebar. Rules and UX are still being refined |
> | Smart Reports / AI Ops Summary / AI Quotation Recognition & Quote Coach | Live (AI requires model config) | Routes are live; AI features only work after configuring an AI model endpoint (System Settings or `AI_*` env vars) |
> | **ERP Integration** | **Local test environment only — NOT live** | Developed on unmerged branch `feat/erp-integration` (not yet merged into `main` as of Dec 2026). Verified end-to-end **only in an isolated on-premises test setup** (local OMS test instance + Oracle 9i ERP test database). **Not deployed to cloud test or production, and never connected to the production ERP.** See the dedicated section below. |

## Interface Preview

> All screenshots below were taken on the **cloud test server** (note the test-environment banner). Customer names, contacts, ticket numbers, amounts, signatures, and map locations are replaced with fictional demo values or solid masks — no production customer data is shown.

<table>
  <tr>
    <td width="50%"><b>Service Orders</b><br/><img src="docs/screenshots/service-orders.png" alt="Service orders"/></td>
    <td width="50%"><b>New On-site Service Record</b><br/><img src="docs/screenshots/service-report-new.png" alt="New service report"/></td>
  </tr>
  <tr>
    <td width="50%"><b>Material Requisition (MR) List</b><br/><img src="docs/screenshots/mr-list.png" alt="MR list"/></td>
    <td width="50%"><b>MR Approval Document Preview</b><br/><img src="docs/screenshots/mr-preview.png" alt="MR approval preview"/></td>
  </tr>
  <tr>
    <td width="50%"><b>Inspection Schedules</b><br/><img src="docs/screenshots/inspection-schedules.png" alt="Inspection schedules"/></td>
    <td width="50%"><b>Attendance (Beta)</b><br/><img src="docs/screenshots/attendance.png" alt="Attendance"/></td>
  </tr>
  <tr>
    <td width="50%"><b>Customer Profiles</b><br/><img src="docs/screenshots/customers.png" alt="Customers"/></td>
    <td width="50%"></td>
  </tr>
</table>

## User Guide

- [English user guide](docs/wiki/user-guide.en.md)
- [中文使用说明](docs/wiki/user-guide.md)
- [简体中文使用说明](docs/wiki/user-guide.zh-CN.md)
- [繁體中文使用說明](docs/wiki/user-guide.zh-TW.md)

> The wiki guides mainly cover early work-order workflows. For newer modules such as MR, Attendance, and Smart Reports, this README and the current UI are the more up-to-date reference.

## Key Features

### 1. Service Orders & Service Records

- **Three service modes**: on-site, remote, and internal office work. On-site orders support four service modules: **repair/troubleshooting, installation, inspection, and parts replacement**; remote and internal orders expose the applicable modules per scenario.
- **Dispatched + self-reported orders**: create and assign orders ahead of time, or let engineers self-report completed work (creating both the order and service record). Self-reports support draft saving and draft composition.
- **Multi-engineer collaboration & timeline tracking**: multiple participating engineers co-edit one service record, each recording their own work details and departure/arrival/return timestamps.
- **Customer signature & closure loop**: on-site signature capture, shareable time-limited customer signing link, or reuse of a historical signature with explicit customer permission. Remote and internal records do not require customer signatures. Orders close once the service record is submitted and required signatures are completed — no extra supervisor approval is required to close.
- **Documents & exports**: engineer signature onboarding, public customer-signature links (`/customer-signature/:token`), PDF service-record generation with page continuation, attachments, and Excel exports.
- **AI Agent Service Order Skill**: a distributable agent skill lives in `docs-api/oms-service-order-skill/`. Compatible AI agents can turn natural-language dictation into OMS service-order drafts (homophone-aware customer matching, time-block inference, concise titles, one-click review links). The backend serves the signed skill package and update payloads via `/api/v1/skill`.

### 2. Material Requisition (MR)

- **Quotation import & recognition**: upload supplier or sales quotations for structured parsing via an optional Python OCR service (`ocr/`) plus configurable AI vision/text model recognition. Extracts item names, part numbers, quantities, unit prices, tax rates, and vendors, with configurable recognition rules and feedback accumulation.
- **Manual pricing mode**: fallback manual line-item entry when no quotation file is available or manual pricing is preferred.
- **Compliance & margin checks**: submission validates delivery dates, purchasing/invoicing fields, and gross-margin consistency. Includes an AI **Quote Coach** for conversational pricing guidance and rule distillation (requires AI configuration).
- **Full e-approval lifecycle**: draft, in review, void-review, approved, rejected, and voided states; supports approve, reject, withdraw, reassign sales owner, manual & scheduled reminder nudges, and a dedicated **void-request approval** flow.
- **Contract, purchasing & archival output**: contract number entry, purchase order number entry and purchase task assignment, signing-entity management, customizable layout/print rules, online approval document preview, archiving, and PDF output.

### 3. Attendance (假勤管理, Beta)

- **Requests**: leave, overtime (including batch overtime; driver role restricted to overtime), and compensatory time-off. Configurable leave types; marriage and bereavement leave measured in continuous calendar days.
- **Balances & calendars**: annual-leave entitlement tiers, leave balance ledger, automatic statutory holiday syncing (including makeup workdays), and triple-pay holiday rules.
- **Approval chains & delegation**: role-rule-based approval steps with administrative final approval, same-department-unit proxies/delegates, withdrawal before final approval, resubmission after rejection, and email notifications.
- **Reporting**: request details, monthly summaries and attendance report exports, team calendar, and employee balance management.
- **Duty allowances & API**: engineer duty-allowance monthly batches with submission and admin final review; HTTP APIs and API-token based leave/overtime submission (design docs in `docs-api/`).

### 4. Inspection Schedules

- **Recurring plans & assignments**: define repeating inspection schedules per customer and device group, with validity periods and multiple engineer-specific assignments.
- **Order generation & alerts**: generate due inspection work orders manually ("生成到期巡检单") or via background cron jobs, with overdue reminder emails. Deleting a plan unlinks its orders — historical inspection orders are never deleted with the plan.

### 5. Customer, Device & Maintenance Assets

- **Customer profiles**: company info, multiple contacts, delivery addresses with map lookup (AutoNavi / AMap), customer merging and former-name matching, business registration info comparison block, sales owner and tier tags.
- **Device assets**: serial numbers, dual-date warranty tracking (`docs/warranty-dual-date-design.md`), installation-source order traceability, parts replacement linkage, and Excel bulk import/merge matching.
- **Maintenance parties & model catalog**: third-party/OEM maintenance vendor directory; device model catalog with multi-keyword search, alias normalization, and H3C / HPE / NetBox fixture sync (`scripts/deploy-seed.sh`).

### 6. Dashboard, Smart Reports & Tech Intelligence

- **Operations dashboard**: daily/monthly service & customer KPIs, customer geo-distribution map, recent orders, unified approval task center, and AI ops summary.
- **Smart Reports**: natural-language reporting over whitelisted datasets. The AI only outputs structured JSON (dataset/filters/group-by/metrics) that the backend validates and executes — it never writes raw SQL. Supports multiple business datasets, period comparisons, detail drill-downs, subscriptions, and Excel export.
- **Tech Intelligence**: CVE vulnerability and customer-news aggregation with severity/vendor filters, subscription review, source-health indicators, and engineer false-positive feedback.

### 7. Security, Permissions & Personalization

- **Unified auth**: email/alias + password login, WebAuthn / Passkey sign-in, device-authorization approval flow, login rate limiting and account lockout, forced initial password change, and engineer signature onboarding.
- **Granular RBAC**: 14 built-in roles and fine-grained permission points. Defaults live in `backend/src/permissions/catalog.js` and can be customized online in **Members & Roles** (persisted in the database).
- **Audit & API tokens**: audit logs (request path, actor, IP geolocation), announcements, and self-service personal API tokens with revoke support for external scripts and AI agents.
- **UI & i18n**: Simplified Chinese / Traditional Chinese (OpenCC) / English UI switching, multiple themes and page-effect styles, cross-device sidebar collapse state synced per account, and mobile-responsive layouts.

## ERP Integration (Local Testing Only — Not Live)

> **Disclaimer**: Everything in this section describes **verification results inside an isolated local test environment**. It is **not** deployed on cloud test or production, and does **not** touch the production ERP. The code lives on the unmerged feature branch `feat/erp-integration`.

### What Has Been Tested Locally

In an isolated intranet setup (local OMS test instance connected only to an Oracle 9i ERP **test** database VM):

- **Read-only mirror collector (sidecar)**: a standalone Java 17 + ojdbc JDBC collector syncs customer master data, employee/department records, purchase order lines, and shipment lines into OMS `erp_raw_*` mirror tables (business-role `SET ROLE`, full-table `row_hash` change detection, sync run logs, and master switch `ERP_SYNC_ENABLED`). The inventory mirror was removed by product decision.
- **ERP lookup & customer alignment**: ERP lookup pages for customers, purchase lines, shipment lines, and employee numbers, with per-table health indicators and data-freshness timestamps. Side-by-side candidate profiles with recommendation scoring, manual confirm/reject alignment, on-demand customer import, and multi-site mapping to one ERP customer ID.
- **Employee number & zone mapping**: automatic matching of OMS users to ERP employee numbers by normalized name (unique match auto-binds; ambiguous/unmatched cases handled manually; password column excluded from mirroring), plus automatic default department zone derivation.
- **Work-order completion write-back (CAL/CALL)**: on completion, writes an ERP service repair record and stores the returned ERP number on the OMS order. Division derived from engineer history; travel timestamps written only for on-site orders. Deterministic pre-check failures (unbound customer, missing employee number) block submission *before* burning an ERP sequence number. Both standard transitions and self-report completion paths are covered and verified locally.
- **MR control number (CTL) generation & void sync**: submitting an MR generates the ERP control number (`COM_CTL`) first and fills it back into OMS before entering approval (idempotent reuse on resubmission, primary-key collision retry). Voiding an order in OMS marks the ERP row invalid (`CTL_VALIDATE=2`, never deletes rows) with audit trigger trails.
- **Offline Outbox queue**: when the ERP link is down, work orders still submit successfully and queue for background write-back (clearly distinguished from pre-check rejection); once connectivity recovers, queued items are retried automatically and ERP numbers filled back. Offline MRs stay in a "pending control number" state and auto-advance into approval after recovery. Idempotency guards prevent duplicate ERP records on retries.
- **Token full-proxy mode (local test switch only)**: `OMS_TOKEN_SUBMIT_ENABLED` allows PAT tokens to act with full owner permissions for testing MR/order API submission (still subject to validation and audit). Disabled by default outside that local setup.

### Still Pending Before Any Production Rollout

- Branch `feat/erp-integration` has not been merged into `main` or deployed to cloud environments.
- **Network tunnel not built**: target production topology is cloud OMS → Tencent Cloud VPN gateway ↔ on-prem FortiGate (IPsec VPN) → intranet mirror/writer services. Local tests used direct LAN connectivity; the VPN is not yet implemented.
- **Least-privilege DB account not switched yet**: write-back tests currently use a test account with a broad business role. The least-privilege account (`OMS_SYNC`) privilege list has been audited and requested from the DBA, but not yet activated.
- Certain ERP field conventions (e.g., downstream `CLOSE='2'` closure steps owned by ERP processes) intentionally stay conservative and need final finance/business sign-off before go-live.

## Project Structure

```text
.
├── backend/                     # Node.js + Express 5 + MySQL/MariaDB API (lazy ensure* schema migrations)
│   ├── src/modules/             # service-orders, mr, attendance, inspection-schedules, report, auth, etc.
│   ├── src/permissions/         # Role and default permission-point catalog
│   └── scripts/                 # create-admin, seed-demo, catalog sync scripts
├── frontend-admin/              # React 18 + TypeScript + Vite + Tailwind CSS 4 unified admin workspace
├── ocr/                         # Optional Python OCR helper for quotation files (PDF/PNG/JPEG)
├── scripts/                     # deploy.sh, deploy-seed.sh, theme & reuse checks
├── docs/                        # Public docs, attendance rules, wiki user guides
├── docs-api/                    # API design docs and AI Agent service-order skill package
├── specs/                       # Historical lightweight feature specs
├── AGENTS.md                    # Public deployment, permission, and release workflow conventions
├── CONTEXT.md                   # Domain glossary (ubiquitous language)
└── README.md
```

## Local Development

### Prerequisites

- Node.js 22+ and npm
- MySQL 8 or MariaDB 10.6+
- Optional: Python 3 + poppler/tesseract tools for `ocr/server.py`
- Optional: OpenAI-compatible LLM endpoint for AI quotation recognition, quote coach, smart-report NL assistant, and AI ops summary

### Backend

```bash
cd backend
npm install
cp .env.example .env   # adjust DB_HOST / DB_USER / DB_PASSWORD / JWT_SECRET etc.
npm start
```

Default API base URL: `http://127.0.0.1:3000/api/v1` (health check: `GET /api/v1/health` → `{"ok":true}`).

Database initialization: lazy `ensure*` migrations run automatically; see [backend/schema.sql](backend/schema.sql) for base schema reference.

Create an admin account and seed lightweight demo data:

```bash
cd backend
ADMIN_PASSWORD='replace-with-a-strong-password' npm run create-admin
SEED_DEMO_PASSWORD='replace-with-a-strong-password' node scripts/seed-demo.js
```

Optional AI / OCR settings (core features work without them):

- AI model: configure in **System Settings** UI (database values take precedence) or via env `AI_API_URL`, `AI_API_KEY`, `AI_MODEL`. AI quotation recognition is gated by `AI_QUOTE_RECOGNITION_ENABLED`.
- OCR service: run the `ocr/` service and point `MR_OCR_URL` at it.

### Admin Frontend (Unified Entry)

```bash
cd frontend-admin
npm install
VITE_API_BASE_URL=http://127.0.0.1:3000/api/v1 npm run dev
```

`VITE_BASE_PATH` sets the deployment sub-path (default `/`). Engineers sign in and open **Service Report (工单填写)**; customer remote signing is handled via public links `/customer-signature/:token`.

## Tests & Build Checks

Run full project checks from the repository root:

```bash
npm install
npm run check     # tsc --noEmit + dependency-cruiser boundaries + reuse check + backend syntax check
npm test          # check + frontend MR form tests + backend test suites
```

Or run checks per package:

```bash
cd backend && npm run check
cd frontend-admin && npx tsc --noEmit
cd frontend-admin && npm run build
```

## Deployment

Real SSH targets, remote paths, domains, cookie domains, and CORS allowlists are private and are **not** committed to this repository. Keep them in `AGENTS.local.md`, `docs/deploy.local.md`, local `scripts/deploy.local.env`, and `.env.local` / `.env.production` files.

Deployment scripts read from shell env or local `scripts/deploy.local.env`, and support multiple named profiles via `DEPLOY_<PROFILE>_*`:

| Variable | Description |
|---|---|
| `DEPLOY_SSH_TARGET` | SSH host alias or target |
| `DEPLOY_REMOTE_ROOT` | Remote project root |
| `DEPLOY_BACKEND_RELATIVE` | Backend path relative to remote root (default `app/backend`) |
| `DEPLOY_SITE_RELATIVE` | Frontend site path relative to remote root (default `app/site`) |
| `DEPLOY_BACKEND_CONTAINER` | Backend container name (used by `deploy-seed.sh` / health checks) |
| `DEPLOY_PROJECT_SLUG` | Temporary archive prefix (default `oms-platform`) |
| `DEPLOY_BRANCH` | Git target branch (default: current branch) |
| `CORS_ALLOWED_ORIGINS` | Allowed CORS origins, comma-separated |
| `SESSION_COOKIE_DOMAIN` | Cookie domain for cross-subdomain login sessions |
| `DEPLOY_REQUIRE_MAIN` | Set `1` to require a synced `main` branch |

Common commands:

```bash
bash scripts/deploy.sh <profile> all
bash scripts/deploy.sh <profile> backend
bash scripts/deploy.sh <profile> admin
bash scripts/deploy.sh <profile> unlock    # release deploy lock if stale
bash scripts/deploy-seed.sh                # deploy device model catalog fixtures
```

### Release Workflow & Guardrails

- **Protected `main`**: direct push and force push are blocked; all changes merge via short-lived branches (`feat/...`, `fix/...`) and Pull Requests (`--merge`).
- **Test first, then prod**: deploy feature branches to the test server for acceptance, merge the PR into `main`, then deploy production from synced `main` (enforced by a script guard on protected profiles).
- **No auto-commit**: `deploy.sh` pushes the current branch to GitHub and aborts if uncommitted changes exist.
- **Deploy lock**: writes `.deploy-lock` on the target server (branch/operator/timestamp/target). Locks expire after 12h by default; same-branch re-deploys renew, `main` takes over naturally.
- **Automatic version stamping**: `deploy.sh` injects `VITE_APP_VERSION` (deploy timestamp `YY.MMDD.HHmm`) at build time. Do not hand-edit `package.json` / `app.ts` fallback versions. Update `backend/package.json` + lockfile only when backend package release semantics change.
- **Commits**: Chinese subject line summarizing action & scope; split commits by logical unit (security, performance, cleanup, feature).

`deploy.sh` does not run post-deploy health checks — verify on the server:

```bash
docker ps --filter name=backend --format '{{.Status}}'
docker logs --tail 20 <backend-container-name>
docker exec <backend-container-name> wget -qO- http://127.0.0.1:3000/api/v1/health
# Expected: {"ok":true}
```

Schema changes use lazy `ensure*` migrations (`CREATE TABLE IF NOT EXISTS` / conditional `ALTER`) rather than a separate migration tool. Note that `query()` returns rows directly while `connection.execute()` returns `[rows, fields]`.

## Roles and Permissions

14 built-in roles (defaults in `backend/src/permissions/catalog.js`, adjustable per permission point in **Members & Roles**):

| Role key | Label | Default permission summary |
|---|---|---|
| `admin` | 管理员 | Full access, including role permission matrix, attendance final review, and settings |
| `assistant` | 助理 | Dispatch/edit work orders, manage customers/devices, create & track MR, attendance approval |
| `assistant_supervisor` | 助理主管 | Assistant-scope management, attendance approval/final review, wider MR visibility |
| `dispatcher` | 调度 | Dispatch/edit work orders, customer/device write, member view |
| `operations_director` | 运营负责人 | All orders view/approval, dashboard, assets, audit & settings, MR approval |
| `engineering_supervisor` | 工程主管 | All work-order view/dispatch, own service report entry, MR view/approval, duty allowance management & requests |
| `administrative_supervisor` | 行政主管 | Business data read-only (no dispatch/edit/delete); attendance approval/final review and MR void approval per default matrix |
| `sales_supervisor` | 业务主管 | Sales-team customer/order view, MR approval & visibility, attendance approval |
| `sales` | 业务 | Own customer & order view, MR create/edit & node-based approval, customer merge |
| `engineer` | 工程师 | Lands on **Service Report**; APIs filter to self (`?mine=1` → `effectiveEngineerId`). May delete own `draft`/`assigned`/`rejected` orders and void own closed orders (intentional product design) |
| `purchaser` | 采购 | MR view and purchase order number entry / purchasing tasks |
| `driver` | 司机 | Dashboard view, overtime-only requests, self-service profile/password |
| `finance` | 财务 | Dashboard and customer/device read-only; can submit attendance requests |
| `import_export` | 进出口 | Dashboard and customer/device read-only; can submit attendance requests |

## Privacy and Screenshot Policy

This is a public repository. Never expose real operational data in READMEs, issues, or screenshots. Mask, replace, or remove:

- Customer names/short names, contacts, phones, emails, addresses, coordinates, and map customer pins
- Work-order numbers, customer references in descriptions, internal notes, and review comments
- Device serial numbers, asset IDs, internal IPs/hostnames, customer PO/contract numbers, and prices/costs
- Employee/engineer real names, email aliases, avatars, phone numbers, and handwritten signatures
- Audit log details, uploaded file names, tokens, cookies, passwords, API keys, `.env` contents, and private server IPs/SSH aliases

Prefer login screens, purely fictional demo lists/forms, or thoroughly sanitized test-server screenshots with solid masks. Always inspect every screenshot manually before publishing.

## License and Maintenance

OMS Platform is released under the **GNU General Public License v3.0 (GPL-3.0)** (see [LICENSE.md](LICENSE.md)). You may use, study, modify, and redistribute it under GPL-3.0 terms; derivative or redistributed versions must retain the same license and provide corresponding source code.

Public deployment and permission conventions: [AGENTS.md](AGENTS.md). Domain glossary: [CONTEXT.md](CONTEXT.md).
