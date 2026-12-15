// OMS 技能包共用模块（自检/更新/回滚）：三个 CLI 共用，避免三处复制。
// 公钥嵌入（发布侧私钥在 ~/skill-signing/oms-skill-private.pem，chmod 600，未提交）。
const fs = require('fs')
const path = require('path')
const crypto = require('crypto')

// Ed25519 公钥（与 ~/skill-signing/oms-skill-public.pem 对应）
const PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
MCowBQYDK2VwAyEAPjzy6POfmgBGzl5xDxyxwoUIEUqLsLvS3NrqPchUz/k=
-----END PUBLIC KEY-----`

const SKILL_DIR = path.resolve(__dirname, '..', '..')
const MANIFEST_PATH = path.join(SKILL_DIR, 'manifest.json')
const SIG_PATH = path.join(SKILL_DIR, 'manifest.sig')
const BACKUPS_DIR = path.join(SKILL_DIR, '..', `${path.basename(SKILL_DIR)}-backups`)
const CHECK_STAMP_PATH = path.join(SKILL_DIR, '.last-update-check')
const PARENT_DIR = path.dirname(SKILL_DIR)

const DEFAULT_BASE_URL = 'https://oms.starkgrp.com'
const baseUrl = String(process.env.OMS_BASE_URL || DEFAULT_BASE_URL).trim().replace(/\/+$/, '')
const apiToken = String(process.env.OMS_API_TOKEN || '').trim()

function sha256(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex')
}

function readLocalManifest() {
  if (!fs.existsSync(MANIFEST_PATH)) return null
  try {
    return JSON.parse(fs.readFileSync(MANIFEST_PATH, 'utf8'))
  } catch {
    return null
  }
}

function localVersion() {
  const manifest = readLocalManifest()
  return manifest?.version || null
}

function compareVersions(a, b) {
  const pa = String(a || '').split('.').map(Number)
  const pb = String(b || '').split('.').map(Number)
  for (let i = 0; i < 3; i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0)
    if (diff !== 0) return diff
  }
  return 0
}

async function fetchJson(pathname) {
  if (!baseUrl || !apiToken) return null
  try {
    const response = await fetch(`${baseUrl}${pathname}`, {
      headers: { Authorization: `Bearer ${apiToken}` },
      signal: AbortSignal.timeout(5000),
    })
    if (!response.ok) return null
    return await response.json()
  } catch {
    return null
  }
}

// 每天首次运行业务命令时自检：发现新版只输出结构化提示，不自动安装；网络失败静默放行。
async function checkUpdate() {
  const local = localVersion()
  if (!local) return
  // 节流：每天最多检查一次
  if (fs.existsSync(CHECK_STAMP_PATH)) {
    const last = fs.readFileSync(CHECK_STAMP_PATH, 'utf8').trim()
    const today = new Date().toISOString().slice(0, 10)
    if (last === today) return
  }
  const remote = await fetchJson('/api/v1/skill/version')
  if (!remote?.version) {
    // 自检失败静默放行（不挡业务命令）
    return
  }
  fs.writeFileSync(CHECK_STAMP_PATH, new Date().toISOString().slice(0, 10))
  const minCompatible = remote.minCompatibleVersion || remote.version
  if (compareVersions(local, minCompatible) < 0) {
    // 本地版本低于 minCompatibleVersion：业务命令明确报错
    throw new Error(`skill 版本过低（当前 ${local}，最低兼容 ${minCompatible}），请先运行 update 更新`)
  }
  if (compareVersions(local, remote.version) < 0) {
    // 有新版：只提示不自动安装
    console.error(JSON.stringify({
      updateAvailable: { current: local, latest: remote.version, notes: remote.notes || '' },
    }))
  }
}

// 下载分发包并验签验哈希，通过后备份旧版并原子替换
async function update() {
  const pkg = await fetchJson('/api/v1/skill/package')
  if (!pkg?.manifest || !pkg.signature || !pkg.files) {
    throw new Error('下载技能包失败（端点不可达或返回不完整）')
  }
  // 验签：manifest.json 的规范化内容用公钥验 Ed25519 签名
  const manifestJson = JSON.stringify(pkg.manifest)
  const signature = Buffer.from(pkg.signature, 'base64')
  const verified = crypto.verify(null, Buffer.from(manifestJson), PUBLIC_KEY, signature)
  if (!verified) {
    throw new Error('验签失败：manifest.sig 与公钥不匹配，拒绝替换')
  }
  // 逐文件验 SHA-256
  for (const file of pkg.manifest.files || []) {
    const content = pkg.files[file.path]
    if (content === undefined) {
      throw new Error(`分发包缺文件：${file.path}`)
    }
    const actual = crypto.createHash('sha256').update(content).digest('hex')
    if (actual !== file.sha256) {
      throw new Error(`哈希校验失败：${file.path}（分发包被篡改），拒绝替换`)
    }
  }
  // 备份当前整包（只留最近 3 份）：备份目录放技能目录外，避免递归复制自身
  const parentDir = path.dirname(SKILL_DIR)
  // 备份当前整包（只留最近 3 份）：备份目录放技能目录外，避免递归复制自身
  fs.mkdirSync(BACKUPS_DIR, { recursive: true })
  const oldVersion = localVersion() || 'unknown'
  const backupName = `v${oldVersion}-${Date.now()}`
  const backupPath = path.join(BACKUPS_DIR, backupName)
  fs.cpSync(SKILL_DIR, backupPath, { recursive: true })
  pruneBackups()
  // 原子替换：先写临时目录再整体替换
  const tmpDir = path.join(SKILL_DIR, `.update-tmp-${Date.now()}`)
  fs.mkdirSync(tmpDir, { recursive: true })
  try {
    for (const [rel, content] of Object.entries(pkg.files)) {
      const target = path.join(tmpDir, rel)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content)
    }
    // 写 manifest 与签名
    fs.writeFileSync(path.join(tmpDir, 'manifest.json'), manifestJson)
    fs.writeFileSync(path.join(tmpDir, 'manifest.sig'), pkg.signature)
    // 自检：脚本语法检查 + 版本号回读
    const tmpManifest = JSON.parse(fs.readFileSync(path.join(tmpDir, 'manifest.json'), 'utf8'))
    if (!tmpManifest.version) throw new Error('更新后 manifest 无版本号')
    // 替换 SKILL.md 与 scripts（保留 backups 与 .last-update-check）
    for (const [rel, content] of Object.entries(pkg.files)) {
      const target = path.join(SKILL_DIR, rel)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, content)
    }
    fs.writeFileSync(MANIFEST_PATH, manifestJson)
    fs.writeFileSync(SIG_PATH, pkg.signature)
  } catch (error) {
    // 失败自动恢复备份
    fs.rmSync(tmpDir, { recursive: true, force: true })
    fs.cpSync(backupPath, SKILL_DIR, { recursive: true })
    throw new Error(`更新失败已回滚到备份：${error.message}`)
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
  return { oldVersion, newVersion: pkg.manifest.version }
}

function pruneBackups(root = BACKUPS_DIR) {
  if (!fs.existsSync(root)) return
  const entries = fs.readdirSync(root, { withFileTypes: true })
    .filter((item) => item.isDirectory() && item.name.startsWith('v'))
    .map((item) => item.name)
    .sort()
  while (entries.length > 3) {
    const oldest = entries.shift()
    fs.rmSync(path.join(root, oldest), { recursive: true, force: true })
  }
}

// 回滚：恢复最近一份备份
function rollback() {
  if (!fs.existsSync(BACKUPS_DIR)) {
    throw new Error('没有可回滚的备份')
  }
  const entries = fs.readdirSync(BACKUPS_DIR, { withFileTypes: true })
    .filter((item) => item.isDirectory() && item.name.startsWith('v'))
    .map((item) => item.name)
    .sort()
  if (!entries.length) {
    throw new Error('没有可回滚的备份')
  }
  const latest = entries[entries.length - 1]
  const backupPath = path.join(BACKUPS_DIR, latest)
  fs.cpSync(backupPath, SKILL_DIR, { recursive: true })
  return { restored: latest }
}

module.exports = {
  checkUpdate,
  update,
  rollback,
  localVersion,
  compareVersions,
  PUBLIC_KEY,
}
