// 设备型号库每周同步（每周一 03:00 Asia/Shanghai，由 services/scheduler.js 调度）：
// 一期 A harvest（内部收割，离线）+ 二期 B manufacturer（厂商公开产品页，网络）。
// 单来源失败不阻塞另一来源；各自产出结构化周报快照（report.js）。
async function runWeeklyCatalogSync(options = {}) {
  const startedAt = new Date()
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
  try {
    const { netboxSync } = require('./netbox')
    results.netbox = await netboxSync(options.netbox || {})
  } catch (error) {
    // 三期 NetBox 源失败不阻塞前三个源
    console.error('[device-model-catalog] netbox 同步失败：', error?.message)
    results.netbox = { status: 'failed', error: error?.message }
  }
  // 周报邮件（jian 2026-12-05）：默认发 oms@starkgrp.com，可用 DEVICE_MODEL_SYNC_REPORT_EMAIL 覆盖；
  // 发送失败只记日志，不影响同步本身
  try {
    const { sendDeviceModelSyncReportMail } = require('../../services/mail')
    const recipients = String(process.env.DEVICE_MODEL_SYNC_REPORT_EMAIL || 'oms@starkgrp.com')
      .split(',').map((item) => item.trim()).filter(Boolean)
    const payload = { harvest: results.harvest, manufacturer: results.manufacturer, netbox: results.netbox, startedAt, recipients }
    results.mail = options.sendMail
      ? await options.sendMail(payload)
      : await sendDeviceModelSyncReportMail(payload)
    if (results.mail?.sent) console.log(`[device-model-catalog] 周报邮件已发送：${results.mail.to}`)
    else console.log(`[device-model-catalog] 周报邮件未发送：${results.mail?.reason || results.mail?.error || 'unknown'}`)
  } catch (error) {
    console.error('[device-model-catalog] 周报邮件发送失败（不影响同步）：', error?.message)
    results.mail = { sent: false, error: error?.message }
  }
  return results
}

module.exports = { runWeeklyCatalogSync }
