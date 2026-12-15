#!/usr/bin/env node
/**
 * 通用 OMS 工单草稿助手（零第三方依赖，Node 18+）
 *
 * 环境变量：
 *   OMS_BASE_URL         可选，默认正式服 https://oms.starkgrp.com（测试服可显式覆盖）
 *   OMS_API_TOKEN        业务命令必填，oms_pat_...（首次运行 setup 无需填写）
 *   OMS_ADMIN_BASE_PATH  可选，如测试服 /admin，生产留空
 *
 * 用法：
 *   node oms-draft.mjs search-customers <关键词>
 *   node oms-draft.mjs compose < payload.json
 *   node oms-draft.mjs list-drafts
 *   node oms-draft.mjs delete-draft <draftKey>
 *   node oms-draft.mjs update              # 更新技能包（验签验哈希通过后备份旧版并替换）
 *   node oms-draft.mjs update --rollback   # 回滚到最近一份备份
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
const adminBasePath = process.env.OMS_ADMIN_BASE_PATH !== undefined
  ? String(process.env.OMS_ADMIN_BASE_PATH || '').trim()
  : undefined

function requireBaseUrl() {
  if (!baseUrl) throw new Error('缺少环境变量 OMS_BASE_URL')
}

function requireEnv() {
  requireBaseUrl()
  if (!apiToken) throw new Error('缺少环境变量 OMS_API_TOKEN')
}

async function readStdin() {
  const chunks = []
  for await (const chunk of process.stdin) chunks.push(chunk)
  return Buffer.concat(chunks).toString('utf8').trim()
}

async function rawRequest(method, path, body = undefined, { requireToken = true } = {}) {
  if (requireToken) requireEnv()
  else requireBaseUrl()
  const headers = {}
  if (requireToken) {
    headers.Authorization = `Bearer ${apiToken}`
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json'
  }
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

async function apiRequest(method, path, body = undefined) {
  return rawRequest(method, path, body, { requireToken: true })
}

async function publicApiRequest(method, path, body = undefined) {
  return rawRequest(method, path, body, { requireToken: false })
}

// 自动探测前端路径前缀（显式设了 OMS_ADMIN_BASE_PATH 直接采用；未设时探测根路径是否 30x 跳转到 /admin/）
async function resolveAdminBasePath() {
  if (adminBasePath !== undefined) {
    const cleaned = adminBasePath.replace(/\/+$/, '')
    return cleaned ? (cleaned.startsWith('/') ? cleaned : `/${cleaned}`) : ''
  }
  try {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 3000)
    try {
      const resp = await fetch(`${baseUrl}/`, { method: 'HEAD', redirect: 'manual', signal: controller.signal })
      if (resp.status >= 300 && resp.status < 400) {
        const loc = String(resp.headers.get('location') || '').trim()
        const match = loc.match(/^(\/admin)(?:\/|$)/i)
        if (match) return match[1]
      }
    } finally {
      clearTimeout(timer)
    }
  } catch { /* 探测失败默认空前缀 */ }
  return ''
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log([
      '用法:',
      '  node oms-draft.mjs setup [工具名]              # 设备码授权（推荐）：发起→显示短码给用户→轮询→写本地 env 600',
      '  node oms-draft.mjs search-customers <关键词>',
      '  node oms-draft.mjs compose < payload.json',
      '  node oms-draft.mjs list-drafts',
      '  node oms-draft.mjs delete-draft <draftKey>',
      '  node oms-draft.mjs update',
      '  node oms-draft.mjs update --rollback',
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

  if (cmd === 'setup') {
    // 设备码授权完整流程（无需已有 OMS_API_TOKEN）：发起 → 打印可点击直达链接与短码 → 轮询 → 写本地 env 600
    requireBaseUrl()
    const clientName = rest[0] || 'oms-skill'
    const effectiveAdminBasePath = await resolveAdminBasePath()
    const startData = await publicApiRequest('POST', '/api/v1/device-auth/start', {
      clientName,
      adminBasePath: effectiveAdminBasePath,
      publicBaseUrl: baseUrl,
    })
    const authorizeUrl = startData.verifyUrl
      || `${baseUrl}${effectiveAdminBasePath}/?deviceCode=${encodeURIComponent(startData.userCode)}`
    console.log(JSON.stringify({
      step: 'authorize',
      userCode: startData.userCode,
      authorizeUrl,
      message: `请点击打开授权链接（登录后将自动预填短码并查询，一键批准即可）：\n${authorizeUrl}\n备用手动输入：OMS「我的设置 → API 令牌 → 设备授权」输入短码 ${startData.userCode}。批准前本命令会自动等待轮询。`,
      expiresAt: startData.expiresAt,
    }, null, 2))
    // 轮询（每 2 秒一次，最多 10 分钟）
    const deadline = Date.now() + (startData.expiresIn || 600) * 1000
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 2000))
      try {
        const pollData = await publicApiRequest('POST', '/api/v1/device-auth/poll', { deviceCode: startData.deviceCode })
        if (pollData.status === 'approved' && pollData.token) {
          // 写本地 env 600
          const fs = require('fs')
          const path = require('path')
          const envPath = path.join(process.env.HOME || '', '.oms-skill.env')
          const lines = [
            `OMS_BASE_URL=${baseUrl}`,
            `OMS_API_TOKEN=${pollData.token}`,
          ]
          if (effectiveAdminBasePath) lines.push(`OMS_ADMIN_BASE_PATH=${effectiveAdminBasePath}`)
          fs.writeFileSync(envPath, `${lines.join('\n')}\n`, { mode: 0o600 })
          console.log(JSON.stringify({
            step: 'done',
            message: `授权成功，令牌已写入 ${envPath}（权限 600）。请重新运行本脚本或 source 该文件后使用。`,
            preset: pollData.preset,
          }, null, 2))
          return
        }
      } catch (error) {
        if (error.status === 403 && error.body?.error?.message?.includes('已拒绝')) {
          console.error(JSON.stringify({ error: '用户已拒绝授权', status: 403 }, null, 2))
          process.exit(1)
        }
        if (error.status === 403 && error.body?.error?.message?.includes('已过期')) {
          console.error(JSON.stringify({ error: '授权请求已过期，请重新运行 setup', status: 403 }, null, 2))
          process.exit(1)
        }
        // pending 继续轮询
      }
    }
    console.error(JSON.stringify({ error: '轮询超时，授权未完成', status: 'timeout' }, null, 2))
    process.exit(1)
  }

  // 每天首次运行业务命令时自检：发现新版只提示不自动安装；网络失败静默放行
  await checkUpdate()

  if (cmd === 'search-customers') {
    const keyword = rest.join(' ').trim()
    const qs = new URLSearchParams({ keyword, mineFirst: '1', pageSize: '10' })
    const data = await apiRequest('GET', `/api/v1/customers?${qs.toString()}`)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'compose') {
    const raw = await readStdin()
    if (!raw) throw new Error('请通过 stdin 传入 JSON 请求体')
    const payload = JSON.parse(raw)
    if (adminBasePath !== undefined && payload.adminBasePath === undefined) {
      payload.adminBasePath = adminBasePath
    }
    const data = await apiRequest('POST', '/api/v1/service-orders/draft/compose', payload)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'list-drafts') {
    const data = await apiRequest('GET', '/api/v1/service-orders/draft/self-report?all=1')
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'delete-draft') {
    const draftKey = String(rest[0] || '').trim()
    if (!draftKey) throw new Error('请提供 draftKey')
    await apiRequest('DELETE', `/api/v1/service-orders/draft/self-report?draftKey=${encodeURIComponent(draftKey)}`)
    console.log(JSON.stringify({ deleted: true, draftKey }, null, 2))
    return
  }

  throw new Error(`未知子命令：${cmd}`)
}

main().catch((error) => {
  console.error(JSON.stringify({
    error: error.message,
    status: error.status || undefined,
    body: error.body || undefined,
  }, null, 2))
  process.exit(1)
})
