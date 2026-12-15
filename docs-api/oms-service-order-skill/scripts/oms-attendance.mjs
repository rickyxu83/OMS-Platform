#!/usr/bin/env node
/**
 * OMS 假勤（请假/加班）助手（零第三方依赖，Node 18+）
 *
 * 环境变量：
 *   OMS_BASE_URL         可选，默认正式服 https://oms.starkgrp.com
 *   OMS_API_TOKEN        必填，oms_pat_...（权限 attendance:create）
 *   OMS_ADMIN_BASE_PATH  可选，如测试服 /admin，生产留空
 *
 * 用法：
 *   node oms-attendance.mjs create-leave < payload.json     # 建请假草稿（创建即草稿，不进审批）
 *   node oms-attendance.mjs submit <id>                     # 提交草稿进审批链
 *   node oms-attendance.mjs delegates                       # 查可选代理人（运行时解析默认代理人吴佳）
 *   node oms-attendance.mjs overtime-check                  # 查本人可申请加班的工单（含段预览）
 *   node oms-attendance.mjs apply-overtime <orderId>        # 提交加班申请（一步进审批，无草稿态）
 *   node oms-attendance.mjs my-requests                     # 查我的申请列表（scope=mine）
 *   node oms-attendance.mjs request <id>                    # 查我的申请详情
 *   node oms-attendance.mjs withdraw <id>                   # 撤回申请（组联动整批）
 *   node oms-attendance.mjs delete-request <id>             # 删除申请（仅草稿/已撤回状态可删）
 *   node oms-attendance.mjs update                          # 更新技能包
 *   node oms-attendance.mjs update --rollback               # 回滚到最近一份备份
 *
 * payload.json（create-leave）：
 *   {"requestType":"leave","leaveType":"personal","startAt":"2026-12-10 09:00","endAt":"2026-12-10 18:00","hours":8,"reason":"...","delegateEmployeeId":8}
 *   leaveType 取值：annual（特休）/ sick（病假）/ personal（事假）/ marriage（婚假）/ bereavement（丧假）
 *   delegateEmployeeId 必填（请假/调休），不能是本人；司机豁免
 */
import { createRequire } from 'module'
const require = createRequire(import.meta.url)
const { checkUpdate: rawCheckUpdate, update, rollback } = require('./lib/skill-update.cjs')
// 静默防护：只吞网络/未知异常；「版本过低」报错穿透（用户必须更新才能用），updateAvailable 提示到 stderr
const checkUpdate = async () => {
  try {
    await rawCheckUpdate()
  } catch (error) {
    // 网络/未知异常静默放行；「版本过低」报错穿透（用户必须更新）
    if (error?.message && error.message.includes('版本过低')) {
      console.error(JSON.stringify({ updateRequired: { current: error.message.match(/当前 ([\d.]+)/)?.[1], minCompatible: error.message.match(/最低兼容 ([\d.]+)/)?.[1], message: error.message } }))
      throw error
    }
    // updateAvailable 已由 rawCheckUpdate 输出到 stderr（结构化提示），此处不重复
  }
}
const DEFAULT_BASE_URL = 'https://oms.starkgrp.com'
const baseUrl = String(process.env.OMS_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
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
      '  node oms-attendance.mjs delegates                     # 查可选代理人（运行时解析默认代理人吴佳）',
      '  node oms-attendance.mjs overtime-check                # 查本人可申请加班的工单（含段预览）',
      '  node oms-attendance.mjs apply-overtime <orderId>      # 提交加班申请（一步进审批，无草稿态）',
      '  node oms-attendance.mjs my-requests                   # 查我的申请列表（scope=mine）',
      '  node oms-attendance.mjs request <id>                  # 查我的申请详情',
      '  node oms-attendance.mjs withdraw <id>                 # 撤回申请（组联动整批）',
      '  node oms-attendance.mjs delete-request <id>           # 删除申请（仅草稿/已撤回状态可删）',
    ].join('\n'))
    return
  }

  // update 命令不做自检（它本身就是更新入口）；其余业务命令每天首次自检
  if (cmd === 'update') {
    const rollbackFlag = rest.includes('--rollback')
    if (rollbackFlag) {
      const result = rollback()
      console.log(JSON.stringify({ ok: true, action: 'rollback', restored: result.restored }, null, 2))
    } else {
      const result = await update()
      console.log(JSON.stringify({ ok: true, action: 'update', oldVersion: result.oldVersion, newVersion: result.newVersion }, null, 2))
    }
    return
  }

  // 每天首次运行业务命令时自检：发现新版只提示不自动安装；网络失败静默放行
  await checkUpdate()

  if (cmd === 'create-leave') {
    const raw = await readStdin()
    if (!raw) throw new Error('请通过 stdin 传入请假 JSON')
    const payload = JSON.parse(raw)
    // 默认代理人：未显式传 delegateEmployeeId 时，运行时按姓名从代理人列表解析默认代理人（吴佳）；
    // 解析不到时报错并列候选，不许静默换人（jian 2026-12-07 定）
    if (payload.delegateEmployeeId === undefined || payload.delegateEmployeeId === null) {
      const delegates = await apiRequest('GET', '/api/v1/attendance/delegates')
      const items = Array.isArray(delegates?.items) ? delegates.items : []
      const match = items.find((item) => String(item?.employeeName || item?.name || '') === defaultDelegateName)
      if (match?.id) {
        payload.delegateEmployeeId = Number(match.id)
        console.error(`[默认代理人] 未显式指定代理人，按姓名解析默认代理人 ${defaultDelegateName}（id=${match.id}）补齐`)
      } else {
        const candidates = items.map((item) => `${item?.employeeName || item?.name}(id=${item?.id})`).join('、') || '（无可选代理人）'
        throw new Error(`默认代理人 ${defaultDelegateName} 不在可选列表。候选代理人：${candidates}。请明确指定 delegateEmployeeId 或联系 jian 确认代理人。`)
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

  if (cmd === 'my-requests') {
    const qs = new URLSearchParams({ scope: 'mine' })
    const status = rest.find((a) => a.startsWith('--status='))?.split('=')[1]
    const requestType = rest.find((a) => a.startsWith('--type='))?.split('=')[1]
    if (status) qs.set('status', status)
    if (requestType) qs.set('requestType', requestType)
    const data = await apiRequest('GET', `/api/v1/attendance/requests?${qs.toString()}`)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'request') {
    const id = String(rest[0] || '').trim()
    if (!id) throw new Error('用法：node oms-attendance.mjs request <id>')
    const data = await apiRequest('GET', `/api/v1/attendance/requests/${encodeURIComponent(id)}`)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'withdraw') {
    const id = String(rest[0] || '').trim()
    if (!id) throw new Error('用法：node oms-attendance.mjs withdraw <id>')
    const reason = rest.find((a) => a.startsWith('--reason='))?.split('=')[1]
    const data = await apiRequest('POST', `/api/v1/attendance/requests/${encodeURIComponent(id)}/withdraw`, reason ? { reason } : undefined)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'delete-request') {
    const id = String(rest[0] || '').trim()
    if (!id) throw new Error('用法：node oms-attendance.mjs delete-request <id>')
    const data = await apiRequest('DELETE', `/api/v1/attendance/requests/${encodeURIComponent(id)}`)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'delegates') {
    const data = await apiRequest('GET', '/api/v1/attendance/delegates')
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'overtime-check') {
    // 列出本人近 5 个工作日内已提交、且尚无有效加班申请的工单（含段预览）
    const data = await apiRequest('GET', '/api/v1/attendance/overtime/service-orders')
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'apply-overtime') {
    const orderId = String(rest[0] || '').trim()
    if (!orderId) throw new Error('用法：node oms-attendance.mjs apply-overtime <orderId>')
    const body = {}
    // 可选 segmentKey（travel_out/travel_back/work/travel）与 travelOverrides（多工程师工单自报往返时间）
    const segmentKey = rest.find((a) => a.startsWith('--segment='))?.split('=')[1]
    if (segmentKey) body.segmentKey = segmentKey
    const departure = rest.find((a) => a.startsWith('--departure='))?.split('=')[1]
    const returnAt = rest.find((a) => a.startsWith('--return='))?.split('=')[1]
    if (departure) body.departureAt = departure
    if (returnAt) body.returnAt = returnAt
    // overtimeResult：work 段必填（comp_time 转调休 / pay 折现），travel 段后端强制 comp_time；未指定默认 comp_time
    const resultOpt = rest.find((a) => a.startsWith('--result='))?.split('=')[1]
    const overtimeResult = resultOpt || 'comp_time'
    if (!['comp_time', 'pay'].includes(overtimeResult)) throw new Error('--result 取值仅支持 comp_time 或 pay')
    body.overtimeResult = overtimeResult
    console.error(`[加班处理结果] 使用 overtimeResult=${overtimeResult}${resultOpt ? '（显式指定）' : '（默认）'}；路上段后端固定 comp_time`)
    const data = await apiRequest('POST', `/api/v1/attendance/overtime/service-orders/${encodeURIComponent(orderId)}/apply`, body)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  throw new Error(`未知命令：${cmd}（--help 查看用法）`)
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.message, status: error.status, body: error.body }, null, 2))
  process.exit(1)
})
