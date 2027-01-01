import type { MrOrder } from '../types'

interface PreviewDraft {
  entryKey: string
  userId: string | undefined
  form: MrOrder
  dirty: boolean
  editing: boolean
  contractNoInput: string
}

// 两种返回方式都回到原表单的历史条目。只在内存暂存原始编辑值，和打印用的计算结果分开。
let pending: PreviewDraft | null = null

export function rememberPreviewDraft(draft: PreviewDraft) {
  pending = draft.dirty || draft.editing || draft.contractNoInput !== (draft.form.contractNo || '') ? draft : null
}

export function previewDraftFor(entryKey: string, userId: string | undefined, order: MrOrder): PreviewDraft | null {
  if (!pending || pending.entryKey !== entryKey || pending.userId !== userId) return null
  const { form, contractNoInput } = pending
  if (!order.permissions?.canEdit || String(form.id) !== String(order.id)) return null
  if (form.status !== order.status || form.versionNo !== order.versionNo || form.currentStepKey !== order.currentStepKey) return null

  const canFillContract = order.status === 'in_review' && order.currentStepKey === 'assistant' && order.permissions.canApprove
  return {
    ...pending,
    form: pending.dirty ? { ...form, permissions: order.permissions } : order,
    contractNoInput: canFillContract && contractNoInput !== (form.contractNo || '') ? contractNoInput : order.contractNo || '',
  }
}

export function clearPreviewDraft(entryKey: string) {
  if (pending?.entryKey === entryKey) pending = null
}
