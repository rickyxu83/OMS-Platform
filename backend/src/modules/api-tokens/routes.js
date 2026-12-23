const express = require('express')
const controller = require('./controller')

const router = express.Router()

router.use(controller.requireSessionAuth)
router.get('/mine', controller.listMine)
router.post('/mine', controller.createMine)
router.patch('/mine/:id', controller.updateMine)
router.delete('/mine/:id', controller.revokeMine)

module.exports = router
