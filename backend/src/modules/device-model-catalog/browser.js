// 无头浏览器通道（二期 C）：对反爬 / SPA 页面用 Chromium 渲染后提取正文。
// 进程隔离铁律：Chromium 跑在独立 browser 容器（browserless/chrome，compose 单独 memory limit），
// 后端只通过 WebSocket 连接会话，页面用完即关；逐家串行由 manufacturerSync 的顺序循环保证。
// 浏览器容器不可用时抛错，由厂商级失败隔离兜底（该厂商 status=failed，原因进周报）。
const puppeteer = require('puppeteer-core')

const REAL_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
const CONNECT_TIMEOUT_MS = 30000
const GOTO_TIMEOUT_MS = 60000
const SETTLE_WAIT_MS = 4000

// 常见 cookie 弹窗/同意按钮：选择器 + 文本两种形态，尽力点掉（不处理验证码）
const COOKIE_SELECTORS = ['#onetrust-accept-btn-handler', 'button[aria-label*="Accept" i]', '.cc-accept', '.cookie-accept']
const COOKIE_TEXTS = ['Accept all', 'Accept All Cookies', 'I Accept', 'Accept', 'No thanks']

async function clickCookieConsent(page) {
  for (const selector of COOKIE_SELECTORS) {
    try {
      await page.click(selector, { timeout: 1200 })
      return
    } catch { /* 不存在就下一个 */ }
  }
  for (const text of COOKIE_TEXTS) {
    try {
      await page.locator(`::-p-text(${text})`).click({ timeout: 1200 })
      return
    } catch { /* 下一个 */ }
  }
}

/**
 * 用真实 UA 渲染页面并返回正文文本（含 iframe 子帧）。
 * @param {string} url
 * @param {{ warmupUrls?: string[] }} options warmupUrls：先访问首页暖场再进目标页（反爬站点的常规手段）
 * @returns {Promise<string>} 渲染后的可见文本
 */
async function renderPage(url, options = {}) {
  const endpoint = process.env.DEVICE_MODEL_BROWSER_WS || 'ws://browser:3000'
  const browser = await puppeteer.connect({
    browserWSEndpoint: endpoint,
    // 连接超时走 transport 层失败即抛（容器没起/地址错时快速失败，不阻塞周任务）
    timeout: CONNECT_TIMEOUT_MS,
  })
  try {
    // 首页暖场：先访问站点首页建立会话，再进列表页
    for (const warmupUrl of options.warmupUrls || []) {
      const warmupPage = await browser.newPage()
      await warmupPage.setUserAgent(REAL_UA)
      await warmupPage.setExtraHTTPHeaders({ 'accept-language': 'en-US,en;q=0.9' })
      try {
        await warmupPage.goto(warmupUrl, { waitUntil: 'domcontentloaded', timeout: GOTO_TIMEOUT_MS })
        await new Promise((resolve) => setTimeout(resolve, 2500))
      } catch { /* 暖场失败不致命 */ }
      await warmupPage.close()
    }

    const page = await browser.newPage()
    await page.setUserAgent(REAL_UA)
    await page.setExtraHTTPHeaders({ 'accept-language': 'en-US,en;q=0.9' })
    // 只取文本：拦截图片/媒体/字体请求，降低内存与带宽（rn 小内存容器实测连接被掐，此优化后稳定）
    try {
      await page.setRequestInterception(true)
      page.on('request', (request) => {
        if (['image', 'media', 'font'].includes(request.resourceType())) request.abort().catch(() => {})
        else request.continue().catch(() => {})
      })
    } catch { /* 拦截失败不致命 */ }
    try {
      await page.goto(url, { waitUntil: 'networkidle2', timeout: GOTO_TIMEOUT_MS })
    } catch (error) {
      await page.close().catch(() => {})
      throw error
    }
    await clickCookieConsent(page)
    await new Promise((resolve) => setTimeout(resolve, SETTLE_WAIT_MS))
    const parts = []
    for (const frame of page.frames()) {
      try {
        parts.push(await frame.evaluate(() => (document.body && document.body.innerText) || ''))
      } catch { /* 跨域帧读不到就跳过 */ }
    }
    await page.close()
    return parts.join('\n')
  } finally {
    // 只断开会话：Chromium 实例由 browserless 管理，关闭页面即释放渲染资源
    browser.disconnect()
  }
}

module.exports = { renderPage }
