# OMS API 一期改造验证方式（给徐）

> 测试服地址：`https://oms.tinypanel.de`（RackNerd 测试服 `rn`，**与生产服完全隔离**）  
> 对应账号：`ricky.xu@starkgrp.com`（徐坚，`role=engineer`）  
> 已由 API 预先写入的测试草稿 `draftKey`：`b086e6ac-fd8f-4442-8299-9a2981e7bdc6`

---

## 一、在网页端打开 AI 存的草稿并核对字段（最直观验收）

### 1. 打开入口
1. 浏览器访问测试服管理端：`https://oms.tinypanel.de/admin/`，用你的测试服账号 `ricky.xu@starkgrp.com` 登录。
2. 左侧导航进入 **工单填写**（路径 `/admin/service-report`，工程师账号登录后默认即落在此页）。
3. 在页内的「草稿」列表区域，可以看到一条刚由 API 写入的现场服务草稿（客户为 **常熟精元电脑有限公司**）。
4. 点击该草稿进入编辑页（直达深链：  
   `https://oms.tinypanel.de/admin/service-report/new?mode=onsite&draft=1&draftKey=b086e6ac-fd8f-4442-8299-9a2981e7bdc6`）。

### 2. 逐项核对表单字段
打开后请核对以下字段是否完整、无错位、可直接继续编辑或提交：

| 页面区域 / 字段 | 预期显示内容 |
|---|---|
| 服务方式 | **现场服务**（`onsite`） |
| 客户名称 | **常熟精元电脑有限公司**（已关联 `customerId=42`） |
| 客户地址 | `江苏省常熟高新技术产业园朝阳路7号` |
| 联系人 / 电话 | **鲁诗意** / `0512-52922228` |
| 服务事项 | 已勾选 **巡检**（`inspect`） |
| 需求说明（问题描述） | `【API一期自测草稿】例行设备巡检与健康状态检查（验证完成后可直接在草稿列表删除）` |
| 四段服务时间 | 出发 `2026-11-30 09:00` → 到达 `09:45` → 完成 `11:30` → 返回 `12:15` |
| 技术处理记录 | 3 条编号说明文本（含换行） |
| 服务结果 / 说明 | **已解决**（`resolved`） / `设备巡检无异常，运行正常。` |
| 客户确认人 / 签署方式 | **鲁诗意** / 现场签字（`onsite`） |

> 核对完毕后，你可以在草稿列表直接点击删除清理该测试草稿，不会产生正式工单或发送邮件。

---

## 二、在网页端核对审计日志来源标记

1. 用具备 `audit-log.view` 权限的账号（如管理员或工程主管）登录测试服管理端 `https://oms.tinypanel.de/admin/`。
2. 进入 **审计日志** 页面，在关键词搜索框直接输入：`api_token`。
3. 可以看到所有经由 API 令牌发起的写操作与越权拦截记录（含本次自测的 `#75209`–`#75213`），展开详情 JSON 可见：
   - `"authType": "api_token"`
   - `"apiTokenId": <令牌ID>`
   - `"apiTokenName": "<令牌备注名>"`
   - 正常存草稿记录 `statusCode: 200`；草稿令牌尝试调提交端点记录 `statusCode: 403`。

---

## 三、自行签发令牌并用 `curl` 复现验证

> 出于安全考虑，自测所用的临时令牌已吊销，文档中不留明文凭据。需要自己跑 `curl` 时，在本地终端通过 SSH 在测试服签发一枚新令牌即可（明文仅打印一次）。

### 1. 在测试服签发 / 查看 / 吊销令牌

```bash
# 签发一枚一期只读+草稿令牌（默认 90 天，也可 --days 30）
ssh rn "cd /opt/oms-platform-asset-test && docker compose exec -T backend \
  node scripts/issue-api-token.js \
  --user ricky.xu@starkgrp.com \
  --name '徐手动验证令牌' \
  --scopes orders:read,orders:draft \
  --days 30"

# （可选）验证一期拒绝签发 orders:submit（应报错退出）
ssh rn "cd /opt/oms-platform-asset-test && docker compose exec -T backend \
  node scripts/issue-api-token.js \
  --user ricky.xu@starkgrp.com \
  --name '测试拒绝提交权限' \
  --scopes orders:read,orders:submit"

# 查看已有令牌（不显示明文，仅显示前缀与状态）
ssh rn "cd /opt/oms-platform-asset-test && docker compose exec -T backend \
  node scripts/issue-api-token.js --list"

# 吊销指定 ID 令牌（吊销后立刻返回 401）
ssh rn "cd /opt/oms-platform-asset-test && docker compose exec -T backend \
  node scripts/issue-api-token.js --revoke <令牌ID>"
```

拿到输出里的 `plainToken` 后，在当前终端设置环境变量（不要写入 git 或公开文件）：

```bash
export OMS_BASE="https://oms.tinypanel.de"
export OMS_TOKEN="oms_pat_<把签发返回的plainToken粘贴到这里>"
```

### 2. 查客户（自带联系人列表）与查客户设备

```bash
# 查客户（支持中文关键词，每条客户直接附带 contacts 联系人列表）
curl -sS -H "Authorization: Bearer $OMS_TOKEN" \
  "$OMS_BASE/api/v1/customers?keyword=%E7%B2%BE%E5%85%83&pageSize=5" | jq '.items[] | {id, name, contactName, contactPhone, contacts}'

# 查客户设备（示例 customerId=42）
curl -sS -H "Authorization: Bearer $OMS_TOKEN" \
  "$OMS_BASE/api/v1/customers/42/devices" | jq '.items'

# 查可复用客户历史签名
curl -sS -G -H "Authorization: Bearer $OMS_TOKEN" \
  --data-urlencode "customerId=42" \
  --data-urlencode "contactName=鲁诗意" \
  "$OMS_BASE/api/v1/service-orders/customer-signature/latest"
```

### 3. 存草稿 → 读草稿

```bash
# 存一条新草稿（服务端自动生成 draftKey）
SAVE_OUT=$(curl -sS -X PUT \
  -H "Authorization: Bearer $OMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{
    "serviceOrderId": null,
    "payload": {
      "serviceMode": "onsite",
      "customerId": "42",
      "customerName": "常熟精元电脑有限公司",
      "customerAddress": "江苏省常熟高新技术产业园朝阳路7号",
      "contactName": "鲁诗意",
      "contactPhone": "0512-52922228",
      "serviceModules": ["inspect"],
      "serviceType": "inspect",
      "priority": "normal",
      "issueDescription": "curl 手动验证草稿",
      "departureAt": "2026-11-30T09:00",
      "actualStartAt": "2026-11-30T09:30",
      "actualEndAt": "2026-11-30T11:00",
      "returnAt": "2026-11-30T11:30",
      "workContent": "现场巡检正常。",
      "result": "resolved",
      "customerConfirmName": "鲁诗意",
      "customerSignatureMode": "onsite",
      "engineerIds": ["4"]
    }
  }' \
  "$OMS_BASE/api/v1/service-orders/draft/self-report")

echo "$SAVE_OUT" | jq '{id: .item.id, draftKey: .item.draftKey}'
DRAFT_KEY=$(echo "$SAVE_OUT" | jq -r '.item.draftKey')

# 按 draftKey 回读草稿
curl -sS -H "Authorization: Bearer $OMS_TOKEN" \
  "$OMS_BASE/api/v1/service-orders/draft/self-report?draftKey=$DRAFT_KEY" | jq '.item'

# 列出本人全部新建草稿
curl -sS -H "Authorization: Bearer $OMS_TOKEN" \
  "$OMS_BASE/api/v1/service-orders/draft/self-report?all=1" | jq '.items | map({id, draftKey, customerName: .payload.customerName, updatedAt})'

# （测完可顺手删除这条测试草稿）
curl -sS -X DELETE -H "Authorization: Bearer $OMS_TOKEN" \
  "$OMS_BASE/api/v1/service-orders/draft/self-report?draftKey=$DRAFT_KEY"
```

### 4. 验证安全红线：草稿令牌调用提交/越权端点必须返回 `403`

```bash
# 调用新建自报提交端点 → 预期 HTTP 403（缺少 orders:submit）
curl -i -sS -X POST \
  -H "Authorization: Bearer $OMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"customerName":"测试拦截"}' \
  "$OMS_BASE/api/v1/service-orders/self-report"

# 调用编辑自报提交端点 → 预期 HTTP 403（缺少 orders:submit）
curl -i -sS -X PUT \
  -H "Authorization: Bearer $OMS_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"customerName":"测试拦截"}' \
  "$OMS_BASE/api/v1/service-orders/1/self-report"

# 调用其他非白名单模块（如用户列表）→ 预期 HTTP 403（API 令牌无权访问该接口）
curl -i -sS -H "Authorization: Bearer $OMS_TOKEN" \
  "$OMS_BASE/api/v1/users"
```

预期响应体示例：
- `HTTP/2 403` + `{"error":{"message":"API 令牌缺少所需权限范围：orders:submit"}}`
- `HTTP/2 403` + `{"error":{"message":"API 令牌无权访问该接口"}}`

---

## 四、验证新增的「语音同音字客户搜索 + 语义草稿合成（`draft/compose`）」

本次追加增强后，测试服上已额外合成一条带**自动联系人 + 自动复用历史签名（`fileId=333`）+ 关联设备（`H3C S3100V2`）**的精元巡检草稿，可直接点击核对：
- 直达链接：`https://oms.tinypanel.de/admin/service-report/new?mode=onsite&draft=1&draftKey=c95a41ab-a054-47f1-be48-78c487f7f25b`

使用附带的通用 Skill 脚本（`docs-api/oms-service-order-skill/scripts/oms-draft.mjs`）也可以一键复现全链路：

```bash
export OMS_BASE_URL="https://oms.tinypanel.de"
export OMS_API_TOKEN="oms_pat_<你的令牌>"
export OMS_ADMIN_BASE_PATH="/admin"

# 1. 语音同音字搜索「晶圆」→ 自动按拼音命中「精元」并按本人常去排序
node /home/xu/projects/oms/docs-api/oms-service-order-skill/scripts/oms-draft.mjs search-customers "晶圆"

# 2. 传 customerKeyword="晶圆" 调 compose → 返回 needs_confirmation 与候选客户（不瞎猜）
node /home/xu/projects/oms/docs-api/oms-service-order-skill/scripts/oms-draft.mjs compose <<'JSON'
{
  "customerKeyword": "晶圆",
  "serviceMode": "onsite",
  "serviceModules": ["inspect"],
  "issueDescription": "精元例行现场巡检",
  "workContent": "上午现场巡检客户机房设备，运行状态正常，未发现异常。",
  "departureAt": "2026-11-30 09:00",
  "actualStartAt": "2026-11-30 10:00",
  "actualEndAt": "2026-11-30 12:00",
  "returnAt": "2026-11-30 13:00",
  "result": "resolved"
}
JSON

# 3. 确认 customerId=42 后合成草稿（自动带联系人、自动复用历史签名、返回 draftUrl）
node /home/xu/projects/oms/docs-api/oms-service-order-skill/scripts/oms-draft.mjs compose <<'JSON'
{
  "customerId": 42,
  "serviceMode": "onsite",
  "serviceModules": ["inspect"],
  "issueDescription": "常熟精元例行现场巡检",
  "workContent": "上午现场巡检客户机房设备，运行状态正常，未发现异常。",
  "departureAt": "2026-11-30 09:00",
  "actualStartAt": "2026-11-30 10:00",
  "actualEndAt": "2026-11-30 12:00",
  "returnAt": "2026-11-30 13:00",
  "result": "resolved"
}
JSON
```

通用 Agent Skill 文件位于：`docs-api/oms-service-order-skill/SKILL.md`（支持「口述填单」与「上下文排错转工单」双模式，可直接装进 Muse 或其他 Agent 使用）。
