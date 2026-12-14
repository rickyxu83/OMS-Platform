const express = require('express')
const controller = require('./controller')
const { requirePermission } = require('../../middleware/auth')

const router = express.Router()

// 客户动态（新闻/公告）
router.get('/news', requirePermission('customer.view'), controller.newsList)
router.post('/news/refresh', requirePermission('customer.edit'), controller.newsRefresh)
// 客户资讯（公司基本资料）
router.get('/:id/profile', requirePermission('customer.view'), controller.profileDetail)
router.post('/:id/profile/refresh', requirePermission('customer.edit'), controller.profileRefresh)

router.get('/', requirePermission('customer.view', 'order.engineer.own'), controller.list)
router.post('/', requirePermission('customer.create'), controller.create)
router.get('/:id/delete-preview', requirePermission('customer.delete'), controller.deletePreview)
router.get('/:id/merge-preview', requirePermission('customer.merge'), controller.mergePreview)
router.post('/:id/contacts', requirePermission('customer.edit'), controller.createContact)
router.put('/:id', requirePermission('customer.edit'), controller.update)
router.delete('/:id', requirePermission('customer.delete'), controller.remove)
router.post('/:id/merge', requirePermission('customer.merge'), controller.merge)
router.get('/:id/devices', requirePermission('customer.view', 'device.view'), controller.devices)
router.get('/:id', requirePermission('customer.view'), controller.detail)

module.exports = router
