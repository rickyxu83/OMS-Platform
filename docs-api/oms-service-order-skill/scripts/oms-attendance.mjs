#!/usr/bin/env node
/**
 * OMS 假勤（请假）助手（零第三方依赖，Node 18+）
 *
 * 环境变量：
 *   OMS_BASE_URL         必填，如 https://oms.example.com
 *   OMS_API_TOKEN        必填，oms_pat_...（权限 attendance:create）
 *   OMS_ADMIN_BASE_PATH  可选，如测试服 /admin，生产留空
 *
 * 用法：
 *   node oms-attendance.mjs create-leave < payload.json     # 建请假草稿（创建即草稿，不进审批）
 *   node oms-attendance.mjs submit <id>                     # 提交草稿进审批链
 *   node oms-attendance.mjs delegates                       # 查可选代理人（2026-12-07 实测：attendance:create 令牌 403，未放行）
 *
 * payload.json（create-leave）：
 *   {"requestType":"leave","leaveType":"personal","startAt":"2026-12-10 09:00","endAt":"2026-12-10 18:00","hours":8,"reason":"...","delegateEmployeeId":8}
 *   leaveType 取值：annual（特休）/ sick（病假）/ personal（事假）/ marriage（婚假）/ bereavement（丧假）
 *   delegateEmployeeId 必填（请假/调休），不能是本人；司机豁免
 */
const baseUrl = String(process.env.OMS_BASE_URL || '').trim().replace(/\/+$/, '')
const apiToken = String(process.env.OMS_API_TOKEN || '').trim()
// 默认代理人（jian 2026-12-07 定）：吴佳；id 需预先配置（GET /attendance/delegates 对令牌 403 无法运行时解析）
const defaultDelegateName = String(process.env.OMS_DEFAULT_DELEGATE_NAME || '吴佳').trim()
const defaultDelegateId = Number(process.env.OMS_DEFAULT_DELEGATE_ID || 0) || null

function requireEnv() {
  if (!baseUrl) throw new Error('缺少环境变量 OMS_BASE_URL')
  if (!apiToken) throw new Error('缺少环境变量 OMS_API_TOKEN')
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').trim()
}

async function apiRequest(method, path, body = undefined) {
  requireEnv()
  const headers = { Authorization: `Bearer ${apiToken}` }
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  })
  const text = await response.text()
  let parsed = null
  try {
    parsed = text ? JSON.parse(text) : null
  } catch {
    parsed = { raw: text }
  }
  if (!response.ok) {
    const message = parsed?.error?.message || parsed?.message || `HTTP ${response.status}`
    const error = new Error(message)
    error.status = response.status
    error.body = parsed
    throw error
  }
  return parsed
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log([
      '用法:',
      '  node oms-attendance.mjs create-leave < payload.json   # 建请假草稿',
      '  node oms-attendance.mjs submit <id>                   # 提交草稿进审批',
      '  node oms-attendance.mjs delegates                     # 查可选代理人（令牌未放行，403）',
    ].join('\n'))
    return
  }

  if (cmd === 'create-leave') {
    const raw = await readStdin()
    if (!raw) throw new Error('请通过 stdin 传入请假 JSON')
    const payload = JSON.parse(raw)
    // 默认代理人：未显式传 delegateEmployeeId 时，按默认配置（吴佳）补齐；未配置 id 则报错提示
    if (payload.delegateEmployeeId === undefined || payload.delegateEmployeeId === null) {
      if (defaultDelegateId) {
        payload.delegateEmployeeId = defaultDelegateId
        console.error(`[默认代理人] 未显式指定代理人，按默认配置 ${defaultDelegateName}（id=${defaultDelegateId}）补齐`)
      } else {
        throw new Error(`未指定代理人（delegateEmployeeId）。默认代理人为 ${defaultDelegateName}，请配置 OMS_DEFAULT_DELEGATE_ID 或在 payload 中显式传入。`)
      }
    }
    const data = await apiRequest('POST', '/api/v1/attendance/requests', payload)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'submit') {
    const id = String(rest[0] || '').trim()
    if (!id) throw new Error('用法：node oms-attendance.mjs submit <id>')
    const data = await apiRequest('POST', `/api/v1/attendance/requests/${encodeURIComponent(id)}/submit`)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'delegates') {
    const data = await apiRequest('GET', '/api/v1/attendance/delegates')
    console.log(JSON.stringify(data, null, 2))
    return
  }

  throw new Error(`未知命令：${cmd}（--help 查看用法）`)
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.message, status: error.status, body: error.body }, null, 2))
  process.exit(1)
})
