const express = require('express')
const controller = require('./controller')
const { requireRoles } = require('../../middleware/auth')

const router = express.Router()
const requireIntelManager = requireRoles('admin', 'operations_director', 'engineering_supervisor')
// 订阅审核（确认启用/屏蔽/恢复）按徐 2026-12-18 裁决放开给工程师：管理员/工程师均可治理监控范围
const requireIntelReviewer = requireRoles('admin', 'operations_director', 'engineering_supervisor', 'engineer')

// 所有已登录工作台用户可读（前端按角色分流；管理员/运营负责人也可预览工程师情报视图）
router.get('/', controller.list)
router.get('/subscriptions', controller.subscriptions)
router.post('/subscriptions', requireIntelManager, controller.createSubscription)
router.patch('/subscriptions/:id', requireIntelReviewer, controller.reviewSubscription)
router.post('/refresh', requireIntelManager, controller.refresh)
router.get('/:id', controller.detail)
router.post('/:id/feedback', controller.feedback)

module.exports = router
