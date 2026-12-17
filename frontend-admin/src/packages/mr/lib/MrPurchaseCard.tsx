import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent } from 'react'
import { Ban, CheckCircle2, ClipboardPen, Loader2, Save, ShoppingCart } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { saveMrPurchaseDraft, submitMrPurchase } from '../client'
import type { MrOrder } from '../types'
import { isInternalVendor } from './form-logic'
import { SectionCard } from './mr-ui'

const PURCHASE_STATUS: Record<string, { label: string; className: string }> = {
  pending: { label: '待采购填写', className: 'border-amber-200 bg-amber-100 text-amber-800' },
  done: { label: '采购完成', className: 'border-emerald-200 bg-emerald-100 text-emerald-800' },
  skipped: { label: '无需采购', className: 'border-border bg-muted text-muted-foreground' },
}

function dateTime(value?: string | null) {
  return value ? String(value).replace('T', ' ').slice(0, 16) : '-'
}

export function MrPurchaseCard({ order, onChanged, onDraftSaved }: { order: MrOrder; onChanged: (next: MrOrder) => void; onDraftSaved?: () => void }) {
  type PurchaseDraft = { companyPartNo: string; purchaseOrderNo: string; shipmentNo: string }
  const blankDraft = (): PurchaseDraft => ({ companyPartNo: '', purchaseOrderNo: '', shipmentNo: '' })
  const [draft, setDraft] = useState<Record<string, PurchaseDraft>>({})
  const [batchNo, setBatchNo] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())
  const [note, setNote] = useState('')
  // 分动作跟踪忙碌状态：暂存/提交各自转自己的圈，避免一个请求两个按钮同时 spin
  const [busyAction, setBusyAction] = useState<'draft' | 'submit' | null>(null)
  const busy = busyAction !== null

  const items = order.items || []
  const status = String(order.purchaseStatus || '')
  const editable = Boolean(order.permissions?.canPurchase) && ['pending', 'done'].includes(status)
  // 无供应商或供应商为敦阳/敦沪（内部承担，台湾敦阳除外）的品项没有外部下单对象，不强制采购单号，但仍需填公司料号
  const hasVendor = (item: { vendor?: string | null }) => {
    const vendor = String(item.vendor || '').trim()
    return vendor !== '' && !isInternalVendor(vendor)
  }
  const vendorItemCount = items.filter(hasVendor).length

  useEffect(() => {
    const next: Record<string, PurchaseDraft> = {}
    for (const item of items) next[String(item.id)] = { companyPartNo: item.companyPartNo || '', purchaseOrderNo: item.purchaseOrderNo || '', shipmentNo: item.shipmentNo || '' }
    setDraft(next)
    setNote(order.purchaseNote || '')
    setSelected(new Set())
  }, [order.id, order.purchaseStatus, order.purchasedAt]) // eslint-disable-line react-hooks/exhaustive-deps

  if (!status || order.status !== 'approved') return null
  const statusMeta = PURCHASE_STATUS[status] || { label: status, className: 'border-border bg-muted text-muted-foreground' }

  const applyBatch = () => {
    const value = batchNo.trim()
    if (!value || selected.size === 0) return
    setDraft((current) => {
      const next = { ...current }
      for (const key of selected) next[key] = { ...(next[key] || blankDraft()), purchaseOrderNo: value }
      return next
    })
    setSelected(new Set())
  }

  const toggleAll = (checked: boolean) => {
    setSelected(checked ? new Set(items.map((item) => String(item.id))) : new Set())
  }

  const dragRef = useRef<{ active: boolean; mode: 'add' | 'remove' }>({ active: false, mode: 'add' })
  const anchorRef = useRef<number | null>(null)
  const cardRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const stop = () => { dragRef.current.active = false }
    window.addEventListener('mouseup', stop)
    return () => window.removeEventListener('mouseup', stop)
  }, [])

  // 点击卡片外的页面空白处时清除已选
  useEffect(() => {
    const onDocumentMouseDown = (event: MouseEvent) => {
      if (!selected.size) return
      if (cardRef.current && !cardRef.current.contains(event.target as Node)) setSelected(new Set())
    }
    document.addEventListener('mousedown', onDocumentMouseDown)
    return () => document.removeEventListener('mousedown', onDocumentMouseDown)
  }, [selected.size])

  const setItemSelected = (index: number, mode: 'add' | 'remove') => {
    const item = items[index]
    const itemId = item?.id
    if (itemId === undefined || itemId === null || !hasVendor(item)) return
    const key = String(itemId)
    setSelected((current) => {
      const next = new Set(current)
      if (mode === 'add') next.add(key)
      else next.delete(key)
      return next
    })
  }

  const selectRange = (from: number, to: number) => {
    const [start, end] = from <= to ? [from, to] : [to, from]
    setSelected((current) => {
      const next = new Set(current)
      for (let i = start; i <= end; i += 1) {
        const item = items[i]
        if (item?.id !== undefined && item?.id !== null && hasVendor(item)) next.add(String(item.id))
      }
      return next
    })
  }

  const onRowMouseDown = (index: number, event: ReactMouseEvent<HTMLTableRowElement>) => {
    if (!editable || event.button !== 0) return
    if ((event.target as HTMLElement).closest('input, textarea, button, a')) return
    if (!hasVendor(items[index])) return
    if (event.shiftKey && anchorRef.current !== null) {
      selectRange(anchorRef.current, index)
      event.preventDefault()
      return
    }
    const key = String(items[index]?.id)
    const mode = selected.has(key) ? 'remove' : 'add'
    dragRef.current = { active: true, mode }
    anchorRef.current = index
    setItemSelected(index, mode)
    event.preventDefault()
  }

  const onRowMouseEnter = (index: number) => {
    if (!dragRef.current.active) return
    setItemSelected(index, dragRef.current.mode)
  }

  const saveDraft = async () => {
    if (!order.id) return
    setBusyAction('draft')
    try {
      const next = await saveMrPurchaseDraft(order.id, {
        items: items.map((item) => {
          const entry = draft[String(item.id)]
          return {
            id: item.id as string | number,
            companyPartNo: (entry?.companyPartNo || '').trim(),
            purchaseOrderNo: (entry?.purchaseOrderNo || '').trim(),
            shipmentNo: (entry?.shipmentNo || '').trim(),
          }
        }),
        note: note.trim() || undefined,
      })
      toast.success('已暂存，可下次继续填写')
      onChanged(next)
      // 暂存后回列表（2026-09-21 佬裁决）：采购的典型动作是「这单今天先到这」，继续处理下一单
      onDraftSaved?.()
    } catch (error) {
      toast.error((error as Error).message || '暂存失败')
    } finally {
      setBusyAction(null)
    }
  }

  const submit = async () => {
    if (!order.id) return
    // spec 013：公司料号全品项必填；有外部供应商的品项还需采购单号（后端同样校验，这里先给友好提示）
    const missingPartNo = items.find((item) => !(draft[String(item.id)]?.companyPartNo || '').trim())
    if (missingPartNo) {
      toast.error(`第 ${items.indexOf(missingPartNo) + 1} 项还没填公司料号，所有品项都需填写`)
      return
    }
    const missingPo = items.find((item) => hasVendor(item) && !(draft[String(item.id)]?.purchaseOrderNo || '').trim())
    if (missingPo) {
      toast.error(`第 ${items.indexOf(missingPo) + 1} 项有外部供应商，需填写采购单号`)
      return
    }
    setBusyAction('submit')
    try {
      const next = await submitMrPurchase(order.id, {
        items: items.map((item) => {
          const entry = draft[String(item.id)]
          return {
            id: item.id as string | number,
            companyPartNo: (entry?.companyPartNo || '').trim(),
            purchaseOrderNo: (entry?.purchaseOrderNo || '').trim(),
            shipmentNo: (entry?.shipmentNo || '').trim(),
          }
        }),
        note: note.trim() || undefined,
      })
      toast.success('采购单号已提交')
      window.dispatchEvent(new Event('mr:approval-changed'))
      onChanged(next)
    } catch (error) {
      toast.error((error as Error).message || '采购单号提交失败')
    } finally {
      setBusyAction(null)
    }
  }

  return (
    <div ref={cardRef}>
    <SectionCard
      id="purchase"
      title="采购单号"
      icon={ShoppingCart}
      description="MR 签核通过后，由采购为每个品项填写公司料号；有外部供应商的品项还需填写向供应商下单的采购单号。多个厂商分天下单时可随时点「暂存」保存进度，全部填完后再提交。"
      actions={<span className={`inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium ${statusMeta.className}`}>{statusMeta.label}</span>}
    >
      <div className="space-y-3 text-sm">
        {status === 'pending' && order.purchaseAssigneeName ? (
          <p className="text-muted-foreground">当前采购负责人：{order.purchaseAssigneeName}</p>
        ) : null}
        {status === 'pending' && order.purchaseAssignmentError ? (
          <p className="rounded-md border border-red-200 bg-red-50 px-3 py-2 text-red-700">{order.purchaseAssignmentError}</p>
        ) : null}
        {['done', 'skipped'].includes(status) ? (
          <p className="flex items-center gap-2 text-muted-foreground">
            {status === 'done' ? <CheckCircle2 className="size-4 text-emerald-600" /> : <Ban className="size-4 text-zinc-500" />}
            {order.purchasedByName || '-'} · {dateTime(order.purchasedAt)}
            {order.purchaseNote ? <span className="text-foreground">（{order.purchaseNote}）</span> : null}
          </p>
        ) : null}

        {status !== 'skipped' ? (
          <div className="overflow-hidden rounded-lg border">
            <Table className="table-fixed">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-12">项目</TableHead>
                  <TableHead>品名 / 描述</TableHead>
                  <TableHead className="w-36">公司料号 *</TableHead>
                  <TableHead className="w-36">供应商</TableHead>
                  <TableHead className="w-48">采购单号（有厂商必填）</TableHead>
                  <TableHead className="w-48">出货单号</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((item, index) => {
                  const noVendor = !hasVendor(item)
                  return (
                  <TableRow
                    key={item.id || index}
                    className={`${selected.has(String(item.id)) ? 'bg-primary/10' : ''} ${editable && !noVendor ? 'cursor-pointer select-none' : ''} ${noVendor ? 'opacity-60' : ''}`}
                    onMouseDown={(event) => onRowMouseDown(index, event)}
                    onMouseEnter={() => onRowMouseEnter(index)}
                  >
                    <TableCell className="text-center">{index + 1}</TableCell>
                    <TableCell className="whitespace-normal py-1.5">
                      <div className="truncate break-words font-medium" title={item.name || ''}>{item.name || '-'}</div>
                      {item.description ? <div className="truncate break-words text-xs text-muted-foreground" title={item.description}>{item.description}</div> : null}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {editable ? (
                        <Input
                          value={draft[String(item.id)]?.companyPartNo ?? ''}
                          placeholder="公司料号"
                          aria-label={`第 ${index + 1} 项公司料号`}
                          onChange={(event) => setDraft((current) => ({ ...current, [String(item.id)]: { ...(current[String(item.id)] || blankDraft()), companyPartNo: event.target.value } }))}
                        />
                      ) : (
                        <span>{item.companyPartNo || '-'}</span>
                      )}
                    </TableCell>
                    <TableCell className="truncate" title={item.vendor || ''}>{item.vendor || '-'}</TableCell>
                    <TableCell className="whitespace-normal">
                      {noVendor ? (
                        <span className="text-xs text-muted-foreground">无需采购</span>
                      ) : editable ? (
                        <Input
                          value={draft[String(item.id)]?.purchaseOrderNo ?? ''}
                          placeholder="采购单号"
                          aria-label={`第 ${index + 1} 项采购单号`}
                          onChange={(event) => setDraft((current) => ({ ...current, [String(item.id)]: { ...(current[String(item.id)] || blankDraft()), purchaseOrderNo: event.target.value } }))}
                        />
                      ) : (
                        <span>{item.purchaseOrderNo || '-'}</span>
                      )}
                    </TableCell>
                    <TableCell className="whitespace-normal">
                      {noVendor ? (
                        <span className="text-xs text-muted-foreground">—</span>
                      ) : editable ? (
                        <Input
                          value={draft[String(item.id)]?.shipmentNo ?? ''}
                          placeholder="出货单号"
                          aria-label={`第 ${index + 1} 项出货单号`}
                          onChange={(event) => setDraft((current) => ({ ...current, [String(item.id)]: { ...(current[String(item.id)] || blankDraft()), shipmentNo: event.target.value } }))}
                        />
                      ) : (
                        <span>{item.shipmentNo || '-'}</span>
                      )}
                    </TableCell>
                  </TableRow>
                  )
                })}
              </TableBody>
            </Table>
          </div>
        ) : null}

        {editable ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center gap-2">
              <Input value={batchNo} onChange={(event) => setBatchNo(event.target.value)} placeholder="采购单号" className="w-64" />
              <Button type="button" variant="outline" onClick={applyBatch} disabled={busy || !batchNo.trim() || selected.size === 0}>
                填入所选{selected.size > 0 ? `（已选 ${selected.size} 项）` : ''}
              </Button>
              <Button type="button" variant="ghost" onClick={() => setSelected(new Set(items.filter(hasVendor).map((item) => String(item.id))))}>全选</Button>
              {selected.size > 0 ? <Button type="button" variant="ghost" onClick={() => setSelected(new Set())}>清除选择</Button> : null}
            </div>
            <p className="text-xs text-muted-foreground">按住鼠标左键拖过品项行即可多选（再次拖过已选行可取消），Shift+点击可选连续区间。</p>
            <Textarea rows={2} value={note} placeholder="采购备注（选填）" onChange={(event) => setNote(event.target.value)} />
            <div className="flex flex-wrap gap-2">
              {status === 'pending' ? (
                <Button type="button" variant="outline" disabled={busy} onClick={() => void saveDraft()}>
                  {busyAction === 'draft' ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Save className="mr-2 size-4" />}暂存
                </Button>
              ) : null}
              <Button type="button" disabled={busy} onClick={() => void submit()}>
                {busyAction === 'submit' ? <Loader2 className="mr-2 size-4 animate-spin" /> : <ClipboardPen className="mr-2 size-4" />}提交采购单号
              </Button>
            </div>
          </div>
        ) : null}
      </div>
    </SectionCard>
    </div>
  )
}
