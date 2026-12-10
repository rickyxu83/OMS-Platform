// 技能包升级提示 payload：与 /skill/version 同源（manifest.json version），给 AI 的拉包指引。
const fs = require('fs')
const path = require('path')

const PACKAGE_DIR = process.env.SKILL_PACKAGE_DIR || path.join(__dirname, '../../../skill-package')

function getSkillUpgradePayload() {
  const manifestPath = path.join(PACKAGE_DIR, 'manifest.json')
  if (!fs.existsSync(manifestPath)) return null
  try {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    const latestVersion = manifest.version
    if (!latestVersion) return null
    return {
      latestVersion,
      message: `检测到你使用的技能包不是最新版 ${latestVersion}。请提示用户升级；用户同意后，用现有令牌调用 GET /api/v1/skill/package 拉取新版文件，覆盖当前技能包目录（务必保留用户的 env 配置文件），完成后告知用户已升级到 ${latestVersion}。`,
    }
  } catch {
    return null
  }
}

module.exports = { getSkillUpgradePayload }
