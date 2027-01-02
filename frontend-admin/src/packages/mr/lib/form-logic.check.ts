import { clearPreviewDraft, previewDraftFor, rememberPreviewDraft } from './preview-draft.ts'
import { countUpValue } from './count-up.ts'
import { calculateForm, normalizeCostTaxRates, quotationDetailItems, salesSubtotal, singleIntegrationItems } from './form-logic.ts'

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message)
}

const mixed = normalizeCostTaxRates([{ taxRate: 6 }, { taxRate: 13 }], '13%增值税')
assert(mixed[0].taxRate === 6 && mixed[1].taxRate === 13, '13%销售发票应保留逐项6%/13%成本税率')

const forced = normalizeCostTaxRates([{ taxRate: 13 }, { taxRate: 6 }], '6%普通发票')
assert(forced.every((item) => item.taxRate === 6), '6%销售发票应强制全部成本税率为6%')

const single = singleIntegrationItems(
  [{ name: '主设备', qty: 2, costInclTax: 113, taxRate: 13 }, { name: '不应保留的第二项' }, { name: '第三项' }],
  '13%增值税',
  ['敦阳'],
)
assert(single.length === 2, '单项系统集成应固定两项')
assert(single[1].name === '技术服务' && single[1].qty === 1 && single[1].costInclTax === 0, '第二项应重建为技术服务')
assert(single[1].installBy === '敦阳', '技术服务应继承装机对象')

const integrated = calculateForm({ pricingMode: 1, totalExcludingTax: 300, invoiceType: '13%增值税', items: [
  { name: 'A', qty: 1, costInclTax: 106, taxRate: 6 },
  { name: 'B', qty: 1, costInclTax: 113, taxRate: 13 },
] })
assert(integrated.items?.[0].unitPrice === 150 && integrated.items?.[1].unitPrice === 150, '多项系统集成应按采购成本（未税）分摊售价')

assert(salesSubtotal({ qty: 2, quotedUnitPrice: 130000 }) === 260000, '没有采购成本时应回退展示销售报价原始未税小计')
assert(salesSubtotal({ qty: 2, quotedUnitPrice: 130000, subtotal: 250000 }) === 250000, '已有最终计价结果时应优先显示MR销售小计')
const workstation = calculateForm({
  pricingMode: 2,
  totalExcludingTax: 11500,
  invoiceType: '13%增值税',
  items: singleIntegrationItems([{ name: 'HP Z2工作站', qty: 1, costInclTax: 11000, taxRate: 13 }], '13%增值税'),
})
assert(workstation.items?.[0].unitPrice === 11385 && workstation.items?.[1].unitPrice === 115, '单项系统集成应按99%/1%拆分未税销售额')
assert(workstation.items?.[0].costExcludingTax === 9734.51, '含税成本11000按13%应换算为未税Cost 9734.51')
assert(workstation.totals?.salesIncludingTax === 12995 && workstation.totals?.costIncludingTax === 11000, '含税销售与含税成本应和来源报价总额一致')

// 单项系统集成：主项仅采购（purchase_only，报价单仅有采购价无销售价）仍应分配 99%
const singlePurchaseOnly = calculateForm({
  pricingMode: 2,
  totalExcludingTax: 73341,
  invoiceType: '13%增值税',
  items: [
    { name: '阵列卡', qty: 7, unitPrice: null, purchaseOnly: true, costInclTax: 23100, taxRate: 13 },
    { name: '技术服务', qty: 1, unitPrice: null, costInclTax: 0, taxRate: 13 },
  ],
})
assert(singlePurchaseOnly.items?.[0].unitPrice !== null && Math.abs((singlePurchaseOnly.items?.[0].unitPrice ?? 0) - 10372.512857) < 0.001, '单项系统集成主项即使仅采购也应分配99%')
assert(singlePurchaseOnly.items?.[1].unitPrice === 733.41, '技术服务应分配1%')

const detailed = quotationDetailItems([
  { name: '有报价明细', unitPrice: 150, quotedUnitPrice: 120 },
  { name: '只有整包总额', unitPrice: 180, quotedUnitPrice: null },
])
assert(detailed[0].unitPrice === 120, '开明细应恢复销售报价原始单价')
assert(detailed[1].unitPrice === 180, '没有报价原价时应保留系统分摊价')

const adopted = calculateForm({ pricingMode: 1, totalExcludingTax: 450000, invoiceType: '13%增值税', items: [
  { name: 'A', qty: 2, quotedUnitPrice: 130000, costInclTax: 275634, taxRate: 13 },
  { name: 'B', qty: 1, quotedUnitPrice: 75000, costInclTax: 73512, taxRate: 13 },
  { name: 'C', qty: 1, quotedUnitPrice: 55000, costInclTax: 40836, taxRate: 13 },
  { name: 'D', qty: 3, quotedUnitPrice: 20000, costInclTax: 45900, taxRate: 13 },
  ] })
assert(JSON.stringify(adopted.items?.map((item) => item.unitPrice)) === JSON.stringify([130000, 75000, 55000, 20000]), '多项系统集成应保留完整销售报价逐项价')
assert(adopted.totals?.salesExcludingTax === 450000 && adopted.totals?.marginRate === 14.2808, '采用销售逐项价后汇总应与真实MR一致')

const allocated = calculateForm({ pricingMode: 1, totalExcludingTax: 450000, invoiceType: '13%增值税', items: [
  { name: 'A', qty: 2, costInclTax: 275634, taxRate: 13 },
  { name: 'B', qty: 1, costInclTax: 73512, taxRate: 13 },
  { name: 'C', qty: 1, costInclTax: 40836, taxRate: 13 },
  { name: 'D', qty: 3, costInclTax: 45900, taxRate: 13 },
  ] })
assert(allocated.totals?.salesExcludingTax === 450000, '按成本分摊时最后一项应吸收分币尾差')
const incomplete = calculateForm({ pricingMode: 1, totalExcludingTax: 100, invoiceType: '13%增值税', items: [
  { name: '待补成本', qty: 1, quotedUnitPrice: 100, costInclTax: null, taxRate: 13 },
  ] })
assert(incomplete.totals?.costExcludingTax === null && incomplete.totals?.costIncludingTax === null && incomplete.totals?.marginRate === null, '成本不完整时汇总不得显示为0或计算毛利')
// spec 021：手动开单兜底保留用户单价，总计按小计加总，采购税率允许留空
const manual = calculateForm({
  pricingMode: 4,
  totalExcludingTax: 999999,
  invoiceType: '13%增值税',
  items: [
    { name: '交换机一套', description: '含主机 ×1 + 模块 ×20', qty: 1, unitPrice: 1234.56, costInclTax: null, taxRate: null },
    { name: '安装服务', qty: 2, unitPrice: 100, quotedUnitPrice: 1, costInclTax: null, taxRate: null },
  ],
})
assert(JSON.stringify(manual.items?.map((item) => item.unitPrice)) === JSON.stringify([1234.56, 100]), '手动开单兜底不得分摊或用报价原价覆盖单价')
assert(JSON.stringify(manual.items?.map((item) => item.subtotal)) === JSON.stringify([1234.56, 200]), '手动开单兜底小计应为数量乘单价')
assert(manual.totalExcludingTax === 1434.56 && manual.totals?.salesExcludingTax === 1434.56, '手动开单兜底总计应由品项小计加总')
assert(manual.items?.every((item) => item.taxRate === null && item.marginRate === null), '手动开单兜底应保留空采购税率且不强算毛利')
assert(manual.totals?.costExcludingTax === null && manual.totals?.costIncludingTax === null && manual.totals?.marginRate === null, '手动开单兜底成本留空时汇总成本与毛利应为空')

assert(countUpValue(100, 0) === 0 && countUpValue(100, 0.5) === 87.5 && countUpValue(100, 1) === 100, '数字动画应从0缓出到目标值')
assert(countUpValue(100, -1) === 0 && countUpValue(100, 2) === 100, '数字动画进度应限制在0到1')

const saved = { id: 7, customerPo: '已保存', permissions: { canEdit: true } }
const draft = {
  entryKey: 'form-7', userId: 'sales', dirty: true, editing: false, contractNoInput: '',
  form: { ...saved, customerPo: '未保存', customerId: 42, items: [{ name: '新增品项', qty: 2 }] },
}
rememberPreviewDraft(draft)
clearPreviewDraft('other')
const returned = previewDraftFor('form-7', 'sales', { ...saved, permissions: { canEdit: true, canDelete: false } })
assert(returned?.dirty && returned.form.customerPo === '未保存' && returned.form.items?.[0].qty === 2, '退出预览或浏览器后退应保留未保存的字段、品项和脏标记')
assert(returned?.form.customerId === 42 && saved.customerPo === '已保存', '应按新客户加载联系人，预览不改已保存的单据')
assert(returned?.form.permissions?.canDelete === false, '恢复草稿仍应使用服务器最新权限')
assert(!previewDraftFor('form-7', 'sales', { ...saved, status: 'approved' }), '状态变化后不能恢复旧草稿')
assert(!previewDraftFor('form-7', 'sales', { ...saved, versionNo: 2 }), '旧草稿不能覆盖新版本')
assert(!previewDraftFor('other', 'sales', saved) && !previewDraftFor('form-7', 'other', saved), '其他历史记录或用户不应取到草稿')
assert(!previewDraftFor('form-7', 'sales', { ...saved, id: 8 }), '其他单据不应取到草稿')
assert(!previewDraftFor('form-7', 'sales', { ...saved, permissions: { canEdit: false } }), '权限变化后不能用旧草稿恢复编辑权限')
clearPreviewDraft('form-7')
assert(!previewDraftFor('form-7', 'sales', saved), '恢复后重新加载不能再次取出旧草稿')
rememberPreviewDraft({ ...draft, form: saved, dirty: false })
assert(!previewDraftFor('form-7', 'sales', saved), '报价导入自动保存成功后不应创建未保存草稿')
const review = { ...saved, status: 'in_review' as const, currentStepKey: 'assistant', permissions: { canEdit: true, canApprove: true } }
rememberPreviewDraft({ ...draft, form: review, editing: true })
assert(previewDraftFor('form-7', 'sales', review)?.editing, '应保留助理编辑模式')
rememberPreviewDraft({ ...draft, form: review, dirty: false, contractNoInput: 'C-1' })
const contract = previewDraftFor('form-7', 'sales', review)
assert(!previewDraftFor('form-7', 'sales', { ...review, permissions: { canEdit: true, canApprove: false } })?.contractNoInput, '失去签核权限时不能带回待填合同号')
assert(contract?.contractNoInput === 'C-1' && !contract.dirty, '独立回填的合同编号不应标记整单为未保存')
clearPreviewDraft('form-7')

console.log('mr form logic OK')
