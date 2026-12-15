const express = require('express')
const controller = require('./controller')
const { authenticate } = require('../../middleware/auth')

const router = express.Router()

// 发起授权请求（AI 工具调，无需登录态但限流防爆破）
router.post('/start', controller.start)
// 轮询（AI 工具调，一次性返回令牌后失效）
router.post('/poll', controller.poll)
router.get('/poll', controller.poll)
// 网页登录态查授权请求信息 + 批准/拒绝
router.get('/info', authenticate, controller.info)
router.post('/approve', authenticate, controller.approve)

module.exports = router
