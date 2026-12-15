#!/usr/bin/env node
/**
 * 通用 OMS 工单草稿助手（零第三方依赖，Node 18+）
 *
 * 环境变量：
 *   OMS_BASE_URL         必填，如 https://oms.example.com
 *   OMS_API_TOKEN        必填，oms_pat_...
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
const baseUrl = String(process.env.OMS_BASE_URL || '').trim().replace(/\/+$/, '')
const apiToken = String(process.env.OMS_API_TOKEN || '').trim()
const adminBasePath = process.env.OMS_ADMIN_BASE_PATH !== undefined
  ? String(process.env.OMS_ADMIN_BASE_PATH || '').trim()
  : undefined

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
  const headers = {
    Authorization: `Bearer ${apiToken}`,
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

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log([
      '用法:',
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
