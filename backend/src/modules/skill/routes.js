// OMS 技能包服务端只读端点（version/package/zip）：分发内容以仓库 docs-api/oms-service-order-skill/ 为源，
// 部署时同步，服务器运行时不需要私钥（私钥只用于发布侧签名，见 tools/sign-package.cjs）。
const express = require('express')
const fs = require('fs')
const path = require('path')
const zlib = require('zlib')

const router = express.Router()
// 技能包分发目录：部署时从仓库 docs-api/oms-service-order-skill/ 同步到容器内 /app/skill-package/
const PACKAGE_DIR = process.env.SKILL_PACKAGE_DIR || path.join(__dirname, '../../../skill-package')

function readManifest() {
  const manifestPath = path.join(PACKAGE_DIR, 'manifest.json')
  if (!fs.existsSync(manifestPath)) return null
  try {
    return JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch {
    return null
  }
}

// 版本查询（现有任一有效令牌可调，不新增 scope）
router.get('/version', (req, res) => {
  const manifest = readManifest()
  if (!manifest) {
    return res.status(503).json({ error: { message: '技能包分发不可用' } })
  }
  res.json({
    version: manifest.version,
    minCompatibleVersion: manifest.minCompatibleVersion,
    notes: manifest.notes || '',
  })
})

// 整包下载（manifest.json + manifest.sig + SKILL.md + scripts/* 文件集）
router.get('/package', (req, res) => {
  const manifest = readManifest()
  if (!manifest) {
    return res.status(503).json({ error: { message: '技能包分发不可用' } })
  }
  const sigPath = path.join(PACKAGE_DIR, 'manifest.sig')
  const files = {}
  for (const file of manifest.files || []) {
    const filePath = path.join(PACKAGE_DIR, file.path)
    if (fs.existsSync(filePath)) {
      files[file.path] = fs.readFileSync(filePath, 'utf8')
    }
  }
  res.json({
    manifest,
    signature: fs.existsSync(sigPath) ? fs.readFileSync(sigPath, 'utf8') : null,
    files,
  })
})

// zip 打包下载（网页登录态，方便新人签发令牌时一并拿包）：manifest+签名+SKILL.md+scripts/* 打 zip
router.get('/download', (req, res) => {
  const manifest = readManifest()
  if (!manifest) {
    return res.status(503).json({ error: { message: '技能包分发不可用' } })
  }
  const sigPath = path.join(PACKAGE_DIR, 'manifest.sig')
  const entries = []
  // manifest 与签名放包根
  entries.push({ name: 'manifest.json', data: Buffer.from(JSON.stringify(manifest, null, 2)) })
  if (fs.existsSync(sigPath)) entries.push({ name: 'manifest.sig', data: fs.readFileSync(sigPath) })
  // SKILL.md 与 scripts/* 按原路径打包
  for (const file of manifest.files || []) {
    const filePath = path.join(PACKAGE_DIR, file.path)
    if (fs.existsSync(filePath)) {
      entries.push({ name: file.path, data: fs.readFileSync(filePath) })
    }
  }
  // 简易 zip（store 无压缩，零依赖）：local file header + central directory + end of central directory
  const chunks = []
  const centralEntries = []
  let offset = 0
  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const localHeader = Buffer.alloc(30)
    localHeader.writeUInt32LE(0x04034b50, 0)
    localHeader.writeUInt16LE(20, 4)
    localHeader.writeUInt16LE(0, 6)
    localHeader.writeUInt16LE(0, 8)
    localHeader.writeUInt16LE(0, 10)
    localHeader.writeUInt32LE(0, 12)
    localHeader.writeUInt32LE(zlib.crc32 ? zlib.crc32(entry.data) : crc32(entry.data), 16)
    localHeader.writeUInt32LE(entry.data.length, 20)
    localHeader.writeUInt32LE(entry.data.length, 24)
    localHeader.writeUInt16LE(nameBuf.length, 26)
    localHeader.writeUInt16LE(0, 28)
    chunks.push(localHeader, nameBuf, entry.data)
    centralEntries.push({ name: entry.name, offset, size: entry.data.length, crc: zlib.crc32 ? zlib.crc32(entry.data) : crc32(entry.data) })
    offset += 30 + nameBuf.length + entry.data.length
  }
  const centralStart = offset
  const centralChunks = []
  for (const entry of centralEntries) {
    const nameBuf = Buffer.from(entry.name, 'utf8')
    const centralHeader = Buffer.alloc(46)
    centralHeader.writeUInt32LE(0x02014b50, 0) // central file header signature（PK\x01\x02）
    centralHeader.writeUInt16LE(20, 4) // version made by
    centralHeader.writeUInt16LE(20, 6) // version needed to extract
    centralHeader.writeUInt16LE(0, 8) // general purpose bit flag
    centralHeader.writeUInt16LE(0, 10) // compression method (store)
    centralHeader.writeUInt16LE(0, 12) // last mod file time
    centralHeader.writeUInt16LE(0, 14) // last mod file date
    centralHeader.writeUInt32LE(entry.crc, 16) // crc-32
    centralHeader.writeUInt32LE(entry.size, 20) // compressed size
    centralHeader.writeUInt32LE(entry.size, 24) // uncompressed size
    centralHeader.writeUInt16LE(nameBuf.length, 28) // file name length
    centralHeader.writeUInt16LE(0, 30) // extra field length
    centralHeader.writeUInt16LE(0, 32) // file comment length
    centralHeader.writeUInt16LE(0, 34) // disk number start
    centralHeader.writeUInt16LE(0, 36) // internal file attributes
    centralHeader.writeUInt32LE(0, 38) // external file attributes
    centralHeader.writeUInt32LE(entry.offset, 42) // relative offset of local header
    centralChunks.push(centralHeader, nameBuf)
    offset += 46 + nameBuf.length
  }
  const endRecord = Buffer.alloc(22)
  endRecord.writeUInt32LE(0x06054b50, 0)
  endRecord.writeUInt16LE(0, 4)
  endRecord.writeUInt16LE(0, 6)
  endRecord.writeUInt16LE(centralEntries.length, 8)
  endRecord.writeUInt16LE(centralEntries.length, 10)
  endRecord.writeUInt32LE(offset - centralStart, 12)
  endRecord.writeUInt32LE(centralStart, 16)
  endRecord.writeUInt16LE(0, 20)

  const zip = Buffer.concat([...chunks, ...centralChunks, endRecord])
  res.setHeader('Content-Type', 'application/zip')
  res.setHeader('Content-Disposition', `attachment; filename="oms-service-order-skill-${manifest.version}.zip"`)
  res.setHeader('Content-Length', zip.length)
  res.end(zip)
})

// crc32 兜底（zlib.crc32 在部分 Node 版本没有）
function crc32(buf) {
  let crc = 0xFFFFFFFF
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ ((crc & 1) ? 0xEDB88320 : 0)
    }
  }
  return (crc ^ 0xFFFFFFFF) >>> 0
}

module.exports = router
