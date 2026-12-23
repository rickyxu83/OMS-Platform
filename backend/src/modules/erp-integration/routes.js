const express = require('express')
const controller = require('./controller')
const { requireRoles } = require('../../middleware/auth')

const router = express.Router()
// 绑定/引入/对齐写操作：管理员与运营负责人（后续如需放开另报徐裁决）
const requireErpManager = requireRoles('admin', 'operations_director')

// 所有已登录工作台用户可读速查（只读镜像层，零 Oracle 压力；桌面+手机）
router.get('/health', controller.health)
router.get('/customers', controller.searchCustomers)
router.get('/inventory', controller.searchInventory)
router.get('/purchase', controller.searchPurchase)
router.get('/shipment', controller.searchShipment)

// 按需引入与对齐绑定（写 OMS，不写 ERP）
router.post('/customers/import', requireErpManager, controller.importCustomer)
// 新客户一键同步 ERP（自动挑桶取号撞号重试；写 ERP 经 writer sidecar，仅测试库）
router.post('/customers/:omsCustomerId/create-in-erp', requireErpManager, controller.createCustomerInErp)
router.get('/align', controller.listAlign)
router.post('/align/run', requireErpManager, controller.runAlign)
router.post('/align/:id', requireErpManager, controller.reviewAlign)

// 工号自动匹配（COM_SEC 镜像 → OMS 用户姓名匹配；管理员/运营负责人）
router.get('/employee-match', requireErpManager, controller.listEmployeeMatch)
router.post('/employee-match/bind', requireErpManager, controller.bindEmployee)

module.exports = router
