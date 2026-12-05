// 设备型号库同步周报（spec：每次同步产出结构化周报，存快照文件可查）：
// 写入 <uploadRoot>/device-model-sync/<provider>-latest.json 与带时间戳的归档文件，
// uploadRoot 在容器内是挂载卷（/app/uploads），重建容器后周报仍保留。
const fs = require('fs')
const path = require('path')

const env = require('../../config/env')

function reportDir() {
  if (process.env.DEVICE_MODEL_SYNC_REPORT_DIR) {
    return path.resolve(process.env.DEVICE_MODEL_SYNC_REPORT_DIR)
  }
  const uploadRoot = path.isAbsolute(env.uploadDir) ? env.uploadDir : path.resolve(env.rootDir, env.uploadDir)
  return path.join(uploadRoot, 'device-model-sync')
}

function stampOf(date = new Date()) {
  const pad = (n) => String(n).padStart(2, '0')
  return `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`
}

// 返回 { latestPath, archivePath }
function writeSyncReport(provider, payload, options = {}) {
  const dir = options.dir || reportDir()
  fs.mkdirSync(dir, { recursive: true })
  const body = `${JSON.stringify({ provider, generatedAt: new Date().toISOString(), ...payload }, null, 2)}\n`
  const latestPath = path.join(dir, `${provider}-latest.json`)
  const archivePath = path.join(dir, `${provider}-${stampOf()}.json`)
  fs.writeFileSync(latestPath, body, 'utf8')
  fs.writeFileSync(archivePath, body, 'utf8')
  return { latestPath, archivePath }
}

function readLatestReport(provider, options = {}) {
  const latestPath = path.join(options.dir || reportDir(), `${provider}-latest.json`)
  if (!fs.existsSync(latestPath)) return null
  try {
    return JSON.parse(fs.readFileSync(latestPath, 'utf8'))
  } catch {
    return null
  }
}

module.exports = { reportDir, writeSyncReport, readLatestReport }
