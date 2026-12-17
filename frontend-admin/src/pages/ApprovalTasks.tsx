import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  CalendarClock, Ban, CheckCircle2, CircleCheck, CircleCheckBig, CircleDot, CircleMinus, CircleSlash, CircleX,
  Clock3, FileSignature, FileText, Forward, Hourglass, ListTodo, Minus, Package, PackageCheck,
  PauseCircle, Pencil, RefreshCw, RotateCcw, Search, Send, BellRing, ArrowRight, type LucideIcon,
} from 'lucide-react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Label } from '@/components/ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { DateRangePicker } from '@/components/ui/date-range-picker'
import { PageContainer, PageHeader } from '@/components/PageHeader'
import { ReasonConfirmDialog } from '@/components/ReasonConfirmDialog'
import { ResponsiveCard, ResponsiveList } from '@/components/ResponsiveList'
import { EmptyState } from '@/components/EmptyState'
import { SkeletonList } from '@/components/Skeleton'
import { indicatorSpan } from '@/components/StatusIndicator'
import { approveMr, listApprovalTasks, rejectMr, remindMr } from '@/packages/mr/client'
import { useAuth } from '@/contexts/AuthContext'
import { matchesSearchText } from '@/lib/text-i18n'
import type { ApprovalTask } from '@/packages/mr/types'

const VIEWS = [
  { key: 'pending', label: '待我处理', icon: Clock3 },
  { key: 'initiated', label: '我发起的', icon: Send },
  { key: 'completed', label: '我已处理', icon: CheckCircle2 },
] as const

type View = typeof VIEWS[number]['key']

function dateTime(value?: string | null) {
  return value ? String(value).replace('T', ' ').slice(0, 16) : '-'
}

// —— 状态/业务指示器（复用公共 StatusIndicator）——

const TASK_STATUS_INDICATOR: Record<string, { icon: LucideIcon; color: string; label: string }> = {
  pending: { icon: Hourglass, color: 'text-amber-600', label: '待处理' },
  approved: { icon: CircleCheck, color: 'text-emerald-600', label: '已同意' },
  rejected: { icon: CircleX, color: 'text-rose-500', label: '已驳回' },
  withdrawn: { icon: RotateCcw, color: 'text-slate-400', label: '已撤回' },
  reassigned: { icon: Forward, color: 'text-slate-400', label: '已转交' },
  paused: { icon: PauseCircle, color: 'text-rose-500', label: '配置暂停' },
  done: { icon: CircleCheckBig, color: 'text-emerald-600', label: '采购完成' },
  skipped: { icon: CircleMinus, color: 'text-slate-400', label: '无需采购' },
  cancelled: { icon: CircleSlash, color: 'text-slate-400', label: '已取消' },
  draft: { icon: Pencil, color: 'text-slate-400', label: '草稿' },
}

// spec 012：MR 系任务状态列对齐 MR 列表——单据业务状态 + 采购子状态（图标/色值与 MrListPage 同款）
const MR_BIZ_STATUS_INDICATOR: Record<string, { icon: LucideIcon; color: string; label: string }> = {
  draft: { icon: Pencil, color: 'text-slate-400', label: '草稿' },
  in_review: { icon: Hourglass, color: 'text-amber-600', label: '签核中' },
  approved: { icon: CircleCheck, color: 'text-emerald-600', label: '已通过' },
  rejected: { icon: CircleX, color: 'text-rose-500', label: '已驳回' },
  voided: { icon: CircleSlash, color: 'text-zinc-400', label: '已作废' },
}
const MR_PURCHASE_STATUS_INDICATOR: Record<string, { icon: LucideIcon; color: string; label: string }> = {
  pending: { icon: Package, color: 'text-amber-600', label: '待采购' },
  done: { icon: PackageCheck, color: 'text-emerald-600', label: '采购完成' },
  skipped: { icon: Minus, color: 'text-slate-400', label: '无需采购' },
  waiting_contract: { icon: FileText, color: 'text-sky-600', label: '待合同编号' },
}

function statusIndicator(task: ApprovalTask) {
  // spec 012：MR 系任务显示单据业务状态（任务状态已由「待我处理/我已处理」视图表达）；考勤任务保持任务状态
  if (task.businessType.startsWith('mr') && task.businessStatus) {
    const biz = MR_BIZ_STATUS_INDICATOR[task.businessStatus]
    if (biz) {
      // 作废审批中（单据锁定）优先于采购子状态展示——此时采购操作已暂停
      const voiding = task.businessStatus === 'approved' && task.businessVoidStatus === 'pending'
      const sub = voiding
        ? { icon: Ban, color: 'text-amber-600', label: '作废审批中' }
        : task.businessStatus === 'approved' && task.businessPurchaseStatus
          ? MR_PURCHASE_STATUS_INDICATOR[task.businessPurchaseStatus]
          : null
      return (
        <span className="inline-flex items-center gap-1.5">
          {indicatorSpan(biz.icon, biz.color, biz.label)}
          {sub ? (
            <>
              <ArrowRight className="h-3 w-3 shrink-0 text-amber-600/80" />
              {indicatorSpan(sub.icon, sub.color, sub.label)}
            </>
          ) : null}
        </span>
      )
    }
  }
  const conf = TASK_STATUS_INDICATOR[task.status] || { icon: Clock3, color: 'text-slate-400', label: task.status || '-' }
  return indicatorSpan(conf.icon, conf.color, conf.label)
}

// 业务列：MR 系冷色（签核 indigo / 采购 cyan / 合同 purple），考勤暖色 orange
const BIZ_INDICATOR: Record<string, { icon: LucideIcon; color: string; label: string }> = {
  mr: { icon: FileSignature, color: 'text-indigo-600', label: 'MR·签核' },
  mr_purchase: { icon: Package, color: 'text-cyan-600', label: 'MR·采购' },
  mr_contract_no: { icon: FileText, color: 'text-purple-600', label: 'MR·合同' },
  mr_void: { icon: Ban, color: 'text-rose-600', label: 'MR·作废' },
  attendance: { icon: CalendarClock, color: 'text-orange-600', label: '假勤' },
}

function businessIndicator(task: ApprovalTask) {
  const conf = BIZ_INDICATOR[task.businessType] || { icon: FileText, color: 'text-slate-400', label: task.businessType.toUpperCase() }
  return indicatorSpan(conf.icon, conf.color, conf.label)
}

/** 待办等待时长：≥48h 视为超期标红 */
function agingInfo(createdAt?: string | null) {
  if (!createdAt) return null
  const start = new Date(String(createdAt).replace(' ', 'T')).getTime()
  if (Number.isNaN(start)) return null
  const hours = Math.max(0, Math.floor((Date.now() - start) / 3600000))
  const days = Math.floor(hours / 24)
  const text = days > 0 ? `已等待 ${days} 天 ${hours % 24} 小时` : `已等待 ${hours} 小时`
  return { text, overdue: hours >= 48 }
}

/** 状态 hover / 触屏点击悬浮卡（fixed + Portal 定位，防表格遮挡与视口底部溢出）：发起/完成时间线 + 签核步骤链 */
function TaskStatusHover({ task }: { task: ApprovalTask }) {
  const [hover, setHover] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [pos, setPos] = useState<{ top: number; left: number; flipped: boolean } | null>(null)
  const ref = useRef<HTMLButtonElement>(null)
  const segs = ([
    { label: '发起', at: task.createdAt },
    { label: '完成', at: task.completedAt },
  ]).filter((seg) => seg.at)
  const steps = task.approvalSteps || []

  const show = () => {
    if (ref.current) {
      const rect = ref.current.getBoundingClientRect()
      const cardWidth = Math.min(250, window.innerWidth - 16)
      const left = Math.max(8, Math.min(rect.left, window.innerWidth - cardWidth - 8))
      const flipped = window.innerHeight - rect.bottom < 180 && rect.top > 180
      setPos({ top: flipped ? rect.top - 4 : rect.bottom + 4, left, flipped })
    }
    setHover(true)
  }

  useEffect(() => {
    if (!pinned) return
    const onDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return
      setPinned(false)
      setHover(false)
    }
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setPinned(false); setHover(false) }
    }
    document.addEventListener('pointerdown', onDown)
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('pointerdown', onDown)
      document.removeEventListener('keydown', onKey)
    }
  }, [pinned])

  if (!segs.length && !steps.length) return statusIndicator(task)
  return (
    <button
      ref={ref}
      type="button"
      className="inline-flex cursor-default items-center rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      onMouseEnter={show}
      onMouseLeave={() => { if (!pinned) setHover(false) }}
      onFocus={show}
      onBlur={() => { if (!pinned) setHover(false) }}
      onClick={(event) => {
        event.stopPropagation()
        if (pinned && hover) {
          setPinned(false)
          setHover(false)
        } else {
          setPinned(true)
          show()
        }
      }}
    >
      {statusIndicator(task)}
      {/* createPortal 到 body：行入场动画 list-row-enter 的 transform 会让行成为 fixed 包含块，
          直接渲染在行内会整体错位（踩过的坑） */}
      {hover && pos ? createPortal(
        <div
          className="pointer-events-none fixed z-[100] min-w-[190px] max-w-[min(260px,calc(100vw-16px))] rounded-lg border border-border bg-popover text-popover-foreground p-2.5 text-left text-xs shadow-lg"
          style={{ top: pos.top, left: pos.left, transform: pos.flipped ? 'translateY(-100%)' : undefined }}
        >
          {segs.map((seg) => (
            <div key={seg.label} className="flex items-center gap-1.5 text-muted-foreground">
              <span className="inline-flex h-4 w-4 items-center justify-center rounded-full bg-primary/10 text-primary"><CircleDot className="h-2.5 w-2.5" /></span>
              {seg.label} <span className="font-medium text-foreground">{dateTime(seg.at)}</span>
            </div>
          ))}
          {steps.length ? (
            <div className={segs.length ? 'mt-1.5 border-t border-slate-100 pt-1.5' : ''}>
              {(() => {
                const currentIdx = steps.findIndex((step) => !step.action)
                return steps.map((step, idx) => {
                  const isCurrent = idx === currentIdx
                  return (
                    <div key={`${step.seq}-${step.stepKey}`} className={`flex items-center gap-1.5 py-0.5 ${isCurrent ? 'text-foreground' : 'text-muted-foreground'}`}>
                      <span className={`inline-flex h-4 w-4 items-center justify-center rounded-full ${step.action === 'approve' ? 'bg-success-soft text-success-text' : step.action === 'reject' ? 'bg-destructive-soft text-destructive-text' : isCurrent ? 'bg-info-soft text-info-text' : 'bg-muted text-muted-foreground'}`}>
                        {step.action === 'approve' ? <CircleCheck className="h-2.5 w-2.5" /> : step.action === 'reject' ? <CircleX className="h-2.5 w-2.5" /> : <Hourglass className="h-2.5 w-2.5" />}
                      </span>
                      <span className={`flex-1 truncate ${isCurrent ? 'font-medium' : ''}`}>
                        {step.stepLabel}{step.approverName ? ` · ${step.approverName}` : ''}{isCurrent ? '（进行中）' : ''}
                      </span>
                      {step.decidedAt ? <span className="shrink-0 text-[11px]">{dateTime(step.decidedAt)}</span> : null}
                    </div>
                  )
                })
              })()}
            </div>
          ) : null}
        </div>,
        document.body,
      ) : null}
    </button>
  )
}

function taskFilterDate(task: ApprovalTask) {
  return String(task.completedAt || task.createdAt || '').replace('T', ' ').slice(0, 10)
}

function taskMatchesKeyword(task: ApprovalTask, keyword: string) {
  if (!keyword) return true
  return [
    task.title,
    task.customerName,
    task.ctrlNo,
    task.initiatorName,
    task.assigneeName,
    task.currentStepLabel,
    task.timeLabel,
  ].some((value) => matchesSearchText(value, keyword))
}

export function ApprovalTasks() {
  const { user } = useAuth()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const [view, setView] = useState<View>(() => {
    const param = searchParams.get('view')
    return VIEWS.some((item) => item.key === param) ? (param as View) : 'pending'
  })
  const [items, setItems] = useState<ApprovalTask[]>([])
  const [pendingCount, setPendingCount] = useState(0)
  const [counts, setCounts] = useState<{ pending: number; initiated: number; completed: number }>({ pending: 0, initiated: 0, completed: 0 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  // 筛选行（前端过滤，与工单处理/工单填写一致）
  const [searchQuery, setSearchQuery] = useState(searchParams.get('keyword') || '')
  const [startDate, setStartDate] = useState(searchParams.get('startDate') || '')
  const [endDate, setEndDate] = useState(searchParams.get('endDate') || '')
  // MR 签核行内快捷操作
  const [actingTaskId, setActingTaskId] = useState<string | number | null>(null)
  const [confirmAction, setConfirmAction] = useState<{ kind: 'approve' | 'remind'; task: ApprovalTask } | null>(null)
  const [rejectTask, setRejectTask] = useState<ApprovalTask | null>(null)
  const [rejectReason, setRejectReason] = useState('')
  const [rejectTarget, setRejectTarget] = useState<'sales' | 'assistant'>('sales')
  const [rejecting, setRejecting] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const data = await listApprovalTasks(view)
      setItems(data.items || [])
      setPendingCount(data.pendingCount || 0)
      if (data.counts) setCounts(data.counts)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '待办加载失败')
    } finally {
      setLoading(false)
    }
  }, [view])

  useEffect(() => { void load() }, [load])

  // 视图写入 URL（?view=initiated|completed），刷新后保持当前位置
  useEffect(() => {
    const next = new URLSearchParams(searchParams)
    if (view === 'pending') next.delete('view'); else next.set('view', view)
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true })
  }, [view, searchParams, setSearchParams])

  // 筛选条件写回 URL（replace，可刷新保持/分享）
  useEffect(() => {
    const keyword = searchQuery.trim()
    setSearchParams((prev) => {
      if ((prev.get('keyword') || '') === keyword
        && (prev.get('startDate') || '') === startDate
        && (prev.get('endDate') || '') === endDate) return prev
      const next = new URLSearchParams(prev)
      if (keyword) next.set('keyword', keyword); else next.delete('keyword')
      if (startDate) next.set('startDate', startDate); else next.delete('startDate')
      if (endDate) next.set('endDate', endDate); else next.delete('endDate')
      return next
    }, { replace: true })
  }, [searchQuery, startDate, endDate, setSearchParams])

  // 签核/审批动作后所有视图的计数都会变化，统一刷新
  useEffect(() => {
    const onApprovalChanged = () => { void load() }
    window.addEventListener('mr:approval-changed', onApprovalChanged)
    return () => window.removeEventListener('mr:approval-changed', onApprovalChanged)
  }, [load])

  const dateRange = useMemo(() => {
    if (startDate && endDate && startDate > endDate) return { start: endDate, end: startDate }
    return { start: startDate, end: endDate }
  }, [startDate, endDate])

  const filteredItems = useMemo(() => (
    items.filter((task) => {
      const date = taskFilterDate(task)
      if (dateRange.start && (!date || date < dateRange.start)) return false
      if (dateRange.end && (!date || date > dateRange.end)) return false
      return taskMatchesKeyword(task, searchQuery.trim())
    })
  ), [items, searchQuery, dateRange])

  const filtersActive = Boolean(searchQuery.trim() || dateRange.start || dateRange.end)

  const canQuickAct = useCallback((task: ApprovalTask) => (
    view === 'pending' && task.status === 'pending' && task.businessType === 'mr'
  ), [view])

  async function executeQuickApprove(task: ApprovalTask) {
    if (user && user.hasEngineerSignature === false) {
      toast.error('签核前请先设置手写签名：右上角头像 → 我的设置 → 手写签名')
      setConfirmAction(null)
      return
    }
    setActingTaskId(task.id)
    try {
      const next = await approveMr(task.businessId)
      toast.success(next.status === 'approved' ? 'MR 已完成全部签核' : '当前签核步骤已完成，流程已转至下一步')
      setConfirmAction(null)
      window.dispatchEvent(new CustomEvent('mr:approval-changed'))
      await load()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '签核失败')
    } finally {
      setActingTaskId(null)
    }
  }

  async function confirmReject() {
    if (!rejectTask || !rejectReason.trim()) return
    setRejecting(true)
    try {
      await rejectMr(rejectTask.businessId, rejectReason.trim(), rejectTarget)
      toast.success('已驳回并退回修改')
      setRejectTask(null)
      setRejectReason('')
      setRejectTarget('sales')
      window.dispatchEvent(new CustomEvent('mr:approval-changed'))
      await load()
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '驳回失败')
    } finally {
      setRejecting(false)
    }
  }

  function resetFilters() {
    setSearchQuery('')
    setStartDate('')
    setEndDate('')
  }

  /** 行内催办（spec 008）：「我发起的」视图里签核中的 MR 可催当前签核人，24h 节流 */
  const canRemindTask = useCallback((task: ApprovalTask) => (
    view === 'initiated' && task.businessType === 'mr' && task.businessStatus === 'in_review'
  ), [view])

  function remindThrottledUntil(task: ApprovalTask) {
    if (!task.lastRemindedAt) return false
    const time = new Date(String(task.lastRemindedAt).replace(' ', 'T')).getTime()
    return Number.isFinite(time) && Date.now() - time < 24 * 3600 * 1000
  }

  async function executeQuickRemind(task: ApprovalTask) {
    setActingTaskId(task.id)
    try {
      const result = await remindMr(task.businessId)
      toast.success('已催办，提醒邮件将发送给当前签核人')
      setItems((current) => current.map((item) => item.id === task.id ? { ...item, lastRemindedAt: result.remindedAt || new Date().toISOString() } : item))
      setConfirmAction(null)
    } catch (cause) {
      toast.error(cause instanceof Error ? cause.message : '催办失败')
    } finally {
      setActingTaskId(null)
    }
  }

  function remindAction(task: ApprovalTask, withText: boolean) {
    if (!canRemindTask(task)) return null
    const acting = actingTaskId === task.id
    const throttled = remindThrottledUntil(task)
    const lastText = task.lastRemindedAt ? String(task.lastRemindedAt).replace('T', ' ').slice(5, 16) : ''
    const title = throttled ? `已于 ${lastText} 催过，24 小时内只能催办一次` : '催办当前签核人'
    if (withText) return (
      <Button variant="ghost" size="sm" className="text-muted-foreground hover:bg-transparent hover:text-amber-600" disabled={acting || throttled} title={title}
        onClick={(event) => { event.stopPropagation(); setConfirmAction({ kind: 'remind', task }) }}>
        {acting ? <span className="btn-loader btn-loader-sm mr-1" aria-hidden="true" /> : <BellRing className="mr-1 h-4 w-4" />}
        催办
      </Button>
    )
    return (
      <button type="button" className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-amber-50 hover:text-amber-600 disabled:opacity-40" title={title} aria-label="催办"
        disabled={acting || throttled}
        onClick={(event) => { event.stopPropagation(); setConfirmAction({ kind: 'remind', task }) }}>
        {acting ? <span className="btn-loader btn-loader-xs" aria-hidden="true" /> : <BellRing className="h-3.5 w-3.5" />}
      </button>
    )
  }

  /** 行内快捷操作（仅 MR 签核待办；采购/合同/考勤任务需进详情页处理） */
  function quickActions(task: ApprovalTask, withText: boolean) {
    if (!canQuickAct(task)) return null
    const acting = actingTaskId === task.id
    const cls = withText
      ? 'text-muted-foreground hover:bg-transparent'
      : 'inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors disabled:opacity-40'
    return (
      <>
        {withText ? (
          <Button variant="ghost" size="sm" className={`${cls} hover:text-emerald-600`} disabled={acting}
            onClick={(event) => { event.stopPropagation(); setConfirmAction({ kind: 'approve', task }) }}>
            {acting ? <span className="btn-loader btn-loader-sm mr-1" aria-hidden="true" /> : <CircleCheck className="mr-1 h-4 w-4" />}
            同意
          </Button>
        ) : (
          <button type="button" className={`${cls} hover:bg-emerald-50 hover:text-emerald-600`} title="同意签核" aria-label="同意签核"
            disabled={acting}
            onClick={(event) => { event.stopPropagation(); setConfirmAction({ kind: 'approve', task }) }}>
            {acting ? <span className="btn-loader btn-loader-xs" aria-hidden="true" /> : <CircleCheck className="h-3.5 w-3.5" />}
          </button>
        )}
        {withText ? (
          <Button variant="ghost" size="sm" className={`${cls} hover:text-rose-600`} disabled={acting}
            onClick={(event) => { event.stopPropagation(); setRejectTask(task) }}>
            <CircleX className="mr-1 h-4 w-4" />
            驳回
          </Button>
        ) : (
          <button type="button" className={`${cls} hover:bg-rose-50 hover:text-rose-600`} title="驳回" aria-label="驳回"
            disabled={acting}
            onClick={(event) => { event.stopPropagation(); setRejectTask(task) }}>
            <CircleX className="h-3.5 w-3.5" />
          </button>
        )}
      </>
    )
  }

  /** 时间列：待我处理显示等待时长（≥48h 标红），其他视图显示完成/创建时间 */
  function timeCell(task: ApprovalTask) {
    if (view === 'pending' && task.status === 'pending') {
      const aging = agingInfo(task.createdAt)
      return (
        <div className="min-w-0 text-xs">
          {aging ? (
            <div className={aging.overdue ? 'font-medium text-rose-600' : 'text-foreground'}>{aging.text}</div>
          ) : null}
          <div className="text-muted-foreground">{dateTime(task.createdAt)}</div>
        </div>
      )
    }
    return <span className="text-sm text-muted-foreground">{dateTime(task.completedAt || task.createdAt)}</span>
  }

  function subtitleOf(task: ApprovalTask) {
    return task.businessType === 'attendance' ? (task.timeLabel || '-') : `${task.customerName || '-'} · ${task.ctrlNo || '未填 Ctrl.NO'}`
  }

  function renderTaskCard(task: ApprovalTask) {
    const canOpen = !['reassigned', 'paused'].includes(task.status)
    return (
      <ResponsiveCard
        onClick={canOpen ? () => navigate(task.detailPath) : undefined}
        title={task.title}
        status={statusIndicator(task)}
        subtitle={subtitleOf(task)}
        fields={[
          { label: '业务', value: businessIndicator(task) },
          { label: '发起人', value: task.initiatorName || '-' },
          { label: view === 'pending' ? '等待' : '时间', value: timeCell(task) },
        ]}
        actions={quickActions(task, true) ?? remindAction(task, true) ?? undefined}
      />
    )
  }

  return (
    <PageContainer>
      <PageHeader
        title="待办中心"
        subtitle="统一查看 MR 签核及其他系统接入的审批任务。"
        icon={ListTodo}
        actions={(
          <Button variant="outline" onClick={() => void load()} disabled={loading}>
            <RefreshCw className={`mr-2 size-4 ${loading ? 'animate-spin' : ''}`} />刷新
          </Button>
        )}
      />

      <div className="-mx-2 flex items-end gap-1 overflow-x-auto border-b border-border px-2 sm:mx-0 sm:px-1" role="tablist" aria-label="待办视图">
        {VIEWS.map((item) => {
          const Icon = item.icon
          const count = counts[item.key]
          const active = view === item.key
          return (
            <button
              key={item.key}
              type="button"
              role="tab"
              aria-selected={active}
              className={`-mb-px flex items-center gap-1.5 border-b-2 px-2.5 pb-2 pt-2.5 text-[13px] font-medium transition-colors sm:gap-2 sm:px-4 sm:pb-2.5 sm:pt-3 sm:text-sm ${
                active
                  ? "border-primary text-primary"
                  : "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground"
              }`}
              onClick={() => setView(item.key)}
            >
              <Icon className="hidden h-4 w-4 sm:block" />
              <span className="whitespace-nowrap">{item.label}</span>
              {count ? (
                <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                  active ? "bg-primary-soft text-primary" : "bg-muted text-muted-foreground"
                }`}>{count}</span>
              ) : null}
            </button>
          )
        })}
      </div>

      {error ? <div className="rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm text-destructive">{error}</div> : null}

      <Card>
        <CardContent className="p-3 sm:p-4">
          <div className="flex flex-wrap items-end gap-2 sm:gap-3">
            <div className="relative min-w-0 flex-1 basis-[260px]">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-9"
                placeholder="搜索标题 / 客户 / Ctrl.NO / 发起人"
                aria-label="全文搜索待办"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
            </div>
            <div className="min-w-0 w-full sm:w-[240px]">
              <DateRangePicker
                start={startDate}
                end={endDate}
                onChange={(nextStart, nextEnd) => { setStartDate(nextStart); setEndDate(nextEnd) }}
                placeholder="日期范围"
                ariaLabel="日期范围"
              />
            </div>
            <Button className="h-9 shrink-0 whitespace-nowrap px-2.5 sm:px-3" variant="outline" onClick={resetFilters}>
              <RotateCcw className="mr-1.5 h-4 w-4" />
              重置
            </Button>
          </div>
        </CardContent>
      </Card>

      <div className="overflow-hidden rounded-xl border bg-card">
        {loading ? (
          <SkeletonList rows={5} columns={4} />
        ) : filteredItems.length === 0 ? (
          <div className="p-2">
            <EmptyState
              title={filtersActive ? '无匹配当前筛选的结果' : '当前没有记录'}
              description={!filtersActive && view === 'pending' ? '待办都处理完了' : undefined}
            />
          </div>
        ) : (
          <div>
            <ResponsiveList items={filteredItems} keyExtractor={(task) => String(task.id)} renderCard={renderTaskCard}>
              <table className="w-full table-fixed caption-bottom text-sm">
                <colgroup>
                  <col className="w-[11%]" />
                  <col className="w-[35%]" />
                  <col className="w-[13%]" />
                  <col className="w-[13%]" />
                  <col className="w-[17%]" />
                  <col className="w-[11%]" />
                </colgroup>
                <TableHeader className="text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                  <TableRow>
                    <TableHead>业务</TableHead>
                    <TableHead>标题</TableHead>
                    <TableHead>发起人</TableHead>
                    <TableHead>状态</TableHead>
                    <TableHead>{view === 'pending' ? '等待 / 发起时间' : '时间'}</TableHead>
                    <TableHead>操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {filteredItems.map((task, rowIndex) => {
                    const canOpen = !['reassigned', 'paused'].includes(task.status)
                    return (
                      <TableRow
                        key={task.id}
                        className={`list-row-enter ${canOpen ? 'cursor-pointer' : 'opacity-70'}`}
                        style={{ animationDelay: `${Math.min(rowIndex * 40, 400)}ms` }}
                        role={canOpen ? 'button' : undefined}
                        tabIndex={canOpen ? 0 : undefined}
                        onClick={() => { if (canOpen) navigate(task.detailPath) }}
                        onKeyDown={(event) => {
                          if (!canOpen || event.target !== event.currentTarget) return
                          if (event.key === 'Enter' || event.key === ' ') {
                            event.preventDefault()
                            navigate(task.detailPath)
                          }
                        }}
                      >
                        <TableCell>{businessIndicator(task)}</TableCell>
                        <TableCell className="min-w-0">
                          <div className="min-w-0">
                            <div className="truncate font-medium" title={task.title}>{task.title}</div>
                            <div title={subtitleOf(task)} className="truncate text-xs text-muted-foreground">{subtitleOf(task)}</div>
                          </div>
                        </TableCell>
                        <TableCell className="min-w-0"><span title={task.initiatorName || '-'} className="block truncate text-sm">{task.initiatorName || '-'}</span></TableCell>
                        <TableCell><TaskStatusHover task={task} /></TableCell>
                        <TableCell className="whitespace-normal">{timeCell(task)}</TableCell>
                        <TableCell onClick={(event) => event.stopPropagation()}>
                          <div className="flex items-center gap-1">{quickActions(task, false) ?? remindAction(task, false) ?? <span className="text-xs text-muted-foreground">-</span>}</div>
                        </TableCell>
                      </TableRow>
                    )
                  })}
                </TableBody>
              </table>
            </ResponsiveList>
          </div>
        )}
      </div>

      <Dialog open={Boolean(rejectTask)} onOpenChange={(open) => { if (!open) { setRejectTask(null); setRejectReason(''); setRejectTarget('sales') } }}>
        <DialogContent variant="confirm" className="sm:max-w-[460px]">
          <DialogHeader>
            <DialogTitle>驳回 MR 申请</DialogTitle>
            <DialogDescription>
              {rejectTask ? `「${rejectTask.title}」` : ''}请选择退回对象并填写原因；完成修改后，签核流程将从助理步骤重新开始。
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-1.5">
              <Label>退回对象</Label>
              <Select value={rejectTarget} onValueChange={(value) => setRejectTarget(value as 'sales' | 'assistant')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="sales">业务负责人</SelectItem>
                  <SelectItem value="assistant">对应助理</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label>驳回原因</Label>
              <Textarea rows={4} value={rejectReason} onChange={(event) => setRejectReason(event.target.value)} />
            </div>
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => { setRejectTask(null); setRejectReason(''); setRejectTarget('sales') }}>取消</Button>
            <Button disabled={rejecting || !rejectReason.trim()} onClick={() => void confirmReject()}>
              {rejecting ? <span className="btn-loader mr-1.5" aria-hidden="true" /> : null}
              确认驳回
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <ReasonConfirmDialog
        open={Boolean(confirmAction)}
        title={confirmAction?.kind === 'approve' ? '同意签核' : '催办签核人'}
        description={confirmAction
          ? (confirmAction.kind === 'approve'
            ? `确认同意「${confirmAction.task.title}」的签核？`
            : `确定催办「${confirmAction.task.title}」的当前签核人吗？系统会向其发送提醒邮件。`)
          : undefined}
        confirmLabel={confirmAction?.kind === 'approve' ? '确认同意' : '发送催办'}
        loading={Boolean(confirmAction && actingTaskId === confirmAction.task.id)}
        onCancel={() => setConfirmAction(null)}
        onConfirm={() => {
          if (!confirmAction) return
          return confirmAction.kind === 'approve'
            ? executeQuickApprove(confirmAction.task)
            : executeQuickRemind(confirmAction.task)
        }}
      />
    </PageContainer>
  )
}
