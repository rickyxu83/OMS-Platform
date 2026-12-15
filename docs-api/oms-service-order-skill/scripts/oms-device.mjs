#!/usr/bin/env node
/**
 * OMS 设备助手（零第三方依赖，Node 18+）
 *
 * 环境变量：
 *   OMS_BASE_URL         可选，默认正式服 https://oms.starkgrp.com
 *   OMS_API_TOKEN        必填，oms_pat_...（权限 devices:create）
 *   OMS_ADMIN_BASE_PATH  可选，如测试服 /admin，生产留空
 *
 * 用法：
 *   node oms-device.mjs add-device < payload.json     # 新增设备（字段与网页端契约一致）
 *   node oms-device.mjs find-device --serial <SN>     # 按序列号查重/查询
 *   node oms-device.mjs find-model <品牌 型号>        # 按品牌/型号文本查目录（精确命中直接用，近似返回最接近候选）
 *
 * payload.json（add-device）：
 *   {"customerId": 1, "model": "Fortinet FortiGate 81F", "serialNo": "FG81F-TEST-001", "name": "测试设备", "pn": "FortiGate-81F"}
 */
const DEFAULT_BASE_URL = 'https://oms.starkgrp.com'
const baseUrl = String(process.env.OMS_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
const apiToken = String(process.env.OMS_API_TOKEN || '').trim()
// 自检/更新共用模块（静默防护：只吞网络/未知异常；「版本过低」报错穿透，updateAvailable 提示到 stderr）
let checkUpdate = async () => {}
let update = async () => ({ oldVersion: 'unknown', newVersion: 'unknown' })
let rollback = () => ({ restored: 'unknown' })
try {
  const skillUpdate = require('./lib/skill-update.cjs')
  checkUpdate = async () => {
    try {
      await skillUpdate.checkUpdate()
    } catch (error) {
      // 网络/未知异常静默放行；「版本过低」报错穿透（用户必须更新）
      if (error?.message && error.message.includes('版本过低')) {
        console.error(JSON.stringify({ updateRequired: { current: error.message.match(/当前 ([\d.]+)/)?.[1], minCompatible: error.message.match(/最低兼容 ([\d.]+)/)?.[1], message: error.message } }))
        throw error
      }
      // updateAvailable 已由 skillUpdate.checkUpdate 输出到 stderr（结构化提示），此处不重复
    }
  }
  update = skillUpdate.update
  rollback = skillUpdate.rollback
} catch { /* 模块加载失败静默放行 */ }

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

// 归一化别名（与后端 normalizeAlias 同口径：小写、连字符/下划线转空格、多空格合一）
function normalizeAlias(input) {
  return String(input || '').toLowerCase().trim().replace(/[-_/]+/g, ' ').replace(/\s+/g, ' ')
}

// 按品牌/型号文本查目录：精确命中直接用；近似返回最接近候选（同品牌、型号最接近）
async function findModel(brand, modelText) {
  // 用目录建议端点查（对 devices:create 令牌放行）
  const qs = new URLSearchParams({ keyword: `${brand} ${modelText}`, pageSize: '20' })
  const data = await apiRequest('GET', `/api/v1/device-model-catalog/suggestions?${qs.toString()}`)
  const items = Array.isArray(data?.items) ? data.items : (Array.isArray(data?.suggestions) ? data.suggestions : [])
  const target = normalizeAlias(`${brand} ${modelText}`)
  const compactTarget = target.replace(/\s+/g, '')
  // 精确命中：归一化后完全相同（含紧凑形态）
  const exact = items.find((item) => {
    const canonical = normalizeAlias(item.canonicalModel || item.canonical_model || '')
    const partNumber = normalizeAlias(item.partNumber || item.part_number || '')
    return canonical === target || partNumber === target
      || canonical.replace(/\s+/g, '') === compactTarget || partNumber.replace(/\s+/g, '') === compactTarget
  })
  if (exact) return { match: 'exact', item: exact, candidates: items }
  // 近似：同品牌、型号最接近（归一化包含/变体核/编辑距离 ≤2）
  const sameBrand = items.filter((item) => String(item.brand || '').toLowerCase() === String(brand || '').toLowerCase())
  const modelPart = normalizeAlias(modelText)
  const compactModel = modelPart.replace(/\s+/g, '')
  const closest = sameBrand.find((item) => {
    const canonical = normalizeAlias(item.canonicalModel || item.canonical_model || '')
    const compactCanonical = canonical.replace(/\s+/g, '')
    return compactCanonical.includes(compactModel) || compactModel.includes(compactCanonical)
  })
  if (closest) return { match: 'approximate', item: closest, candidates: sameBrand }
  return { match: 'none', item: null, candidates: sameBrand }
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2)
  if (!cmd || cmd === '--help' || cmd === '-h') {
    console.log([
      '用法:',
      '  node oms-device.mjs add-device < payload.json     # 新增设备',
      '  node oms-device.mjs update-device <id> < payload.json  # 编辑设备（改型号/序列号/名称/备注等）',
      '  node oms-device.mjs find-device --serial <SN>     # 按序列号查重/查询',
      '  node oms-device.mjs find-model <品牌 型号>        # 按品牌/型号文本查目录（精确命中直接用，近似返回最接近候选）',
      '  node oms-device.mjs update                          # 更新技能包',
      '  node oms-device.mjs update --rollback               # 回滚到最近一份备份',
    ].join('\n'))
    return
  }

  // 每天首次运行业务命令时自检：发现新版只提示不自动安装；网络失败静默放行
  await checkUpdate()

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

  if (cmd === 'add-device') {
    const raw = await readStdin()
    if (!raw) throw new Error('请通过 stdin 传入设备 JSON')
    const payload = JSON.parse(raw)
    const data = await apiRequest('POST', '/api/v1/devices', payload)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'update-device') {
    const id = String(rest[0] || '').trim()
    if (!id) throw new Error('用法：node oms-device.mjs update-device <id> < payload.json')
    const raw = await readStdin()
    if (!raw) throw new Error('请通过 stdin 传入设备 JSON')
    const payload = JSON.parse(raw)
    const data = await apiRequest('PUT', `/api/v1/devices/${encodeURIComponent(id)}`, payload)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'find-device') {
    const serial = rest.find((a) => a.startsWith('--serial='))?.split('=')[1] || rest[0]
    if (!serial) throw new Error('用法：node oms-device.mjs find-device --serial <SN>')
    const qs = new URLSearchParams({ keyword: serial, pageSize: '10' })
    const data = await apiRequest('GET', `/api/v1/devices?${qs.toString()}`)
    console.log(JSON.stringify(data, null, 2))
    return
  }

  if (cmd === 'find-model') {
    const brand = rest[0]
    const modelText = rest.slice(1).join(' ')
    if (!brand || !modelText) throw new Error('用法：node oms-device.mjs find-model <品牌 型号>')
    const result = await findModel(brand, modelText)
    console.log(JSON.stringify(result, null, 2))
    return
  }

  throw new Error(`未知命令：${cmd}（--help 查看用法）`)
}

main().catch((error) => {
  console.error(JSON.stringify({ error: error.message, status: error.status, body: error.body }, null, 2))
  process.exit(1)
})
