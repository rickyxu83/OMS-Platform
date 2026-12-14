#!/usr/bin/env node
/**
 * OMS 技能包发布签名工具（零第三方依赖，Node 18+）
 *
 * 用法：
 *   node sign-package.mjs --key ~/skill-signing/oms-skill-private.pem
 *
 * 流程：
 *   1. 扫描技能包目录（docs-api/oms-service-order-skill/）逐文件算 SHA-256
 *   2. 生成 manifest.json（version、minCompatibleVersion、文件清单与哈希）
 *   3. 用 Ed25519 私钥签名 manifest.json → manifest.sig
 *
 * 私钥红线：私钥只许在仓库外 ~/skill-signing/oms-skill-private.pem（chmod 600），
 * 绝不提交进仓库、绝不放上 OMS 服务器；公钥嵌进 CLI 共用模块常量。
 */
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

const PACKAGE_DIR = path.resolve(__dirname, '..')
const MANIFEST_PATH = path.join(PACKAGE_DIR, 'manifest.json')
const SIG_PATH = path.join(PACKAGE_DIR, 'manifest.sig')

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function collectFiles(dir, relativeTo = dir) {
  const entries = []
  for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, item.name)
    if (item.isDirectory()) {
      // 跳过 backups、node_modules、隐藏目录、manifest 自身
      if (item.name === 'backups' || item.name === 'node_modules' || item.name.startsWith('.')) continue
      entries.push(...collectFiles(full, relativeTo))
    } else {
      const rel = path.relative(relativeTo, full)
      if (rel === 'manifest.json' || rel === 'manifest.sig') continue
      entries.push(rel)
    }
  }
  return entries.sort()
}

function main() {
  const keyPath = process.argv.find((a) => a.startsWith('--key='))?.split('=')[1]
    || path.join(process.env.HOME, 'skill-signing', 'oms-skill-private.pem')
  if (!fs.existsSync(keyPath)) {
    console.error(`私钥不存在：${keyPath}`)
    console.error('请先生成密钥对：node -e "const {generateKeyPairSync}=require(\"crypto\");const {privateKey,publicKey}=generateKeyPairSync(\"ed25519\",{publicKeyEncoding:{type:\"spki\",format:\"pem\"},privateKeyEncoding:{type:\"pkcs8\",format:\"pem\"}});require(\"fs\").writeFileSync(\"~/skill-signing/oms-skill-private.pem\",privateKey,{mode:0o600});require(\"fs\").writeFileSync(\"~/skill-signing/oms-skill-public.pem\",publicKey);"')
    process.exit(1)
  }
  const privateKey = fs.readFileSync(keyPath, 'utf8')

  // 从 SKILL.md 头部读 version（避免两处维护）
  const skillMd = fs.readFileSync(path.join(PACKAGE_DIR, 'SKILL.md'), 'utf8')
  const versionMatch = skillMd.match(/^version:\s*([\d.]+)/m)
  const version = versionMatch?.[1] || '1.0.0'
  // minCompatibleVersion 不随每次发版自动等于最新版：只有真正不兼容旧版时才抬高。
  // 1.2.2 对 1.2.0/1.2.1 兼容（旧功能建草稿/提交/查代理人/加班/删除/查我的申请/撤回/新增设备不受影响，
  // 新端点（编辑设备/细化 scope）1.2.1 调用会 403 属预期功能缺失不是崩溃），故回退到 1.2.0。
  const minCompatibleVersion = '1.2.0'

  const files = collectFiles(PACKAGE_DIR).map((rel) => ({
    path: rel,
    sha256: sha256(path.join(PACKAGE_DIR, rel)),
  }))

  const manifest = {
    version,
    minCompatibleVersion,
    generatedAt: new Date().toISOString(),
    files,
  }
  fs.writeFileSync(MANIFEST_PATH, JSON.stringify(manifest, null, 2))

  // Ed25519 签名（签名 manifest.json 的规范化内容，不含 manifest.sig 自身）
  const signature = crypto.sign(null, Buffer.from(JSON.stringify(manifest)), privateKey)
  fs.writeFileSync(SIG_PATH, signature.toString('base64'))

  console.log(`已生成 manifest.json（version=${version}，${files.length} 个文件）与 manifest.sig`)
  console.log(`私钥：${keyPath}（chmod 600，未提交）`)
}

main()
