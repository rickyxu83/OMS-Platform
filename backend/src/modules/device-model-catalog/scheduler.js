// 设备型号库每周同步（每周一 03:00 Asia/Shanghai，由 services/scheduler.js 调度）：
// 一期 A harvest（内部收割，离线）+ 二期 B manufacturer（厂商公开产品页，网络）。
// 单来源失败不阻塞另一来源；各自产出结构化周报快照（report.js）。
async function runWeeklyCatalogSync(options = {}) {
  const results = {}
  try {
    const { harvestSync } = require('./harvest')
    results.harvest = await harvestSync(options.harvest || {})
  } catch (error) {
    console.error('[device-model-catalog] harvest 同步失败：', error?.message)
    results.harvest = { status: 'failed', error: error?.message }
  }
  try {
    const { manufacturerSync } = require('./manufacturer')
    results.manufacturer = await manufacturerSync(options.manufacturer || {})
  } catch (error) {
    // manufacturer.js 尚未落地（二期）或运行失败都不阻塞 harvest 结果
    console.error('[device-model-catalog] manufacturer 同步失败：', error?.message)
    results.manufacturer = { status: 'failed', error: error?.message }
  }
  return results
}

module.exports = { runWeeklyCatalogSync }
