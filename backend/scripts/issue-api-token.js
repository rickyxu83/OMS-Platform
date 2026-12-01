#!/usr/bin/env node
/**
 * 一期 API 令牌管理脚本（签发 / 列表 / 吊销）
 *
 * 用法：
 *   node scripts/issue-api-token.js --user <username|email|id> --name "<用途>" [--scopes orders:read,orders:draft] [--days 90]
 *   node scripts/issue-api-token.js --list [--user <username|email|id>]
 *   node scripts/issue-api-token.js --revoke <tokenId>
 *
 * 注意：
 *   - 明文令牌仅在签发时打印一次，数据库仅保存 SHA-256 哈希。
 *   - 第一期仅允许签发 orders:read 与 orders:draft（禁止 orders:submit）。
 */
const { query, pool } = require('../src/config/db')
const {
  createApiToken,
  revokeApiToken,
  listApiTokens,
  PHASE1_ISSUABLE_SCOPES,
} = require('../src/modules/api-tokens')

function parseArgs(argv) {
  const args = {}
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i]
    if (!token.startsWith('--')) continue
    const key = token.slice(2)
    const next = argv[i + 1]
    if (!next || next.startsWith('--')) {
      args[key] = true
    } else {
      args[key] = next
      i += 1
    }
  }
  return args
}

async function resolveUser(identifier) {
  if (!identifier) return null
  const trimmed = String(identifier).trim()
  const byId = /^\d+$/.test(trimmed) ? Number(trimmed) : null
  const rows = await query(
    `SELECT id, username, email, real_name, role, status
     FROM users
     WHERE (:id IS NOT NULL AND id = :id)
        OR LOWER(username) = LOWER(:text)
        OR LOWER(email) = LOWER(:text)
     LIMIT 1`,
    { id: byId, text: trimmed },
  )
  return rows[0] || null
}

function usage() {
  console.log([
    '用法:',
    '  签发: node scripts/issue-api-token.js --user <username|email|id> --name "<名称>" [--scopes orders:read,orders:draft] [--days 90]',
    '  列表: node scripts/issue-api-token.js --list [--user <username|email|id>]',
    '  吊销: node scripts/issue-api-token.js --revoke <tokenId>',
    `  第一期可签发 scopes: ${PHASE1_ISSUABLE_SCOPES.join(', ')}`,
  ].join('\n'))
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    usage()
    return
  }

  if (args.list) {
    let userId = null
    if (args.user) {
      const user = await resolveUser(args.user)
      if (!user) throw new Error(`未找到用户：${args.user}`)
      userId = user.id
    }
    const items = await listApiTokens({ userId })
    console.log(JSON.stringify({ items }, null, 2))
    return
  }

  if (args.revoke) {
    const result = await revokeApiToken(args.revoke)
    console.log(JSON.stringify(result, null, 2))
    return
  }

  if (!args.user || !args.name) {
    usage()
    process.exitCode = 2
    return
  }

  const user = await resolveUser(args.user)
  if (!user) {
    throw new Error(`未找到用户：${args.user}`)
  }

  const scopes = args.scopes
    ? String(args.scopes).split(',').map((s) => s.trim()).filter(Boolean)
    : [...PHASE1_ISSUABLE_SCOPES]
  const ttlDays = args.days ? Number(args.days) : 90

  const created = await createApiToken({
    userId: user.id,
    name: String(args.name),
    scopes,
    ttlDays,
    createdBy: user.id,
    allowSubmit: false,
  })

  console.log(JSON.stringify(created, null, 2))
}

main()
  .catch((error) => {
    console.error(`Error: ${error.message}`)
    process.exitCode = 1
  })
  .finally(async () => {
    await pool.end().catch(() => {})
  })
