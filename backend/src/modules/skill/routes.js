// OMS 技能包服务端只读端点（version/package）：分发内容以仓库 docs-api/oms-service-order-skill/ 为源，
// 部署时同步，服务器运行时不需要私钥（私钥只用于发布侧签名，见 tools/sign-package.cjs）。
const express = require('express')
const fs = require('fs')
const path = require('path')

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

module.exports = router
