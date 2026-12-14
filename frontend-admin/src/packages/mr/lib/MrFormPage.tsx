import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate, useParams } from 'react-router-dom'
import { AlertTriangle, ArrowLeft, BellRing, CopyPlus, Download, Eye, File, FileDown, FileSpreadsheet, FileText, ImageIcon, Loader2, MoreHorizontal, Paperclip, Pencil, Plus, Save, Search, Send, ShieldCheck, Trash2, Undo2, Upload, X, Zap } from 'lucide-react'
import { toast } from 'sonner'
import { SHOW_MR_QUOTE_V2 } from '@/lib/feature-flags'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DatePicker } from '@/components/ui/date-picker'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useLanguage } from '@/contexts/LanguageContext'
import { CustomerIndexSuggestions } from '@/components/CustomerIndexSuggestions'
import { customerMatches, groupCustomersByInitial } from '@/lib/customer-index'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { Textarea } from '@/components/ui/textarea'
import { ErrorToast } from '@/components/ErrorToast'
import { useAuth } from '@/contexts/AuthContext'
import {
  approveMr,
  createMr,
  deleteMr,
  deleteQuotationFile,
  downloadMrDocument,
  downloadQuotation,
  fetchQuotationBlob,
  getMr,
  getMrConstants,
  loadCustomer,
  loadMrReferences,
  rejectMr,
  reassignMrSales,
  remindMr,
  submitMr,
  updateMr,
  uploadMrAttachments,
  voidMr,
  decideVoidMr,
  withdrawMr,
} from '../client'
import type { CustomerOption, CustomerRenameCandidate, CustomerResolutionPayload, MrConstants, MrItem, MrOrder, QuotationFile, QuotationImportResult, SalesPreferences, ScheduleEntry, UserOption, VendorOption } from '../types'
import { resolveApiBase } from '@/services/api'
import { ApprovalPanel } from './ApprovalPanel'
import { MrContractNoCard } from './MrContractNoCard'
import { MrPurchaseCard } from './MrPurchaseCard'
import { MrDocumentView } from './MrPrintPage'
import { calculateForm, blankItem, defaultCostTaxRate, normalizeCostTaxRates, quotationDetailItems, singleIntegrationItems } from './form-logic'
import { MR_COMPANIES, mrCompanyOf, mrWorkOptionsFor } from './companies'
import { MR_SECTIONS, itemIndexOf, scrollToSection, sectionOfField } from './form-sections'
import { SectionNav, SummaryPanel, WorkbenchMetrics } from './MrFormRail'
import { MrItemTable } from './MrItemTable'
import {
  AnimatedMoney,
  AnimatedPercent,
  BinaryChoice,
  Field,
  SectionCard,
  SmartCombobox,
  StatusBadge,
  SubPanel,
  WorkOptions,
  choiceValue,
  money,
  percent,
  textValue,
} from './mr-ui'
import { QuotationImportDialog } from './QuotationImportDialog'
import { OfficePreviewContent, isUnsupportedOfficeName, officePreviewType } from '@/components/OfficePreviewContent'
import { PdfPreview } from '@/components/PdfPreview'

const PRICING_LABELS: Record<number, string> = { 1: '多项系统集成', 2: '单项系统集成', 3: '开明细', 4: '手动开单兜底' }
const SECTION_ICON = (id: string) => MR_SECTIONS.find((section) => section.id === id)?.icon
const WORKBENCH_SECTIONS = ['identity', 'trade', 'items', 'billing', 'delivery', 'remark', 'approval']
  .map((id) => MR_SECTIONS.find((section) => section.id === id))
  .filter((section): section is (typeof MR_SECTIONS)[number] => Boolean(section))
function suggestPricingMode(result: QuotationImportResult) {
  const itemText = (result.items || []).map((item) => `${item.name || ''} ${item.description || ''}`).join(' ')
  const sourceText = (result.sources || []).map((source) => source.name).join(' ')
  const deliveryText = result.metadata?.delivery || ''
  const serviceSignal = /安装|装机|实施|部署|送达安装|维保|续保|保固|服务|support|warranty/i.test(`${itemText} ${sourceText} ${deliveryText}`)
  const purchaseCount = (result.sources || []).filter((source) => source.role === 'purchase').length
  if ((result.items || []).length === 1 && serviceSignal) return { mode: 2, reason: '仅识别到一个主要品项，且包含安装或服务内容' }
  if ((result.items || []).length > 1 || purchaseCount > 1) return { mode: 1, reason: `识别到 ${result.items.length} 个品项或多份供应商成本文件` }
  return { mode: 3, reason: (result.items || []).length === 1 ? '仅识别到一个品项，且未发现整包集成、安装或服务内容' : '未识别到可供系统集成归类的多个品项或安装服务内容' }
}
function suggestInvoiceType(result: QuotationImportResult) {
  const rate = Number(result.metadata?.taxRate)
  if (rate === 6) {
    const text = `${result.metadata?.delivery || ''} ${(result.items || []).map((item) => `${item.name || ''} ${item.description || ''}`).join(' ')}`
    return /服务|维保|續保|续保|保固|support|warranty/i.test(text) ? '6%服务发票' : '6%普通发票'
  }
  return rate === 13 ? '13%普通发票' : ''
}
type ValidationError = { field?: string; message?: string }
type Decision = 'approve' | 'reject' | 'withdraw' | 'void' | 'voidApprove' | 'voidReject' | null

function syncInstallOptions(items: MrItem[], previous: string[], next: string[]) {
  const oldDefaults = new Set(previous.filter((value) => value !== 'NO'))
  const newDefaults = next.filter((value) => value !== 'NO')
  return items.map((item) => {
    const existing = String(item.installBy || '').split(/[,，、]/).map((value) => value.trim()).filter(Boolean)
    const manual = existing.filter((value) => !oldDefaults.has(value))
    return { ...item, installBy: [...new Set([...newDefaults, ...manual])].join('、') }
  })
}


function asNumber(value: string) {
  return value === '' ? null : Number(value)
}

function paymentFromQuotation(text?: string) {
  const source = String(text || '')
  for (const days of [30, 60, 90, 120]) if (source.includes(String(days))) return `月结${days}天`
  return undefined
}

function normalizeLookup(value?: string | null) {
  return String(value || '').toLowerCase().replace(/[\s（）()\-—_,，。]/g, '')
}

function contactByName(contacts: CustomerOption['contacts'], value?: string | null) {
  const target = normalizeLookup(value)
  return (contacts || []).find((contact) => target && normalizeLookup(contact.name) === target)
}
function validationDetails(error: unknown): ValidationError[] {
  const details = (error as Error & { details?: unknown })?.details
  return Array.isArray(details) ? details.filter((item): item is ValidationError => Boolean(item && typeof item === 'object')) : []
}

const CHANGE_LABELS: Record<string, string> = {
  customerId: '客户', customerContactId: '客户联系人', salesOwnerId: '业务负责人', customerName: '客户名称', contactName: '联系人',
  caseCategory: '项目分类', customerPo: '客户 P/O', ctrlNo: 'Ctrl.NO', invoiceType: '发票类型', pricingMode: '计价模式', totalExcludingTax: '未税总计',
  invoiceProcess: '开票方式', billingContent: '开票内容', invoiceRecipient: '发票收件人', invoiceRecipientTel: '发票收件电话', invoiceRecipientMail: '发票收件邮箱', billingTiming: '开票/收款时间', purchaser: '采购联系人', purchaserTel: '采购联系电话', purchaserMail: '采购联系邮箱',
  recipient: '收货人', recipientTel: '收货联系电话', recipientMail: '收货邮箱', paymentTerms: '付款条件', paymentOther: '付款条件说明', splitDelivery: '是否允许分批交付',
  acceptance: '验收条件', acceptanceOther: '验收说明', installOptions: '装机承担方', maintenanceOptions: '维护承担方', hasContract: '是否有合同', contractNo: '合同编号', penaltyContent: '罚则说明',
  fillDate: '填表日期', latestDeliveryDate: '最晚交付日期', deliveryLocation: '交付地点', shipmentNo: '出货单编号', deliveryTerms: '交付条款', remark: '备注', approvalSteps: '签核流程', totals: '金额汇总',
  grossProfitRecognitionStartMonth: '毛利认列起始日期', grossProfitRecognitionAmount: '首期认列毛利', remainingRecognizableGrossProfit: '剩余可认列毛利总额（按季）', taiwanBusinessTransferStartMonth: '台湾业务转拨起始日期', taiwanBusinessTransferAmount: '首期台湾业务转拨金额', remainingTaiwanBusinessTransfer: '剩余台湾业务待转拨总额（按季）', grossProfitRecognitions: '毛利认列', taiwanBusinessTransfers: '台湾业务转拨',
  salesExcludingTax: '未税总计', vat: '销售税额', salesIncludingTax: '含税总计', costExcludingTax: '采购价（未税）', costIncludingTax: '采购价（含税）', marginRate: '整单毛利率',
}
const ITEM_CHANGE_LABELS: Record<string, string> = { companyPartNo: '公司料号', oemSpec: '原厂规格', name: '品名', description: '品名描述', warrantyService: '保固与服务', installBy: '装机方', qty: '数量', unitPrice: '未税单价', subtotal: '未税小计', vendor: '供应商', costInclTax: '采购价（含税）', taxRate: '采购税率', purchaseOrderNo: '采购单号', shipmentNo: '出货单号', costSource: '采购价来源' }
function changeLabel(path: string) {
  const item = path.match(/^items\.(\d+)(?:\.(.+))?$/)
  if (item) return `第 ${Number(item[1]) + 1} 项${item[2] ? ` · ${ITEM_CHANGE_LABELS[item[2]] || item[2]}` : ''}`
  const [root, nested] = path.split('.')
  const suffix = nested === undefined ? '' : /^\d+$/.test(nested) ? ` · ${Number(nested) + 1}` : ` · ${CHANGE_LABELS[nested] || nested}`
  return `${CHANGE_LABELS[root] || root}${suffix}`
}
function changeValue(value: unknown) {
  if (value === null || value === undefined || value === '') return '-'
  if (Array.isArray(value)) return value.join('、') || '-'
  if (typeof value === 'object') return JSON.stringify(value)
  if (value === true) return '是'
  if (value === false) return '否'
  return String(value)
}

const ATTACHMENT_ACCEPT = '.pdf,.xls,.xlsx,.doc,.docx,.ppt,.pptx,.png,.jpg,.jpeg,.gif,.zip,.csv,.txt'

/** 浏览器可直接内联预览的附件扩展名（新标签页打开）；PDF 走当前页弹窗预览，docx/xlsx 走弹窗渲染，其余类型点击仍走下载 */
const PREVIEWABLE_ATTACHMENT_EXTS = new Set(['png', 'jpg', 'jpeg', 'gif', 'txt', 'csv'])

function attachmentIcon(name: string) {
  const ext = name.split('.').pop()?.toLowerCase() || ''
  if (ext === 'pdf') return FileText
  if (['xls', 'xlsx', 'csv'].includes(ext)) return FileSpreadsheet
  if (['png', 'jpg', 'jpeg', 'gif'].includes(ext)) return ImageIcon
  return File
}

function fileSizeText(size?: number) {
  if (!size || size <= 0) return ''
  if (size >= 1024 * 1024) return `${(size / 1024 / 1024).toFixed(1)} MB`
  return `${Math.max(1, Math.round(size / 1024))} KB`
}

/** 合约附件角色徽标（spec 019）：未盖章（销售传）/ 盖章（助理用印后传） */
const CONTRACT_ROLE_BADGES: Record<string, { label: string; className: string }> = {
  contract: { label: '未盖章合约', className: 'bg-sky-100 text-sky-800' },
  contract_signed: { label: '盖章合约', className: 'bg-emerald-100 text-emerald-800' },
}

/** MR 附件列表（文件名+图标展示）；PDF 当前页弹窗预览，Word/Excel 弹窗预览，图片/文本新标签页预览，其余类型点击下载。singleColumn 用于签核侧窄卡片：单列排列且文件名换行完整显示。 */
function MrAttachments({
  files,
  editable,
  busy,
  singleColumn = false,
  uploadLabel = '上传附件',
  onUpload,
  onDelete,
  onOpen,
}: {
  files: QuotationFile[]
  editable: boolean
  busy: boolean
  singleColumn?: boolean
  uploadLabel?: string
  onUpload: (fileList: FileList | null) => void
  onDelete: (file: QuotationFile) => void
  onOpen: (file: QuotationFile) => void
}) {
  const inputRef = useRef<HTMLInputElement | null>(null)
  return (
    <div className="space-y-3">
      {files.length ? (
        <ul className={singleColumn ? 'grid gap-2' : 'grid gap-2 sm:grid-cols-2'}>
          {files.map((file) => {
            const Icon = attachmentIcon(file.name)
            return (
              <li key={file.id} className="flex items-center gap-2 rounded-md border bg-background px-3 py-2">
                <button type="button" className="flex min-w-0 flex-1 items-center gap-2 text-left" onClick={() => onOpen(file)} title="点击预览或下载">
                  <Icon className="size-4 shrink-0 text-muted-foreground" />
                  <span className={`min-w-0 flex-1 text-sm hover:underline ${singleColumn ? 'break-all leading-snug' : 'truncate'}`} title={file.name}>{file.name}</span>
                  {file.quoteRole && CONTRACT_ROLE_BADGES[file.quoteRole] ? (
                    <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium ${CONTRACT_ROLE_BADGES[file.quoteRole].className}`}>{CONTRACT_ROLE_BADGES[file.quoteRole].label}</span>
                  ) : null}
                  {fileSizeText(file.size) ? <span className="shrink-0 text-xs text-muted-foreground">{fileSizeText(file.size)}</span> : null}
                </button>
                {editable ? (
                  <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-destructive hover:text-destructive" aria-label={`删除附件 ${file.name}`} onClick={() => onDelete(file)}><X className="size-4" /></Button>
                ) : null}
              </li>
            )
          })}
        </ul>
      ) : (
        <div className="text-sm text-muted-foreground">暂无附件{editable ? '，可点击下方按钮上传' : ''}</div>
      )}
      {editable ? (
        <div>
          <input ref={inputRef} type="file" multiple className="hidden" accept={ATTACHMENT_ACCEPT} onChange={(event) => { onUpload(event.target.files); event.target.value = '' }} />
          <Button type="button" variant="outline" disabled={busy} onClick={() => inputRef.current?.click()}><Upload className="mr-2 size-4" />{uploadLabel}</Button>
        </div>
      ) : null}
    </div>
  )
}

/** 认列/转拨排程的文字化展示（新版模型 + 旧版遗留格式）。 */
function scheduleEntryText(entry: ScheduleEntry | undefined, actionLabel: string, withBusinessName = false, withCategory = false) {
  if (!entry) return ''
  const categoryLabel = withCategory ? (entry.category === 'subscription' ? '订阅费用：' : entry.category === 'service' ? '服务费用：' : '') : ''
  const prefix = categoryLabel + (withBusinessName && entry.businessName ? `${entry.businessName}：` : '')
  const type = entry.type || (entry.frequency || entry.amount !== null && entry.amount !== undefined ? 'installments' : '')
  // 无有效总金额（未填或为 0）视为未填写：占位行被触碰后不应残留“一次性认列”字样
  const total = entry.totalAmount !== null && entry.totalAmount !== undefined && Number(entry.totalAmount) > 0 ? Number(entry.totalAmount) : null
  if (type === 'once') {
    return total !== null ? `${prefix}一次性${actionLabel}，总金额 ¥ ${money(total)}` : ''
  }
  if (total !== null) {
    const periods = Number(entry.periods) > 0 ? Number(entry.periods) : null
    const per = periods ? total / periods : null
    const head = entry.startMonth ? `自 ${entry.startMonth} 起` : ''
    const count = periods ? `分 ${periods} 期${actionLabel}` : `分期${actionLabel}`
    return `${prefix}${head}${count}${per !== null ? `，每期 ¥ ${money(per)}` : ''}，总金额 ¥ ${money(total)}`
  }
  // 旧版遗留：频率 + 每期金额
  const legacyAmount = entry.amount !== null && entry.amount !== undefined && Number(entry.amount) > 0 ? Number(entry.amount) : null
  if (legacyAmount === null) return ''
  const period = entry.frequency === 'quarterly' ? '每季度' : '每月'
  return [
    prefix + (entry.startMonth ? `${entry.startMonth} 起` : ''),
    `${period}${actionLabel} ¥ ${money(legacyAmount)}`,
  ].filter(Boolean).join('')
}

const QUARTER_MONTH_OPTIONS = ['03', '06', '09', '12']

function ScheduleEntriesEditor({
  entries,
  editable,
  actionLabel,
  withBusinessName = false,
  withCategory = false,
  onChange,
}: {
  entries: ScheduleEntry[]
  editable: boolean
  actionLabel: string
  withBusinessName?: boolean
  withCategory?: boolean
  onChange: (entries: ScheduleEntry[]) => void
}) {
  const currentYear = new Date().getFullYear()
  const defaultStartMonth = String(Math.ceil((new Date().getMonth() + 1) / 3) * 3).padStart(2, '0')
  const blankEntry = (): ScheduleEntry => ({ businessName: withBusinessName ? '' : null, category: withCategory ? 'service' : null, type: 'once', startMonth: `${currentYear}-${defaultStartMonth}`, periods: null, totalAmount: null })
  // 无数据时不渲染任何填写框，只保留「增加认列/转拨」按钮，点一下才新增一笔
  const update = (index: number, value: Partial<ScheduleEntry>) => onChange(entries.map((entry, entryIndex) => entryIndex === index ? { ...entry, ...value } : entry))
  const remove = (index: number) => onChange(entries.filter((_, entryIndex) => entryIndex !== index))
  const add = () => onChange([...entries, blankEntry()])

  if (!editable) {
    const texts = entries.map((entry) => scheduleEntryText(entry, actionLabel, withBusinessName, withCategory)).filter(Boolean)
    if (!texts.length) return <span className="text-sm text-muted-foreground">-</span>
    return <div className="space-y-1">{texts.map((text, index) => <p key={index} className="text-sm text-foreground">{text}</p>)}</div>
  }

  return (
    <div className="space-y-3">
      <div className="flex items-center justify-between">
        <span className="text-sm text-muted-foreground">{entries.length ? `${entries.length} 笔${actionLabel}` : ''}</span>
        <Button type="button" variant="outline" size="sm" onClick={add}><Plus className="mr-1 size-4" />增加{actionLabel}</Button>
      </div>
      {entries.map((entry, index) => {
        const type = entry.type || 'once'
        const startYear = String(entry.startMonth || '').slice(0, 4)
        const startMonth = String(entry.startMonth || '').slice(5, 7)
        // 年份选项：当年起往后 3 年（跨年分期），已有的其他年份自动并入
        const yearOptions = [...new Set([String(currentYear), String(currentYear + 1), String(currentYear + 2), startYear].filter((year) => /^\d{4}$/.test(year)))]
        const effectiveYear = /^\d{4}$/.test(startYear) ? startYear : String(currentYear)
        const periods = Number(entry.periods) > 0 ? Number(entry.periods) : null
        const total = entry.totalAmount !== null && entry.totalAmount !== undefined ? Number(entry.totalAmount) : null
        const perPeriod = periods && total !== null ? total / periods : null
        const patchEntry = (value: Partial<ScheduleEntry>) => update(index, value)
        const patchStart = (year: string, month: string) => patchEntry({ startMonth: `${year}-${month}` })
        const entryText = scheduleEntryText(entry, actionLabel, withBusinessName, withCategory)
        return (
          <div key={index} className={index > 0 ? 'border-t pt-3' : ''}>
            <div className="flex items-start gap-2">
              <div className="min-w-0 flex-1">
                <div className="grid gap-2 sm:grid-cols-2 xl:grid-cols-4">
                  <Select value={type} onValueChange={(value) => patchEntry({ type: value as ScheduleEntry['type'], ...(value === 'installments' && !entry.startMonth ? { startMonth: `${currentYear}-${defaultStartMonth}` } : {}) })}>
                    <SelectTrigger aria-label={`${actionLabel}方式`}><SelectValue /></SelectTrigger>
                    <SelectContent>
                      <SelectItem value="once">{actionLabel === '转拨' ? '单次转拨' : `一次性${actionLabel}`}</SelectItem>
                      <SelectItem value="installments">{`分期${actionLabel}`}</SelectItem>
                    </SelectContent>
                  </Select>
                  {withCategory ? (
                    <Select value={entry.category === 'subscription' ? 'subscription' : 'service'} onValueChange={(value) => patchEntry({ category: value as ScheduleEntry['category'] })}>
                      <SelectTrigger aria-label="认列费用类别"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="service">服务费用</SelectItem>
                        <SelectItem value="subscription">订阅费用</SelectItem>
                      </SelectContent>
                    </Select>
                  ) : null}
                  {withBusinessName ? (
                    <Input value={entry.businessName || ''} placeholder="转拨给（台湾业务，手动输入）" aria-label="台湾业务名称" onChange={(event) => patchEntry({ businessName: event.target.value })} />
                  ) : null}
                  {type === 'installments' ? (
                    <>
                      <Select value={effectiveYear} onValueChange={(year) => patchStart(year, QUARTER_MONTH_OPTIONS.includes(startMonth) ? startMonth : defaultStartMonth)}>
                        <SelectTrigger aria-label="开始年份"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {yearOptions.map((year) => <SelectItem key={year} value={year}>{year} 年</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Select value={QUARTER_MONTH_OPTIONS.includes(startMonth) ? startMonth : defaultStartMonth} onValueChange={(month) => patchStart(effectiveYear, month)}>
                        <SelectTrigger aria-label="开始月份"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {QUARTER_MONTH_OPTIONS.map((month) => <SelectItem key={month} value={month}>{Number(month)} 月</SelectItem>)}
                        </SelectContent>
                      </Select>
                      <Input type="number" min={1} step={1} value={entry.periods ?? ''} placeholder="期数（如 4 期）" aria-label={`${actionLabel}期数`} onChange={(event) => patchEntry({ periods: event.target.value === '' ? null : Number(event.target.value) })} />
                    </>
                  ) : null}
                  <Input type="number" min={0} step="0.01" value={entry.totalAmount ?? ''} placeholder={`${actionLabel}总金额`} aria-label={`${actionLabel}总金额`} onChange={(event) => patchEntry({ totalAmount: event.target.value === '' ? null : Number(event.target.value) })} />
                </div>
                {type === 'installments' && perPeriod !== null ? <p className="mt-1 text-xs text-muted-foreground">每期 ¥ {money(perPeriod)}（总金额 ¥ {money(total)} ÷ {periods} 期）</p> : null}
                {entryText ? <p className="mt-1 rounded-md bg-muted/50 px-2 py-1.5 text-xs text-foreground">{entryText}</p> : null}
              </div>
              {entries.length >= 1 ? (
                <Button type="button" variant="ghost" size="icon" className="size-7 shrink-0 text-muted-foreground hover:text-destructive" title="删除此笔" onClick={() => remove(index)}><Trash2 className="size-4" /></Button>
              ) : null}
            </div>
          </div>
        )
      })}
    </div>
  )
}

// 包住快照带出的字段控件：紫色高亮渐隐 + 右上角「自动」徽标（hover 显示来源）
// 必须定义在模块顶层：若在 MrFormPage 内部定义，每次 render 都会生成新组件类型，
// React 会卸载重挂内部输入框，导致每输入/删除一个字符就丢失焦点
function AutoFill({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <span className={`relative block ${active ? 'mr-autofill-flash rounded-md' : ''}`}>
      {children}
      {active ? (
        <span
          className="absolute -top-2 right-1 z-10 rounded bg-[#6d5bd0] px-1.5 text-[10px] font-bold leading-4 text-white shadow-sm"
          title="来自你上次为该客户填写的信息，修改后提交将更新记忆"
        >
          自动
        </span>
      ) : null}
    </span>
  )
}

export function MrFormPage() {
  const { id } = useParams()
  const navigate = useNavigate()
  const { user, hasPermission } = useAuth()
  const { lang } = useLanguage()
  // 当前界面语言（简/繁）影响客户首字母索引分组；用 ref 供主加载闭包读取，避免 lang 变化触发整单重载丢失未保存内容
  const langRef = useRef(lang)
  useEffect(() => { langRef.current = lang }, [lang])
  const [form, setForm] = useState<MrOrder | null>(null)
  const [constants, setConstants] = useState<MrConstants | null>(null)
  const [customers, setCustomers] = useState<CustomerOption[]>([])
  const [vendors, setVendors] = useState<VendorOption[]>([])
  const [salespeople, setSalespeople] = useState<UserOption[]>([])
  const [contacts, setContacts] = useState<CustomerOption['contacts']>([])
  const [salesPrefs, setSalesPrefs] = useState<SalesPreferences>({ customers: [], vendors: [] })
  // 本次选客户由快照带出的字段 key 列表：用于「自动」徽标 + 紫色高亮，提示哪些是系统按记忆填的
  const [autoFilled, setAutoFilled] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [reminding, setReminding] = useState(false)
  const [lastRemindedAt, setLastRemindedAt] = useState<string | null>(null)
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState('')
  const [errors, setErrors] = useState<ValidationError[]>([])
  const [importOpen, setImportOpen] = useState(false)
  // 报价识别引擎：v1=当前版；v2=实验引擎（全格式 AI 优先，spec 009），由「新版识别（实验）」按钮进入
  const [importEngine, setImportEngine] = useState<'v1' | 'v2'>('v1')
/** Office 附件在线预览：blob 为 null 表示正在加载 */
const [officePreview, setOfficePreview] = useState<{ file: QuotationFile; blob: Blob | null } | null>(null)
/** PDF 附件弹窗预览：data 为 null 表示正在加载 */
const [pdfPreview, setPdfPreview] = useState<{ file: QuotationFile; data: Uint8Array | null } | null>(null)
  const [importAnimationKey, setImportAnimationKey] = useState(0)
  const [decision, setDecision] = useState<Decision>(null)
  const [reason, setReason] = useState('')
  const [rejectTarget, setRejectTarget] = useState<'sales' | 'assistant'>('sales')
  const [renameConfirm, setRenameConfirm] = useState<{ inputName: string; candidates: CustomerRenameCandidate[] } | null>(null)
  const [renameTargetId, setRenameTargetId] = useState<number | null>(null)
  const [editing, setEditing] = useState(false)
  const [reassignOpen, setReassignOpen] = useState(false)
  const [reassignSalesId, setReassignSalesId] = useState('')
  const [activeSection, setActiveSection] = useState(WORKBENCH_SECTIONS[0].id)
  const [flashSection, setFlashSection] = useState('')
  const [focusItemIndex, setFocusItemIndex] = useState<number | null>(null)
  // spec 019：助理步合约回填卡片的合同编号输入（与表单编辑隔离，保存即提交后端）
  const [contractNoInput, setContractNoInput] = useState('')
  const loadSequence = useRef(0)
  const customerLoadSequence = useRef(0)
  const ignoreNextPop = useRef(false)
  const errorListRef = useRef<HTMLDivElement | null>(null)

  const calculated = useMemo(() => form ? calculateForm(form) : null, [form])
  // 客户档案联系人 + 该客户快照里独有的联系人（上次提交填的、未进档案）：合并后删掉快照带出的人仍可在下拉再选
  const linkedContacts = (() => {
    const base = (contacts || []).filter((contact) => form?.customerId && String(contact.customerId) === String(form.customerId))
    const pref = (salesPrefs.customers || []).find((p) => String(p.customerId) === String(form?.customerId))
    const snap = (pref?.snapshot || {}) as Record<string, unknown>
    const seen = new Set(base.map((c) => normalizeLookup(c.name)))
    const extra: NonNullable<CustomerOption['contacts']> = []
    const snapRoles = [
      { name: snap.purchaser, phone: snap.purchaserTel, email: snap.purchaserMail },
      { name: snap.recipient, phone: snap.recipientTel, email: snap.recipientMail },
      { name: snap.invoiceRecipient, phone: snap.invoiceRecipientTel, email: snap.invoiceRecipientMail },
    ]
    for (const role of snapRoles) {
      const name = String(role.name || '').trim()
      const key = normalizeLookup(name)
      if (!name || seen.has(key)) continue
      seen.add(key)
      extra.push({ id: `snap-${name}`, customerId: form?.customerId ?? undefined, name, phone: String(role.phone || ''), email: String(role.email || '') })
    }
    return [...base, ...extra]
  })()
  // 客户下拉按“该销售常用客户”排前（其余保持后端默认顺序）
  // 客户名称下拉（复用工程师工单填写页组件）：常用客户置顶区 + 拼音首字母分组 + 右侧 A-Z 索引
  const [customerOptionsOpen, setCustomerOptionsOpen] = useState(false)
  // 已选客户（customerId 有值）时打开下拉显示全部便于改选；输入中（customerId 空）按文本过滤
  const customerKeyword = calculated?.customerId ? '' : (calculated?.customerName || '')
  const frequentCustomerIds = useMemo(() => new Set((salesPrefs.customers || []).map((pref) => String(pref.customerId))), [salesPrefs])
  const matchingFrequentCustomers = useMemo(() =>
    customers.filter((c) => frequentCustomerIds.has(String(c.id))).filter((c) => customerMatches(c, customerKeyword)).slice(0, 4),
    [customers, frequentCustomerIds, customerKeyword])
  const customerGroups = useMemo(() =>
    groupCustomersByInitial(
      customers.filter((c) => !frequentCustomerIds.has(String(c.id))).filter((c) => customerMatches(c, customerKeyword)).slice(0, 160),
      lang,
    ),
    [customers, frequentCustomerIds, customerKeyword, lang])
  const canEdit = Boolean(form?.permissions?.canEdit)
  const assistantReview = Boolean(canEdit && form?.status === 'in_review' && form?.currentStepKey === 'assistant')
  // spec 019：合约附件按角色分组——未盖章（contract，销售传）/ 盖章（contract_signed，助理传）/ 其它附件
  const contractFiles = useMemo(() => (calculated?.quotationFiles || []).filter((file) => file.quoteRole === 'contract'), [calculated])
  const contractSignedFiles = useMemo(() => (calculated?.quotationFiles || []).filter((file) => file.quoteRole === 'contract_signed'), [calculated])
  const genericFiles = useMemo(() => (calculated?.quotationFiles || []).filter((file) => file.quoteRole !== 'contract' && file.quoteRole !== 'contract_signed'), [calculated])
  // 新流程单（有任一合约附件）才启用助理步门禁与回填卡片；无合约附件的是功能上线前的在途单
  const contractFlowOrder = Number(calculated?.hasContract) === 1 && (contractFiles.length > 0 || contractSignedFiles.length > 0)
  const canApproveStep = Boolean(form?.permissions?.canApprove)
  const editable = Boolean(canEdit && (!assistantReview || editing))
  const documentMode = Boolean(form?.status === 'in_review' && !editing)
  // 助理步且本人可签核时，合约卡片可交互（传盖章件/填编号）；其余查看者只读
  const contractCardEditable = documentMode && calculated?.currentStepKey === 'assistant' && canApproveStep
  const approvedDocumentReady = Boolean(form?.archivedDocumentTypes?.includes('approved'))
  const voidedDocumentReady = Boolean(form?.archivedDocumentTypes?.includes('voided'))

  const load = useCallback(async () => {
    if (!id) return
    const sequence = ++loadSequence.current
    setLoading(true)
    setError('')
    try {
      // 采购等只读角色没有客户/业务名录权限，跳过引用数据加载（编辑表单才需要）
      const canLoadReferences = hasPermission('customer.view')
      const [order, optionData, references] = await Promise.all([
        getMr(id),
        getMrConstants(),
        canLoadReferences ? loadMrReferences(langRef.current) : Promise.resolve({ customers: [], salespeople: [], vendors: [], salesPreferences: { customers: [], vendors: [] } }),
      ])
      const customer = canLoadReferences && order.customerId
        ? await loadCustomer(order.customerId).catch(() => null)
        : null
      const customerContacts = customer?.contacts || []
      const defaultContact = (order.customerContactId ? customerContacts.find((item) => String(item.id) === String(order.customerContactId)) : undefined)
        || contactByName(customerContacts, order.contactName || order.purchaser || order.recipient || customer?.contactName)
        || contactByName(customerContacts, customer?.contactName)
        || customerContacts[0]
      const hydratedOrder = order.permissions?.canEdit && ['draft', 'rejected'].includes(order.status || '') && !order.customerContactId && defaultContact ? {
        ...order,
        customerContactId: defaultContact.id || null,
        contactName: defaultContact.name || order.contactName || '',
        purchaser: order.purchaser || defaultContact.name || '',
        purchaserTel: order.purchaserTel || defaultContact.phone || '',
        purchaserMail: order.purchaserMail || defaultContact.email || '',
        recipient: order.recipient || defaultContact.name || '',
        recipientTel: order.recipientTel || defaultContact.phone || '',
        recipientMail: order.recipientMail || defaultContact.email || '',
        invoiceRecipient: order.invoiceRecipient || defaultContact.name || '',
        invoiceRecipientTel: order.invoiceRecipientTel || defaultContact.phone || '',
        invoiceRecipientMail: order.invoiceRecipientMail || defaultContact.email || '',
      } : order
      if (sequence !== loadSequence.current) return
      setForm(hydratedOrder)
      setContractNoInput(hydratedOrder.contractNo || '')
      setEditing(false)
      setConstants(optionData)
      setCustomers(references.customers)
      setVendors(references.vendors)
      setSalespeople(references.salespeople)
      setSalesPrefs(references.salesPreferences || { customers: [], vendors: [] })
      setContacts(customer?.contacts || [])
      setDirty(false)
    } catch (err) {
      if (sequence === loadSequence.current) setError((err as Error).message || 'MR 申请加载失败')
    } finally {
      if (sequence === loadSequence.current) setLoading(false)
    }
  }, [id, hasPermission])

  useEffect(() => {
    void load()
    return () => { loadSequence.current += 1 }
  }, [load])

  // 界面语言（简/繁）切换时仅重拉客户/供应商等参考数据（刷新首字母索引分组），不重载单据避免丢失未保存内容
  const isFirstLangRef = useRef(true)
  useEffect(() => {
    if (isFirstLangRef.current) { isFirstLangRef.current = false; return }
    if (!hasPermission('customer.view')) return
    loadMrReferences(lang).then((references) => {
      setCustomers(references.customers)
      setVendors(references.vendors)
      setSalespeople(references.salespeople)
      setSalesPrefs(references.salesPreferences || { customers: [], vendors: [] })
    }).catch(() => {})
  }, [lang, hasPermission])

  useEffect(() => {
    if (!dirty) return
    const message = '当前 MR 申请存在未保存的修改，确定离开吗？'
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault() }
    const guard = (event: Event) => {
      if (window.confirm(message)) setDirty(false)
      else event.preventDefault()
    }
    const pop = () => {
      if (ignoreNextPop.current) { ignoreNextPop.current = false; return }
      if (window.confirm(message)) setDirty(false)
      else { ignoreNextPop.current = true; window.history.forward() }
    }
    window.addEventListener('beforeunload', warn)
    window.addEventListener('oms:before-navigate', guard)
    window.addEventListener('popstate', pop)
    return () => {
      window.removeEventListener('beforeunload', warn)
      window.removeEventListener('oms:before-navigate', guard)
      window.removeEventListener('popstate', pop)
    }
  }, [dirty])

  // Highlight the section nearest the top of the viewport.
  useEffect(() => {
    if (loading) return
    const nodes = WORKBENCH_SECTIONS
      .map(({ id: sectionId }) => document.getElementById(`mr-section-${sectionId}`))
      .filter((node): node is HTMLElement => Boolean(node))
    if (!nodes.length) return
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((entry) => entry.isIntersecting)
          .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0]
        if (visible) setActiveSection(visible.target.id.replace('mr-section-', ''))
      },
      { rootMargin: '-96px 0px -60% 0px', threshold: 0 },
    )
    for (const node of nodes) observer.observe(node)
    return () => observer.disconnect()
  }, [loading])

  useEffect(() => {
    if (!flashSection) return
    const timer = window.setTimeout(() => setFlashSection(''), 1600)
    return () => window.clearTimeout(timer)
  }, [flashSection])

  const patch = (value: Partial<MrOrder>) => {
    setForm((current) => current ? { ...current, ...value } : current)
    setDirty(true)
    setErrors([])
  }

  const changePricingMode = (nextMode: number) => {
    if (!form || !calculated) return
    const currentMode = Number(form.pricingMode || 0)
    if (currentMode === nextMode) return
    const currentItems = calculated.items || []
    const nextItems = currentMode === 2 ? currentItems.slice(0, 1) : currentItems
    const currentSalesTotal = calculated.totals?.salesExcludingTax ?? calculated.totalExcludingTax
    const warnings: string[] = []
    if ([3, 4].includes(currentMode) && ![3, 4].includes(nextMode) && currentItems.some((item) => item.unitPrice !== null && item.unitPrice !== undefined)) {
      warnings.push(`从“${PRICING_LABELS[currentMode]}”切换至系统集成模式后，各品项的未税单价将按目标计价模式重新计算。`)
    }
    const secondIsService = Boolean(currentItems[1] && `${currentItems[1].name || ''}${currentItems[1].description || ''}`.includes('服务'))
    if (nextMode === 2 && (currentItems.length > 2 || (currentItems.length === 2 && !secondIsService))) {
      warnings.push('切换至“单项系统集成”后，系统仅保留第一项作为主项，并重新生成第二项“技术服务”；其余品项将被删除。')
    }
    if (currentMode === 1 && nextMode === 3) {
      const quotedCount = currentItems.filter((item) => item.quotedUnitPrice != null).length
      warnings.push(quotedCount ? `将恢复销售报价中识别出的 ${quotedCount} 个品项原始未税单价；其余品项将保留当前分摊单价，并标记为待人工确认。` : '销售报价中未识别到逐项未税单价；系统将保留当前分摊单价，并标记为待人工确认。')
    }
    if (warnings.length && !window.confirm(`${warnings.join('\n')}\n\n确认切换计价模式吗？`)) return
    if (nextMode === 3) {
      patch({ pricingMode: 3, totalExcludingTax: currentSalesTotal, items: quotationDetailItems(nextItems) })
      return
    }
    if (nextMode === 2) {
      patch({ pricingMode: 2, totalExcludingTax: currentSalesTotal, items: singleIntegrationItems(currentItems, form.invoiceType, form.installOptions || []) })
      return
    }
    patch({ pricingMode: nextMode, totalExcludingTax: currentSalesTotal, items: nextItems })
  }

  // 签单主体切换（spec 011）：remap 承担方选项里的本公司简称；目标公司不允许当前计价模式时自动切到其首个允许模式（敦沪→开明细）
  const changeCompany = (nextValue: string) => {
    if (!form || !calculated) return
    const list = constants?.COMPANIES?.length ? constants.COMPANIES : MR_COMPANIES
    const current = mrCompanyOf(form.company, list)
    const next = mrCompanyOf(nextValue, list)
    if (current.value === next.value) return
    const remap = (values: string[]) => (values || []).map((value) => (value === current.shortLabel ? next.shortLabel : value))
    patch({ company: next.value, installOptions: remap(form.installOptions || []), maintenanceOptions: remap(form.maintenanceOptions || []) })
    if (!next.pricingModes.includes(Number(form.pricingMode))) changePricingMode(next.pricingModes[0])
  }

  const changeInvoiceType = (invoiceType: string) => {
    patch({ invoiceType, items: normalizeCostTaxRates(form?.items || [], invoiceType) })
  }

  // guard 防重复提交；Apple Pencil 点按不派发 click 的问题已由共享 Button 统一兜底（lib/pen-click.ts）
  const decisionGuardRef = useRef(false)
  const runDecision = () => {
    if (decisionGuardRef.current) return
    decisionGuardRef.current = true
    void confirmDecision().finally(() => { decisionGuardRef.current = false })
  }

  const navigateAway = (path: string) => {
    if (dirty && !window.confirm('当前 MR 申请存在未保存的修改，确定离开吗？')) return
    setDirty(false)
    navigate(path)
  }

  // 删除草稿：入口仅对后端判定 canDelete 的单据显示；成功后清 dirty 并回列表，避免被离开确认拦截
  const removeDraft = async () => {
    if (!id) return
    if (!window.confirm(`删除 ${calculated?.customerName || `草稿 #${id}`}？此操作不可恢复。`)) return
    setBusy(true)
    try {
      await deleteMr(id)
      toast.success('MR 草稿已删除')
      setDirty(false)
      navigate('/mr', { replace: true })
    } catch (err) {
      setError((err as Error).message || '删除失败')
      setBusy(false)
    }
  }

  const chooseCustomer = async (value: string) => {
    const sequence = ++customerLoadSequence.current
    const customer = customers.find((item) => String(item.id) === value)
    // 销售个人对该客户的常用快照优先；其次客户档案销售送货地址/联系人；不再 fallback 工程师维保地址（避免污染）
    const pref = (salesPrefs.customers || []).find((item) => String(item.customerId) === String(value))
    const snap = (pref?.snapshot || {}) as Record<string, unknown>
    const pickSnap = (key: string) => {
      const own = snap[key]
      return own !== undefined && own !== null && String(own).trim() !== '' ? String(own) : ''
    }
    // 单据级字段（客户 P/O、交付日期、金额等）不随快照带出
    patch({
      customerId: value,
      customerContactId: null,
      customerName: customer?.name || '',
      customerCode: customer?.code || '',
      contactName: pickSnap('contactName'),
      purchaser: pickSnap('purchaser'),
      purchaserTel: pickSnap('purchaserTel'),
      purchaserMail: pickSnap('purchaserMail'),
      recipient: pickSnap('recipient'),
      recipientTel: pickSnap('recipientTel'),
      recipientMail: pickSnap('recipientMail'),
      invoiceRecipient: pickSnap('invoiceRecipient'),
      invoiceRecipientTel: pickSnap('invoiceRecipientTel'),
      invoiceRecipientMail: pickSnap('invoiceRecipientMail'),
      paymentTerms: pickSnap('paymentTerms'),
      paymentOther: pickSnap('paymentOther'),
      invoiceProcess: pickSnap('invoiceProcess'),
      invoiceType: pickSnap('invoiceType'),
      deliveryTerms: pickSnap('deliveryTerms'),
      deliveryLocation: pickSnap('deliveryLocation') || customer?.salesDeliveryAddress || '',
    })
    setContacts([])
    // 记录本次快照实际带出的字段（用于「自动」徽标 + 高亮）；无快照则清空
    setAutoFilled(Object.keys(snap).filter((key) => pickSnap(key) !== ''))
    try {
      const detail = await loadCustomer(value)
      if (sequence !== customerLoadSequence.current) return
      const defaultContact = contactByName(detail.contacts, detail.contactName) || detail.contacts?.[0]
      setContacts(detail.contacts || [])
      if (defaultContact) {
        // 快照已带出的字段不再被档案默认联系人覆盖；快照缺失的才用档案联系人补齐
        const fill = (key: string, fallback: string) => pickSnap(key) || fallback
        patch({
          customerContactId: defaultContact.id || null,
          contactName: fill('contactName', defaultContact.name || ''),
          purchaser: fill('purchaser', defaultContact.name || ''),
          purchaserTel: fill('purchaserTel', defaultContact.phone || ''),
          purchaserMail: fill('purchaserMail', defaultContact.email || ''),
          recipient: fill('recipient', defaultContact.name || ''),
          recipientTel: fill('recipientTel', defaultContact.phone || ''),
          recipientMail: fill('recipientMail', defaultContact.email || ''),
          invoiceRecipient: fill('invoiceRecipient', defaultContact.name || ''),
          invoiceRecipientTel: fill('invoiceRecipientTel', defaultContact.phone || ''),
          invoiceRecipientMail: fill('invoiceRecipientMail', defaultContact.email || ''),
        })
      }
    } catch (err) {
      if (sequence === customerLoadSequence.current) setError((err as Error).message || '联系人加载失败')
    }
  }
  const handleCustomerInput = (value: string) => {
    const customer = customers.find((item) => normalizeLookup(item.name) === normalizeLookup(value) || normalizeLookup(item.code) === normalizeLookup(value))
    if (customer?.id) {
      void chooseCustomer(String(customer.id))
      return
    }
    customerLoadSequence.current += 1
    setAutoFilled([])
    patch({ customerId: null, customerCode: '', customerName: value, customerContactId: null, contactName: '' })
    setContacts([])
  }


  const patchContactField = (field: 'purchaser' | 'recipient' | 'invoiceRecipient', value: string) => {
    const contact = contactByName(linkedContacts, value)
    const next: Partial<MrOrder> = { [field]: value }
    if (field === 'purchaser') {
      next.purchaserTel = contact?.phone || ''
      next.purchaserMail = contact?.email || ''
    }
    if (field === 'recipient') {
      next.recipientTel = contact?.phone || ''
      next.recipientMail = contact?.email || ''
    }
    if (field === 'invoiceRecipient') {
      next.invoiceRecipientTel = contact?.phone || ''
      next.invoiceRecipientMail = contact?.email || ''
    }
    patch(next)
  }
  const patchContactPhoneField = (field: 'purchaserTel' | 'recipientTel' | 'invoiceRecipientTel', value: string) => {
    const contact = linkedContacts.find((item) => item.phone && item.phone === value)
    const next: Partial<MrOrder> = { [field]: value }
    if (contact?.name) {
      if (field === 'purchaserTel') { next.purchaser = contact.name; next.purchaserMail = contact.email || '' }
      if (field === 'recipientTel') { next.recipient = contact.name; next.recipientMail = contact.email || '' }
      if (field === 'invoiceRecipientTel') { next.invoiceRecipient = contact.name; next.invoiceRecipientMail = contact.email || '' }
    }
    patch(next)
  }
  const patchContactMailField = (field: 'purchaserMail' | 'recipientMail' | 'invoiceRecipientMail', value: string) => {
    const contact = linkedContacts.find((item) => item.email && item.email.toLowerCase() === value.trim().toLowerCase())
    const next: Partial<MrOrder> = { [field]: value }
    if (contact?.name) {
      if (field === 'purchaserMail') { next.purchaser = contact.name; next.purchaserTel = contact.phone || '' }
      if (field === 'recipientMail') { next.recipient = contact.name; next.recipientTel = contact.phone || '' }
      if (field === 'invoiceRecipientMail') { next.invoiceRecipient = contact.name; next.invoiceRecipientTel = contact.phone || '' }
    }
    patch(next)
  }


  const applyQuotationImport = async (result: QuotationImportResult, selectedMode?: number) => {
    const salesTotal = result.salesTotalExcludingTax ?? result.sources.find((source) => source.role === 'sales')?.total
    const suggested = suggestPricingMode(result)
    let importedMode = Number(selectedMode) || Number(calculated?.pricingMode) || suggested.mode
    // 签单主体计价模式白名单兜底：敦沪仅允许开明细/手动开单兜底；报价识别本身只建议 1/2/3
    const importCompany = mrCompanyOf(calculated?.company, constants?.COMPANIES?.length ? constants.COMPANIES : MR_COMPANIES)
    if (!importCompany.pricingModes.includes(importedMode)) importedMode = importCompany.pricingModes[0]
    const importedInvoiceType = calculated?.invoiceType || suggestInvoiceType(result)
    const imported = normalizeCostTaxRates(result.items, importedInvoiceType, importedMode === 4)
    const items = importedMode === 2
      ? singleIntegrationItems(imported, importedInvoiceType, calculated?.installOptions || [])
      : [3, 4].includes(importedMode) ? quotationDetailItems(imported) : imported
    const metadataCustomer = result.metadata?.customer?.trim() || ''
    const matchedCustomer = !calculated?.customerId
      ? result.metadata?.matchedCustomer || customers.find((customer) => [customer.name, customer.code].some((value) => normalizeLookup(value) === normalizeLookup(metadataCustomer)))
      : undefined
    let importedContacts = linkedContacts
    if (matchedCustomer) {
      if (matchedCustomer.contacts?.length) {
        importedContacts = matchedCustomer.contacts
      } else {
        try {
          const detail = await loadCustomer(matchedCustomer.id)
          importedContacts = detail.contacts || []
        } catch (err) {
          setError((err as Error).message || '客户联系人加载失败')
        }
      }
    }
    const nextCustomerId = calculated?.customerId || matchedCustomer?.id || null
    importedContacts = importedContacts.filter((contact) => nextCustomerId && String(contact.customerId) === String(nextCustomerId))
    if (matchedCustomer) setContacts(importedContacts)
    const importedContact = contactByName(importedContacts, result.metadata?.attn)
      || contactByName(importedContacts, matchedCustomer?.contactName)
      || importedContacts[0]
    const nextCustomerName = calculated?.customerId
      ? calculated.customerName
      : matchedCustomer?.name || metadataCustomer || calculated?.customerName || ''
    const deliveryCustomer = matchedCustomer || customers.find((customer) => String(customer.id) === String(nextCustomerId))
    const defaultDeliveryLocation = deliveryCustomer?.salesDeliveryAddress || deliveryCustomer?.mapAddress || deliveryCustomer?.address || deliveryCustomer?.mapPoiName || ''
    const selectedContact = importedContacts.find((contact) => String(contact.id) === String(calculated?.customerContactId))
    const nextContactId = selectedContact?.id || importedContact?.id || null
    const nextContactName = selectedContact
      ? calculated?.contactName
      : importedContact?.name || result.metadata?.attn || calculated?.contactName || ''
    const importedContactName = importedContact?.name || result.metadata?.attn || ''
    const importedContactPhone = importedContact?.phone || ''
    const importedContactMail = importedContact?.email || ''
    const importPatch = {
      pricingMode: importedMode,
      invoiceType: importedInvoiceType || calculated?.invoiceType || '',
      items: syncInstallOptions(items, [], calculated?.installOptions || []),
      totalExcludingTax: [3, 4].includes(importedMode) ? calculated?.totalExcludingTax : calculated?.totalExcludingTax || salesTotal || null,
      quotationFiles: result.files,
      customerId: nextCustomerId,
      customerName: nextCustomerName,
      customerPo: calculated?.customerPo || result.metadata?.customerPo || '',
      latestDeliveryDate: calculated?.latestDeliveryDate || result.metadata?.latestDeliveryDate || '',
      deliveryLocation: calculated?.deliveryLocation || result.metadata?.deliveryLocation || defaultDeliveryLocation,
      customerContactId: nextContactId,
      contactName: nextContactName,
      purchaser: calculated?.purchaser || importedContactName,
      purchaserTel: calculated?.purchaserTel || importedContactPhone,
      purchaserMail: calculated?.purchaserMail || importedContactMail,
      recipient: calculated?.recipient || importedContactName,
      recipientTel: calculated?.recipientTel || importedContactPhone,
      recipientMail: calculated?.recipientMail || importedContactMail,
      invoiceRecipient: calculated?.invoiceRecipient || importedContactName,
      invoiceRecipientTel: calculated?.invoiceRecipientTel || importedContactPhone,
      invoiceRecipientMail: calculated?.invoiceRecipientMail || importedContactMail,
      paymentTerms: calculated?.paymentTerms || paymentFromQuotation(result.metadata?.payment),
    }
    patch(importPatch)
    // 导入结果立即自动保存，避免预览/回退页面时未保存的导入内容丢失
    if (id && form) {
      try {
        const saved = await updateMr(id, calculateForm({ ...form, ...importPatch }))
        setForm(saved)
        setDirty(false)
        setImportAnimationKey((current) => current + 1)
        toast.success(`已导入 ${items.length} 个品项并自动保存，留存 ${result.sources.length} 份报价原始附件；建议计价模式为“${PRICING_LABELS[importedMode]}”${matchedCustomer ? `；已匹配客户档案：${matchedCustomer.name}` : ''}`)
      } catch {
        setImportAnimationKey((current) => current + 1)
        toast.warning(`已导入 ${items.length} 个品项，但自动保存失败；请在页面手动保存，避免预览或离开后丢失`)
      }
    } else {
      setImportAnimationKey((current) => current + 1)
      toast.success(`已导入 ${items.length} 个品项，并留存 ${result.sources.length} 份报价原始附件；原有附件均已保留。建议计价模式为“${PRICING_LABELS[importedMode]}”${matchedCustomer ? `；已匹配客户档案：${matchedCustomer.name}` : ''}`)
    }
    if (metadataCustomer && !matchedCustomer && !calculated?.customerId) toast.warning(`报价中的客户“${metadataCustomer}”未匹配到客户档案，系统已暂存客户名称；请确认或手动关联。`)
  }
  const save = async () => {
    if (!id || !calculated) return null
    setBusy(true)
    setError('')
    setErrors([])
    try {
      const saved = await updateMr(id, calculated)
      setForm(saved)
      setDirty(false)
      if (saved.status === 'in_review') setEditing(false)
      toast.success(saved.status === 'in_review' ? '修改已保存；请确认申请内容后继续签核。' : '草稿已保存')
      return saved
    } catch (err) {
      setError((err as Error).message || '保存失败')
      setErrors(validationDetails(err))
      return null
    } finally {
      setBusy(false)
    }
  }

  const submit = async (customerResolution?: CustomerResolutionPayload) => {
    if (!id || !calculated) return
    const resolution = customerResolution && typeof customerResolution === 'object' && 'action' in customerResolution
      ? customerResolution
      : undefined
    setBusy(true)
    setError('')
    setErrors([])
    try {
      if (dirty) await updateMr(id, calculated)
      const submitted = await submitMr(id, resolution ? { customerResolution: resolution } : undefined)
      setRenameConfirm(null)
      setRenameTargetId(null)
      setForm(submitted)
      setDirty(false)
      if (resolution?.action === 'rename') {
        if (hasPermission('customer.view')) {
          loadMrReferences(langRef.current).then((refs) => {
            setCustomers(refs.customers)
            setSalesPrefs(refs.salesPreferences || { customers: [], vendors: [] })
          }).catch(() => {})
        }
        toast.success(`已将老客户更名为「${submitted.customerName || calculated.customerName}」并提交签核流程`)
      } else if (resolution?.action === 'create_new') {
        if (hasPermission('customer.view')) {
          loadMrReferences(langRef.current).then((refs) => {
            setCustomers(refs.customers)
            setSalesPrefs(refs.salesPreferences || { customers: [], vendors: [] })
          }).catch(() => {})
        }
        toast.success(`已新建客户「${submitted.customerName || calculated.customerName}」并提交签核流程`)
      } else {
        toast.success('已提交签核流程')
      }
    } catch (err) {
      const apiErr = err as Error & { status?: number; details?: { code?: string; inputName?: string; candidates?: CustomerRenameCandidate[] } }
      if (apiErr.status === 409 && apiErr.details?.code === 'CUSTOMER_RENAME_CONFIRM_REQUIRED' && Array.isArray(apiErr.details.candidates) && apiErr.details.candidates.length) {
        setDirty(false)
        setRenameConfirm({
          inputName: apiErr.details.inputName || calculated.customerName || '',
          candidates: apiErr.details.candidates,
        })
        setRenameTargetId(apiErr.details.candidates[0].id)
        return
      }
      setError((err as Error).message || '提交失败')
      setErrors(validationDetails(err))
    } finally {
      setBusy(false)
    }
  }


  // 催办（spec 009）：24h 节流；按钮置灰时提示上次催办时间
  const effectiveLastRemindedAt = lastRemindedAt ?? calculated?.lastRemindedAt ?? null
  const remindThrottled = Boolean(effectiveLastRemindedAt && Date.now() - new Date(String(effectiveLastRemindedAt).replace(' ', 'T')).getTime() < 24 * 3600 * 1000)
  const remindThrottledText = effectiveLastRemindedAt ? String(effectiveLastRemindedAt).replace('T', ' ').slice(5, 16) : ''
  const remind = async () => {
    if (!id) return
    if (!window.confirm('确定催办当前签核人吗？系统会向其发送提醒邮件。')) return
    setReminding(true)
    try {
      const result = await remindMr(id)
      setLastRemindedAt(result.remindedAt || new Date().toISOString())
      toast.success('已催办，提醒邮件将发送给当前签核人')
    } catch (err) {
      toast.error((err as Error).message || '催办失败')
    } finally {
      setReminding(false)
    }
  }

  const confirmDecision = async () => {
    if (!id || !decision || (!['approve', 'voidApprove'].includes(decision) && !reason.trim())) return
    if (decision === 'approve' && user && user.hasEngineerSignature === false) {
      setError('签核前请先设置手写签名：右上角头像 → 我的设置 → 手写签名')
      setDecision(null)
      return
    }
    setBusy(true)
    try {
      const next = decision === 'approve'
        ? await approveMr(id)
        : decision === 'reject'
          ? await rejectMr(id, reason.trim(), rejectTarget)
          : decision === 'withdraw'
            ? await withdrawMr(id, reason.trim())
            : decision === 'voidApprove'
              ? await decideVoidMr(id, 'approve', reason.trim())
              : decision === 'voidReject'
                ? await decideVoidMr(id, 'reject', reason.trim())
                : await voidMr(id, reason.trim())
      setForm(next)
      setEditing(false)
      setDecision(null)
      setReason('')
      window.dispatchEvent(new CustomEvent('mr:approval-changed'))
      if (decision === 'approve' && next.autoApprovedStep) {
        toast.success(`当前签核已完成，因您同时负责下一环节，已一并完成「${next.autoApprovedStep}」签核`)
      } else {
        const messages = {
          approve: next.status === 'approved' ? 'MR 已完成全部签核' : '当前签核步骤已完成，流程已转至下一步',
          reject: '已驳回并退回修改',
          withdraw: 'MR 已撤回并恢复为草稿',
          void: next.status === 'voided' ? 'MR 已作废' : '作废申请已提交，单据已锁定并通知审批人',
          voidApprove: next.status === 'voided' ? '已同意作废，MR 已作废' : '已同意，作废申请转至下一级审批',
          voidReject: '已驳回作废申请，单据已解锁恢复',
        }
        toast.success(messages[decision])
      }
    } catch (err) {
      const details = validationDetails(err)
      setError((err as Error).message || '操作失败')
      setErrors(details)
      if (assistantReview && details.length) {
        setDecision(null)
        setEditing(true)
      }
    } finally {
      setBusy(false)
    }
  }

  const confirmReassign = async () => {
    if (!id || !reassignSalesId) return
    setBusy(true)
    try {
      const next = await reassignMrSales(id, reassignSalesId)
      setForm(next)
      setReassignOpen(false)
      toast.success('业务负责人已变更；未完成的签核流程将由新业务负责人的对应助理重新提交。')
    } catch (err) {
      setError((err as Error).message || '业务负责人变更失败')
    } finally {
      setBusy(false)
    }
  }

  /** 从已作废 MR 复制全部业务内容，生成一张新的草稿申请（Ctrl.NO 与报价附件不复制） */
  const duplicateAsNew = async () => {
    if (!form) return
    setBusy(true)
    setError('')
    try {
      const {
        id: _id, status: _status, createdAt: _createdAt, updatedAt: _updatedAt,
        submittedAt: _submittedAt, approvedAt: _approvedAt, rejectedAt: _rejectedAt, voidedAt: _voidedAt,
        voidReason: _voidReason, rejectReason: _rejectReason, withdrawReason: _withdrawReason, returnTarget: _returnTarget,
        versionNo: _versionNo, archiveStatus: _archiveStatus, archiveError: _archiveError, archivedDocumentTypes: _archivedDocumentTypes,
        autoApprovedStep: _autoApprovedStep, approvals: _approvals, approvalHistory: _approvalHistory,
        currentVersion: _currentVersion, quotationFiles: _quotationFiles, permissions: _permissions,
        fileName: _fileName, salesOwnerName: _salesOwnerName, salesOwnerRole: _salesOwnerRole,
        assistantUserId: _assistantUserId, assistantName: _assistantName,
        customerCode: _customerCode, customerAddress: _customerAddress, customerMapAddress: _customerMapAddress,
        currentStepKey: _currentStepKey, currentStepLabel: _currentStepLabel,
        currentAssigneeUserId: _currentAssigneeUserId, currentAssigneeName: _currentAssigneeName, assignmentError: _assignmentError,
        quotationFileId: _quotationFileId,
        ...payload
      } = form
      const next = await createMr({ ...payload, ctrlNo: null, quotationFileId: null })
      toast.success('已复制原单内容，生成新的草稿申请；修改后可直接提交签核')
      navigate(`/mr/${next.id}`)
    } catch (err) {
      setError((err as Error).message || '复制为新申请失败')
    } finally {
      setBusy(false)
    }
  }

  const refreshAttachments = (files: QuotationFile[]) => {
    setForm((current) => current ? { ...current, quotationFiles: files } : current)
  }

  // spec 019：助理步回填合同编号（不走全表编辑，直接保存）
  const saveContractNo = async () => {
    if (!id || !form) return
    setBusy(true)
    setError('')
    try {
      const saved = await updateMr(id, calculateForm({ ...form, contractNo: contractNoInput.trim() }))
      setForm(saved)
      setDirty(false)
      toast.success('合同编号已保存')
    } catch (err) {
      setError((err as Error).message || '合同编号保存失败')
      setErrors(validationDetails(err))
    } finally {
      setBusy(false)
    }
  }

  const uploadAttachments = async (fileList: FileList | null, role?: 'contract' | 'contract_signed') => {
    const files = fileList ? Array.from(fileList) : []
    if (!files.length || !id) return
    setBusy(true)
    setError('')
    try {
      const result = await uploadMrAttachments(id, files, role)
      refreshAttachments(result.files)
      toast.success(`已上传 ${files.length} 个附件`)
    } catch (err) {
      setError((err as Error).message || '附件上传失败')
    } finally {
      setBusy(false)
    }
  }

  /** 弹窗内删除留存报价文件后：外层同步移除该文件导入的品项（后端已联动删除，避免外层保存时把已删品项写回）。 */
  const handleLinkedItemsRemoved = (fileName: string) => {
    if (!form) return
    const items = (form.items || []).filter((item) => item.costSource !== fileName && item.salesSource !== fileName)
    const removed = (form.items || []).length - items.length
    if (removed > 0) {
      patch({ items })
      toast.success(`已同步移除「${fileName}」导入的 ${removed} 个品项，保存后生效`)
    }
  }

  const deleteAttachment = async (file: QuotationFile) => {
    if (!id) return
    if (dirty) {
      setError('有未保存的修改，请先保存后再删除附件（删除会联动移除导入品项并重新加载单据）')
      return
    }
    const linkedCount = (form?.items || []).filter((item) => item.costSource === file.name || item.salesSource === file.name).length
    const message = linkedCount > 0
      ? `确定删除附件「${file.name}」吗？将同时删除从该文件导入的 ${linkedCount} 个品项。`
      : `确定删除附件「${file.name}」吗？该文件没有关联的导入品项。`
    if (!window.confirm(message)) return
    setBusy(true)
    try {
      const result = await deleteQuotationFile(id, file.id)
      toast.success(result.removedItems ? `附件已删除，同时移除 ${result.removedItems} 个导入品项` : '附件已删除')
      await load()
    } catch (err) {
      setError((err as Error).message || '附件删除失败')
    } finally {
      setBusy(false)
    }
  }

  /** 附件点击交互：PDF 当前页弹窗预览；图片/文本/CSV 新标签页内联预览；docx/xlsx 弹窗在线预览；其余类型下载。 */
  const openAttachment = (file: QuotationFile) => {
    if (!id) return
    const ext = file.name.split('.').pop()?.toLowerCase() || ''
    if (ext === 'pdf') {
      setPdfPreview({ file, data: null })
      fetchQuotationBlob(id, file.id)
        .then(async (blob) => {
          const data = new Uint8Array(await blob.arrayBuffer())
          setPdfPreview((current) => (current?.file.id === file.id ? { file, data } : current))
        })
        .catch((err) => {
          setPdfPreview(null)
          setError((err as Error).message || '附件预览失败')
        })
      return
    }
    if (PREVIEWABLE_ATTACHMENT_EXTS.has(ext)) {
      const url = `${resolveApiBase()}/mr/${encodeURIComponent(String(id))}/quotation?fileId=${encodeURIComponent(String(file.id))}&inline=1`
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    const officeType = officePreviewType(file.name)
    if (officeType) {
      setOfficePreview({ file, blob: null })
      fetchQuotationBlob(id, file.id)
        .then((blob) => setOfficePreview((current) => (current?.file.id === file.id ? { file, blob } : current)))
        .catch((err) => {
          setOfficePreview(null)
          setError((err as Error).message || '附件加载失败')
        })
      return
    }
    if (isUnsupportedOfficeName(file.name)) toast.info('该格式暂不支持在线预览，已为你下载文件')
    downloadQuotation(id, file.id, file.name).catch((err) => setError((err as Error).message || '附件下载失败'))
  }

  /** 品项明细顶部“添加品项”：追加空行并自动聚焦进入编辑。 */
  const addItem = () => {
    if (!calculated) return
    const current = calculated.items || []
    if (current.length >= 200) return
    const next = [...current, { ...blankItem(defaultCostTaxRate(calculated.invoiceType)), installBy: (calculated.installOptions || []).filter((value) => value !== 'NO').join('、') }]
    patch({ items: next })
    setFocusItemIndex(next.length - 1)
  }

  const errorCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    for (const item of errors) {
      const section = sectionOfField(item.field)
      if (section) counts[section] = (counts[section] || 0) + 1
    }
    return counts
  }, [errors])

  const goToSection = (sectionId: string) => {
    setActiveSection(sectionId)
    scrollToSection(sectionId)
  }

  /** Jump from a validation message to the field's section, flashing the card. */
  const goToError = (item: ValidationError) => {
    const section = sectionOfField(item.field)
    if (!section) return
    const itemIndex = itemIndexOf(item.field)
    if (itemIndex !== null) setFocusItemIndex(itemIndex)
    goToSection(section)
    setFlashSection(section)
  }

  if (loading) {
    return <div className="flex min-h-[50vh] items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
  }
  if (error && (!calculated || !constants)) {
    return (
      <div className="mx-auto flex min-h-[50vh] max-w-xl flex-col items-center justify-center gap-4 px-6 text-center">
        <div className="text-sm text-destructive">{error}</div>
        <div className="flex gap-2"><Button variant="outline" onClick={() => navigateAway('/mr')}>返回 MR 列表</Button><Button onClick={() => void load()}>重试</Button></div>
      </div>
    )
  }
  if (!calculated || !constants) {
    return <div className="flex min-h-[50vh] items-center justify-center"><Loader2 className="size-6 animate-spin text-muted-foreground" /></div>
  }

  const status = calculated.status || 'draft'
// 签单主体（spec 011）：优先用后端 constants 下发的 COMPANIES，缺失时用共享常量兜底
const companies = constants.COMPANIES?.length ? constants.COMPANIES : MR_COMPANIES
const activeCompany = mrCompanyOf(calculated.company, companies)
const workOptions = mrWorkOptionsFor(calculated.company, companies)
const allowedPricingModes = constants.pricingModes.filter((mode) => activeCompany.pricingModes.includes(mode.value))
  const contactCandidates = linkedContacts.filter((item) => item.id && item.name)
  const contactChoices = Array.from(new Map([...contactCandidates.filter((item) => String(item.id) === String(calculated.customerContactId)), ...contactCandidates].map((item) => [String(item.id), item])).values())
  const selectedCustomer = customers.find((item) => String(item.id) === String(calculated.customerId))
  const deliveryLocations = [
    { value: selectedCustomer?.salesDeliveryAddress, label: '销售交付地址' },
    { value: selectedCustomer?.mapAddress, label: '工程服务地址' },
    { value: selectedCustomer?.address, label: '工程服务地址' },
    { value: selectedCustomer?.mapPoiName, label: '工程服务地点' },
  ]
    .filter((item): item is { value: string; label: string } => Boolean(item.value))
    .filter((item, index, options) => options.findIndex((option) => option.value === item.value) === index)
  const itemSetupReady = Boolean(calculated.pricingMode && calculated.invoiceType)
  const marginRate = calculated.totals?.marginRate
  const lowMargin = marginRate !== null && marginRate !== undefined && Number(marginRate) < 15
  const highValue = Number(calculated.totals?.salesExcludingTax) > 750000
  const sectionCounts = { items: calculated.items?.length || 0 }
  const summary = (layout: 'rail' | 'bar') => (
    <SummaryPanel
      order={calculated}
      errorCount={errors.length}
      busy={busy}
      layout={layout}
      animationKey={importAnimationKey}
      onApprove={() => { if (dirty) toast.error('请先保存修改，再进行签核'); else { setDecision('approve'); setReason('') } }}
      onReject={() => { setDecision('reject'); setReason('') }}
      onShowErrors={() => errorListRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })}
    />
  )

  const approvalDocumentToolbar = (
    <div className="mr-print-toolbar">
      <div><strong className="block text-sm text-foreground">签核文件预览</strong><span>未填写的选填字段会标记为“未填写”；助理复核通过后及正式归档文件将隐藏空白字段。</span></div>
      <Button onClick={() => navigate(`/mr/${id}/print`, { state: { previewOrder: form || calculated } })}>
        <Eye className="mr-2 size-4" />全屏预览
      </Button>
    </div>
  )

  return (
    <div className="min-h-full bg-muted/30">
      {/* 快照带出字段的紫色高亮渐隐动画（播一次后渐隐，「自动」徽标常驻） */}
      <style>{`@keyframes mr-autofill-flash{0%{box-shadow:0 0 0 3px rgba(109,91,208,.30);background-color:rgba(109,91,208,.07)}100%{box-shadow:0 0 0 0 rgba(109,91,208,0);background-color:transparent}}.mr-autofill-flash{animation:mr-autofill-flash 2.4s ease-out}`}</style>
      <ErrorToast message={error} />
      <datalist id="mr-contact-phone-options">{contactChoices.filter((contact) => contact.phone).map((contact) => <option key={`phone-${contact.id || contact.phone}`} value={contact.phone || ''}>{contact.name || ''}</option>)}</datalist>
      <datalist id="mr-contact-mail-options">{contactChoices.filter((contact) => contact.email).map((contact) => <option key={`mail-${contact.id || contact.email}`} value={contact.email || ''}>{contact.name || ''}</option>)}</datalist>
      <datalist id="mr-delivery-location-options">{deliveryLocations.map((location) => <option key={location.value} value={location.value}>{location.label}</option>)}</datalist>

      <div data-mr-sticky-header className="sticky top-0 z-30 border-b bg-background/95 backdrop-blur">
        <div className="mx-auto flex max-w-[1700px] flex-wrap items-center justify-between gap-2 px-3 py-2.5 sm:gap-3 sm:px-6 sm:py-3">
          <div className="flex min-w-0 flex-1 items-center gap-2 sm:flex-initial sm:gap-3">
            <Button variant="ghost" size="icon" className="size-8 shrink-0 sm:size-9" title="返回列表" onClick={() => navigateAway('/mr')}><ArrowLeft className="size-4" /></Button>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-base font-semibold sm:text-lg">MR 申请工作台</span>
                <StatusBadge status={status} />
              </div>
              <div className="truncate text-xs text-muted-foreground">
                {calculated.customerName || `草稿 #${calculated.id}`} · {calculated.ctrlNo || 'Ctrl.NO 未填写'}
                {dirty ? ' · 未保存' : ''}
              </div>
            </div>
          </div>

          {/* 移动端精简操作栏：高频主操作常驻，低频操作收纳进「更多」 */}
          <div className="flex shrink-0 items-center gap-1.5 sm:hidden">
            {assistantReview && !editing ? <Button size="sm" className="h-8 px-2.5" onClick={() => setEditing(true)}><Pencil className="mr-1 size-3.5" />编辑</Button> : null}
            {assistantReview && editing ? <Button size="sm" variant="outline" className="h-8 px-2.5" onClick={() => { if (!dirty || window.confirm('确认放弃未保存的修改吗？')) { setDirty(false); setEditing(false); void load() } }}><Undo2 className="mr-1 size-3.5" />退出</Button> : null}
            {editable ? (
              <Button size="sm" variant="outline" className="h-8 px-2.5" disabled={busy || !dirty} onClick={() => void save()}>
                {busy ? <Loader2 className="mr-1 size-3.5 animate-spin" /> : <Save className="mr-1 size-3.5" />}{status === 'in_review' ? '保存' : '存草稿'}
              </Button>
            ) : null}
            {editable && ['draft', 'rejected'].includes(status) ? (
              <Button size="sm" className="h-8 px-2.5" disabled={busy} onClick={() => void submit()}>
                <Send className="mr-1 size-3.5" />提交
              </Button>
            ) : null}
            {(status !== 'in_review'
              || calculated.permissions?.canWithdraw
              || calculated.permissions?.canRemind
              || (user?.role === 'admin' && !['approved', 'voided'].includes(status))
              || calculated.permissions?.canVoid
              || calculated.permissions?.canVoidApprove
              || calculated.permissions?.canDelete) ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="outline" size="icon" className="size-8" aria-label="更多操作">
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {status !== 'in_review' ? (
                    <DropdownMenuItem onSelect={() => navigate(`/mr/${id}/print`, { state: { previewOrder: calculated } })}>
                      <Eye className="mr-2 size-4" />预览签核单
                    </DropdownMenuItem>
                  ) : null}
                  {status === 'approved' ? (
                    <DropdownMenuItem disabled={!approvedDocumentReady} onSelect={() => { if (id) void downloadMrDocument(id, 'approved').catch((err) => setError((err as Error).message || 'PDF 下载失败')) }}>
                      <FileDown className="mr-2 size-4" />{approvedDocumentReady ? '下载正式 PDF' : calculated.archiveStatus === 'failed' ? '归档重试中' : '归档处理中'}
                    </DropdownMenuItem>
                  ) : null}
                  {status === 'voided' ? (
                    <DropdownMenuItem disabled={busy} onSelect={() => void duplicateAsNew()}>
                      <CopyPlus className="mr-2 size-4" />复制为新申请
                    </DropdownMenuItem>
                  ) : null}
                  {status === 'voided' ? (
                    <DropdownMenuItem disabled={!voidedDocumentReady} onSelect={() => { if (id) void downloadMrDocument(id, 'voided').catch((err) => setError((err as Error).message || 'PDF 下载失败')) }}>
                      <FileDown className="mr-2 size-4" />{voidedDocumentReady ? '作废归档 PDF' : calculated.archiveStatus === 'failed' ? '作废归档重试中' : '作废归档处理中'}
                    </DropdownMenuItem>
                  ) : null}
                  {calculated.permissions?.canWithdraw ? (
                    <DropdownMenuItem onSelect={() => { setDecision('withdraw'); setReason('') }}>
                      <Undo2 className="mr-2 size-4" />撤回
                    </DropdownMenuItem>
                  ) : null}
                  {calculated.permissions?.canRemind ? (
                    <DropdownMenuItem disabled={busy || reminding || remindThrottled} onSelect={() => void remind()}>
                      <BellRing className="mr-2 size-4" />{remindThrottled ? '24h 内已催办' : '催办'}
                    </DropdownMenuItem>
                  ) : null}
                  {user?.role === 'admin' && !['approved', 'voided'].includes(status) ? (
                    <DropdownMenuItem onSelect={() => { setReassignSalesId(String(calculated.salesOwnerId || salespeople[0]?.id || '')); setReassignOpen(true) }}>
                      变更业务负责人
                    </DropdownMenuItem>
                  ) : null}
                  {calculated.permissions?.canVoid ? (
                    <DropdownMenuItem onSelect={() => { setDecision('void'); setReason('') }}>
                      申请作废
                    </DropdownMenuItem>
                  ) : null}
                  {calculated.permissions?.canVoidApprove ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => { setDecision('voidApprove'); setReason('') }}>同意作废</DropdownMenuItem>
                      <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={() => { setDecision('voidReject'); setReason('') }}>驳回作废申请</DropdownMenuItem>
                    </>
                  ) : null}
                  {calculated.permissions?.canDelete ? (
                    <>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem disabled={busy} className="text-destructive focus:text-destructive" onSelect={() => void removeDraft()}>
                        <Trash2 className="mr-2 size-4" />删除草稿
                      </DropdownMenuItem>
                    </>
                  ) : null}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}
          </div>

          {/* 平板/桌面完整操作栏 */}
          <div className="hidden flex-wrap items-center justify-end gap-2 sm:flex">
            {status !== 'in_review' ? (
              <Button variant="outline" onClick={() => navigate(`/mr/${id}/print`, { state: { previewOrder: calculated } })}>
                <Eye className="mr-2 size-4" />预览
              </Button>
            ) : null}
            {status === 'approved' ? (
              <Button variant="outline" disabled={!approvedDocumentReady} title={calculated.archiveError || undefined} onClick={() => { if (id) void downloadMrDocument(id, 'approved').catch((err) => setError((err as Error).message || 'PDF 下载失败')) }}>
                <FileDown className="mr-2 size-4" />{approvedDocumentReady ? '下载正式 PDF' : calculated.archiveStatus === 'failed' ? '归档重试中' : '归档处理中'}
              </Button>
            ) : null}
            {status === 'voided' ? (
              <Button variant="outline" disabled={busy} onClick={() => void duplicateAsNew()} title="复制本单全部业务内容，生成新的草稿申请；Ctrl.NO 与报价附件需重新填写">
                <CopyPlus className="mr-2 size-4" />复制为新申请
              </Button>
            ) : null}
            {status === 'voided' ? (
              <Button variant="outline" disabled={!voidedDocumentReady} title={calculated.archiveError || undefined} onClick={() => { if (id) void downloadMrDocument(id, 'voided').catch((err) => setError((err as Error).message || 'PDF 下载失败')) }}>
                <FileDown className="mr-2 size-4" />{voidedDocumentReady ? '作废归档 PDF' : calculated.archiveStatus === 'failed' ? '作废归档重试中' : '作废归档处理中'}
              </Button>
            ) : null}
            {assistantReview && !editing ? <Button onClick={() => setEditing(true)}><Pencil className="mr-2 size-4" />编辑申请单</Button> : null}
            {assistantReview && editing ? <Button variant="outline" onClick={() => { if (!dirty || window.confirm('确认放弃未保存的修改吗？')) { setDirty(false); setEditing(false); void load() } }}><Undo2 className="mr-2 size-4" />退出编辑</Button> : null}
            {calculated.permissions?.canWithdraw ? <Button variant="outline" onClick={() => { setDecision('withdraw'); setReason('') }}><Undo2 className="mr-2 size-4" />撤回</Button> : null}
            {calculated.permissions?.canRemind ? (
              <Button variant="outline" disabled={busy || reminding || remindThrottled} title={remindThrottled ? `已于 ${remindThrottledText} 催过，24 小时内只能催办一次` : '提醒当前签核人尽快处理'}
                onClick={() => void remind()}>
                {reminding ? <Loader2 className="mr-2 size-4 animate-spin" /> : <BellRing className="mr-2 size-4" />}催办
              </Button>
            ) : null}
            {user?.role === 'admin' && !['approved', 'voided'].includes(status) ? <Button variant="outline" onClick={() => { setReassignSalesId(String(calculated.salesOwnerId || salespeople[0]?.id || '')); setReassignOpen(true) }}>变更业务负责人</Button> : null}
            {calculated.permissions?.canVoid ? <Button variant="outline" onClick={() => { setDecision('void'); setReason('') }}>申请作废</Button> : null}
            {calculated.permissions?.canVoidApprove ? (
              <>
                <Button variant="outline" onClick={() => { setDecision('voidApprove'); setReason('') }}>同意作废</Button>
                <Button variant="outline" className="text-destructive hover:text-destructive" onClick={() => { setDecision('voidReject'); setReason('') }}>驳回作废申请</Button>
              </>
            ) : null}
            {calculated.permissions?.canDelete ? (
              <Button variant="outline" disabled={busy} className="text-destructive hover:text-destructive" onClick={() => void removeDraft()}>
                <Trash2 className="mr-2 size-4" />删除草稿
              </Button>
            ) : null}
            {editable ? (
              <Button variant="outline" disabled={busy || !dirty} onClick={() => void save()}>
                {busy ? <Loader2 className="mr-2 size-4 animate-spin" /> : <Save className="mr-2 size-4" />}{status === 'in_review' ? '保存修改' : '保存草稿'}
              </Button>
            ) : null}
            {editable && ['draft', 'rejected'].includes(status) ? <Button disabled={busy} onClick={() => void submit()}><Send className="mr-2 size-4" />提交签核</Button> : null}
          </div>
        </div>
        {!documentMode ? (
          <div className="border-t lg:hidden">
          <SectionNav
            sections={WORKBENCH_SECTIONS}
            activeId={activeSection}
            errorCounts={errorCounts}
            counts={sectionCounts}
            orientation="horizontal"
            onNavigate={goToSection}
          />
          </div>
        ) : null}
        {!documentMode ? <div className="hidden border-t xl:block"><WorkbenchMetrics order={calculated} animationKey={importAnimationKey} /></div> : null}
      </div>

      {!documentMode ? <div className="border-b bg-card xl:hidden"><WorkbenchMetrics order={calculated} animationKey={importAnimationKey} /></div> : null}

      {documentMode ? (
        <>
        <div className="mx-auto grid max-w-[1700px] gap-5 px-3 py-4 pb-20 sm:px-6 min-[1600px]:grid-cols-[minmax(0,1fr)_340px] min-[1600px]:pb-4">
          <div className="min-w-0 overflow-x-auto overscroll-x-contain rounded-xl border bg-white shadow-sm"><MrDocumentView order={form || calculated} toolbar={approvalDocumentToolbar} embedded /></div>
          <aside className="min-w-0 space-y-4">
            <div className="rounded-xl border bg-card p-4 shadow-sm">
              <div className="flex items-center justify-between gap-2"><h2 className="font-semibold">当前签核信息</h2><StatusBadge status={status} /></div>
              <div className="mt-3 text-sm"><span className="text-muted-foreground">签核步骤：</span>{calculated.currentStepKey === 'sales' ? '业务负责人' : calculated.currentStepKey === 'engineering' ? '工程会签' : calculated.currentStepLabel || '-'}</div>
              <div className="mt-1 text-sm"><span className="text-muted-foreground">当前签核人：</span>{calculated.currentAssigneeName || '待配置签核人'}</div>
              {calculated.assignmentError ? <div className="mt-3 rounded-md border border-red-200 bg-red-50 p-2 text-sm text-red-700">{calculated.assignmentError}</div> : null}
              {assistantReview ? <p className="mt-3 text-xs text-muted-foreground">如需补充字段，请选择顶部“编辑申请单”；保存后将返回本页，再继续签核。</p> : null}
            </div>
            {documentMode && contractFlowOrder ? (
              <div className="rounded-xl border bg-card p-4 shadow-sm">
                <h2 className="font-semibold">{contractCardEditable ? '合约用印回填' : '合约'}</h2>
                {contractCardEditable ? <p className="mt-1 text-xs text-muted-foreground">销售已提交未盖章合约；请走合约用印流程，完成后在此上传盖章合约（未盖章件将自动删除）并填写合同编号，再点「同意」。</p> : null}
                {contractFiles.length > 0 ? (
                  <div className="mt-3 text-sm">
                    <div className="mb-1 text-muted-foreground">未盖章合约（销售上传）：</div>
                    <MrAttachments files={contractFiles} editable={false} singleColumn busy={busy} onUpload={() => {}} onDelete={() => {}} onOpen={(file) => void openAttachment(file)} />
                  </div>
                ) : null}
                <div className="mt-3 text-sm">
                  <div className="mb-1 text-muted-foreground">盖章合约（用印后上传）：</div>
                  <MrAttachments files={contractSignedFiles} editable={contractCardEditable} singleColumn busy={busy} uploadLabel="上传盖章合约" onUpload={(list) => void uploadAttachments(list, 'contract_signed')} onDelete={(file) => void deleteAttachment(file)} onOpen={(file) => void openAttachment(file)} />
                </div>
                <div className="mt-3">
                  <div className="mb-1 text-sm text-muted-foreground">合同编号：</div>
                  {contractCardEditable ? (
                    <div className="flex items-center gap-2">
                      <Input value={contractNoInput} placeholder="用印完成后填写合同编号" onChange={(event) => setContractNoInput(event.target.value)} />
                      <Button type="button" variant="outline" disabled={busy || contractNoInput.trim() === (calculated.contractNo || '')} onClick={() => void saveContractNo()}>保存</Button>
                    </div>
                  ) : (
                    <div className="text-sm">{calculated.contractNo || <span className="text-muted-foreground">待助理回填</span>}</div>
                  )}
                </div>
                {contractCardEditable && (contractSignedFiles.length === 0 || !calculated.contractNo) ? (
                  <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 p-2 text-xs text-amber-800">
                    签核通过前需完成：{[!calculated.contractNo ? '填写合同编号' : '', contractSignedFiles.length === 0 ? '上传盖章合约' : ''].filter(Boolean).join('、')}（缺项时系统将拒绝通过）
                  </div>
                ) : null}
              </div>
            ) : null}
            <div className="rounded-xl border bg-card p-4 shadow-sm">
              <h2 className="font-semibold">附件（{genericFiles.length}）</h2>
              <div className="mt-3"><MrAttachments files={genericFiles} editable={false} singleColumn busy={busy} onUpload={() => {}} onDelete={() => {}} onOpen={(file) => void openAttachment(file)} /></div>
            </div>
            <div className="overflow-hidden rounded-xl border bg-card shadow-sm">{summary('rail')}</div>
            {calculated.currentVersion && calculated.currentStepKey !== 'assistant' ? (
              <details className="rounded-xl border bg-card p-4 shadow-sm" open>
                <summary className="cursor-pointer font-semibold">助理修改摘要 · V{calculated.currentVersion.versionNo}（{calculated.currentVersion.changes.length} 项变更）</summary>
                <div className="mt-3 max-h-64 space-y-2 overflow-auto">
                  {calculated.currentVersion.changes.length ? calculated.currentVersion.changes.map((change, index) => (
                    <div key={`${change.field}-${index}`} className="rounded-md bg-muted/40 p-2 text-xs">
                      <div className="font-medium">{changeLabel(change.field)}</div>
                      <div className="mt-1 grid gap-1 text-muted-foreground"><span>变更前：{changeValue(change.before)}</span><span>变更后：{changeValue(change.after)}</span></div>
                    </div>
                  )) : <div className="text-sm text-muted-foreground">助理未修改提交内容。</div>}
                </div>
              </details>
            ) : null}
            <div className="rounded-xl border bg-card p-4 shadow-sm"><ApprovalPanel order={calculated} /></div>
          </aside>
        </div>
        <div className="sticky bottom-0 z-20 border-t bg-background/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur min-[1600px]:hidden">
          {summary('bar')}
        </div>
        </>
      ) : (
        <>
      <div className="mx-auto max-w-[1700px] space-y-6 px-4 py-5 sm:px-6">
        {highValue || lowMargin ? (
          <div className="border-l-4 border-red-500 bg-red-50 px-4 py-3 text-sm text-red-800">
            {highValue ? '未税总计超过 75 万元；' : ''}
            {lowMargin ? `整单毛利率 ${percent(marginRate)} 低于 15%；` : ''}
            签核流程将增加副总经理签核步骤。
          </div>
        ) : null}
        <div className="flex min-w-0 flex-col gap-5 pb-24 xl:pb-6">
          {status === 'rejected' ? (
            <div className="rounded-xl border-l-4 border-red-500 bg-red-50 px-4 py-3 text-sm text-red-800">
              <div className="font-medium">签核已驳回</div>
              <div className="mt-1">{calculated.rejectReason || '请修改申请内容后重新提交；签核流程将从助理步骤重新开始。'}</div>
            </div>
          ) : null}
          {status === 'voided' && calculated.voidReason ? (
            <div className="rounded-xl border-l-4 border-zinc-400 bg-zinc-100 px-4 py-3 text-sm text-zinc-700">
              <div className="font-medium">该申请单已作废</div>
              <div className="mt-1">{calculated.voidReason}</div>
            </div>
          ) : null}
          {calculated.voidRequestStatus === 'pending' ? (
            <div className="rounded-xl border-l-4 border-amber-500 bg-amber-50 px-4 py-3 text-sm text-amber-800">
              <div className="font-medium">作废审批中，单据已锁定</div>
              <div className="mt-1">作废原因：{calculated.voidReason || '-'}；审批结果出来前，编辑、采购等操作均已暂停。</div>
            </div>
          ) : null}
          {calculated.voidRequestStatus === 'rejected' && calculated.voidRejectReason ? (
            <div className="rounded-xl border-l-4 border-emerald-500 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
              <div className="font-medium">作废申请已被驳回，单据已解锁</div>
              <div className="mt-1">驳回原因：{calculated.voidRejectReason}</div>
            </div>
          ) : null}

          {errors.length ? (
            <div ref={errorListRef} className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3.5">
              <div className="flex items-center gap-2 text-sm font-medium text-amber-900">
                <AlertTriangle className="size-4" />规范检查未通过（{errors.length}）
              </div>
              <p className="mt-1 text-xs text-amber-800">点击任一条可跳到对应分区。</p>
              <ul className="mt-2.5 grid gap-1 sm:grid-cols-2">
                {errors.map((item, index) => (
                  <li key={`${item.field}-${index}`}>
                    <button
                      type="button"
                      onClick={() => goToError(item)}
                      className="w-full rounded px-1.5 py-1 text-left text-sm text-amber-900 hover:bg-amber-100 hover:underline"
                    >
                      · {item.message || '字段不完整'}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <SectionCard id="identity" title="客户与单号" icon={SECTION_ICON('identity')} flash={flashSection === 'identity'}>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <Field label="客户名称" editable={editable} readonlyText={textValue(calculated.customerName)} className="xl:col-span-2">
                <div className="relative">
                  <div className="relative">
                    <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                    <Input
                      inputMode="search"
                      className="pl-9"
                      value={calculated.customerName || ''}
                      placeholder="搜索现有客户；如无匹配，提交时将自动建立客户档案"
                      autoComplete="off"
                      onFocus={() => setCustomerOptionsOpen(true)}
                      onPointerDown={() => setCustomerOptionsOpen(true)}
                      onBlur={() => window.setTimeout(() => setCustomerOptionsOpen(false), 140)}
                      onChange={(event) => { handleCustomerInput(event.target.value); setCustomerOptionsOpen(true) }}
                    />
                  </div>
                  <CustomerIndexSuggestions
                    open={customerOptionsOpen}
                    searching={false}
                    recentCustomers={matchingFrequentCustomers}
                    groups={customerGroups}
                    selectedCustomerId={String(calculated.customerId || '')}
                    emptyText="未找到匹配客户，可按新客户继续填写"
                    onSelect={(customer) => { setCustomerOptionsOpen(false); void chooseCustomer(String(customer.id)) }}
                  />
                </div>
              </Field>
              <Field label="Ctrl.NO" editable={editable} readonlyText={textValue(calculated.ctrlNo)}>
                <Input value={calculated.ctrlNo || ''} onChange={(e) => patch({ ctrlNo: e.target.value })} />
              </Field>
              <Field label="客户 P/O" editable={editable} readonlyText={textValue(calculated.customerPo)}>
                <Input value={calculated.customerPo || ''} placeholder="客户采购订单(PO)编号，选填" onChange={(e) => patch({ customerPo: e.target.value })} />
              </Field>
            </div>
          </SectionCard>

          <SectionCard id="trade" title="交易信息" icon={SECTION_ICON('trade')} description="当前计价模式和发票类型同时适用于报价导入及手动录入。" flash={flashSection === 'trade'}>
            <div className="grid gap-4 lg:grid-cols-2">
              <SubPanel title="计价与发票">
                <Field label="签单主体" editable={editable && status === 'draft'} readonlyText={activeCompany.label} help="选择开票/签单公司。上海敦沪信息科技有限公司的单支持“开明细”和“手动开单兜底”；提交签核后不可更换（撤回回草稿后可改）。">
                  <Select value={activeCompany.value} onValueChange={changeCompany}>
                    <SelectTrigger><SelectValue placeholder="选择签单主体" /></SelectTrigger>
                    <SelectContent>{companies.map((company) => <SelectItem key={company.value} value={company.value}>{company.label}</SelectItem>)}</SelectContent>
                  </Select>
                </Field>
                <Field label="计价模式" editable={editable} readonlyText={PRICING_LABELS[Number(calculated.pricingMode)] || '-'} help="决定金额分摊方式：多项系统集成＝整单未税总计按各品项成本占比分摊；单项系统集成＝固定拆为主项 99%＋技术服务 1%；开明细与手动开单兜底＝各品项小计加总即为总计，不做整单分摊。手动开单兜底允许供应商与采购信息留空。切换模式会重算品项单价与必填规则。">
                  <div className="flex min-h-9 flex-wrap items-center gap-1 rounded-md border bg-background p-1">
                    {allowedPricingModes.map((mode) => (
                      <Button key={mode.value} type="button" size="sm" variant={Number(calculated.pricingMode) === mode.value ? 'default' : 'ghost'} onClick={() => changePricingMode(mode.value)}>
                        {mode.label}
                      </Button>
                    ))}
                  </div>
                </Field>
                <div className="grid gap-4 sm:grid-cols-3">
                  <Field label="发票类型" editable={editable} readonlyText={textValue(calculated.invoiceType)}>
                    <AutoFill active={autoFilled.includes('invoiceType')}>
                    <Select
                      value={calculated.invoiceType || ''}
                      onValueChange={changeInvoiceType}
                    >
                      <SelectTrigger><SelectValue placeholder="选择发票类型" /></SelectTrigger>
                      <SelectContent>{constants.INVOICE_TYPES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
                    </Select>
                    </AutoFill>
                  </Field>
                  <Field required={Number(calculated.pricingMode) === 1 || Number(calculated.pricingMode) === 2} label="未税总计" editable={editable} readonlyText={`¥ ${money(calculated.totalExcludingTax)}`}>
                    <Input
                      type="number"
                      min={0}
                      step="0.01"
                      value={calculated.totalExcludingTax ?? ''}
                      disabled={!calculated.pricingMode || [3, 4].includes(Number(calculated.pricingMode))}
                      placeholder="订单总金额（不含税）"
                      onChange={(e) => patch({ totalExcludingTax: asNumber(e.target.value) })}
                    />
                  </Field>
                  <Field label="项目分类" editable={editable} readonlyText={textValue(calculated.caseCategory)}>
                    <Select value={calculated.caseCategory || ''} onValueChange={(value) => patch({ caseCategory: value })}>
                      <SelectTrigger><SelectValue placeholder="选择项目分类" /></SelectTrigger>
                      <SelectContent>{constants.CASE_CATEGORIES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
                    </Select>
                  </Field>
                </div>
                {editable ? (
                  <p className="text-xs text-muted-foreground">
                    {!calculated.pricingMode
                      ? '请先选择计价模式；报价导入与手动录入均按当前模式处理。'
                      : Number(calculated.pricingMode) === 1
                        ? '请先填写未税总计，再录入各品项采购价。若销售报价未提供逐项未税单价，系统将按采购价（未税）占比分摊未税总计。'
                        : Number(calculated.pricingMode) === 2
                          ? '请先填写未税总计；系统将未税总计按主项 99%、技术服务 1% 自动分配。'
                          : Number(calculated.pricingMode) === 4
                            ? '请逐项填写未税单价；系统不分摊、不重算，供应商与采购信息可留空。组合内容请写入品名或描述。'
                            : '请逐项填写未税单价；未税总计由各品项未税小计自动汇总。'}
                  </p>
                ) : null}
              </SubPanel>

              <SubPanel title="合同与罚则">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field required label="是否有合同" editable={editable} readonlyText={choiceValue(calculated.hasContract, '有合同', '无合同')} className="sm:col-span-2">
                    <BinaryChoice value={calculated.hasContract} yes="有合同" no="无合同" onChange={(value) => {
                      // spec 019：改为「无合同」保存时会自动删除合约附件（含盖章件），先让填单人确认
                      if (Number(value) !== 1 && (contractFiles.length > 0 || contractSignedFiles.length > 0)
                        && !window.confirm('切换为「无合同」后，已上传的合约附件（含盖章件）将在保存时自动删除，确定吗？')) return
                      patch(Number(value) === 1 ? { hasContract: 1 } : { hasContract: 0, contractNo: '', penaltyContent: '' })
                    }} />
                  </Field>
                  <Field label="合同编号（有合同时选填）" editable={editable && Number(calculated.hasContract) === 1} readonlyText={calculated.contractNo ? textValue(calculated.contractNo) : (Number(calculated.hasContract) === 1 ? '合同流程中，待助理签核时补填' : '-')} className="sm:col-span-2">
                    <Input value={calculated.contractNo || ''} placeholder="合同流程未走完可暂空；助理签核时补填" onChange={(e) => patch({ contractNo: e.target.value })} />
                  </Field>
                  <Field label="罚则说明（选填）" editable={editable && Number(calculated.hasContract) === 1} readonlyText={textValue(calculated.penaltyContent)} className="sm:col-span-2">
                    <Textarea rows={2} value={calculated.penaltyContent || ''} placeholder="无罚则时可留空" onChange={(e) => patch({ penaltyContent: e.target.value })} />
                  </Field>
                  {Number(calculated.hasContract) === 1 ? (
                    <div className="sm:col-span-2">
                      <div className="mb-1.5 flex items-baseline gap-2 text-sm">
                        <span className="font-medium">合约附件</span>
                        {editable ? <span className="text-xs text-muted-foreground">提交签核前必传合约；助理用印后回填盖章件（未盖章件自动删除）；盖章件可删除后重新走用印</span> : null}
                      </div>
                      <MrAttachments files={[...contractFiles, ...contractSignedFiles]} editable={editable} busy={busy} uploadLabel="上传未盖章合约" onUpload={(list) => void uploadAttachments(list, 'contract')} onDelete={(file) => void deleteAttachment(file)} onOpen={(file) => void openAttachment(file)} />
                    </div>
                  ) : null}
                </div>
              </SubPanel>
            </div>
          </SectionCard>

          <SectionCard
            id="items"
            title="品项明细"
            icon={SECTION_ICON('items')}
            description={`共 ${calculated.items?.length || 0} 个品项`}
          actions={editable || calculated.quotationFiles?.length ? (
              <div className="flex items-center gap-2">
                {editable && itemSetupReady ? (
                  <Button variant="outline" size="sm" onClick={addItem}>
                    <Plus className="mr-2 size-4" />添加品项
                  </Button>
                ) : null}
                <Button variant="outline" size="sm" onClick={() => { setImportEngine('v1'); setImportOpen(true) }}>
                  <FileSpreadsheet className="mr-2 size-4" />报价导入
                </Button>
                {SHOW_MR_QUOTE_V2 ? (
                <Button variant="outline" size="sm" className="border-amber-300 text-amber-700 hover:bg-amber-50" title="实验引擎 v2：全格式 AI 优先识别 + 规则教练，与当前版可同文件对比" onClick={() => { setImportEngine('v2'); setImportOpen(true) }}>
                  <Zap className="mr-2 size-4" />新版识别（实验）
                </Button>
                ) : null}
              </div>
            ) : null}
          >
            {editable && !itemSetupReady ? (
              <div className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                <span>{!calculated.pricingMode ? '请先选择计价模式；报价导入与手动录入均按当前模式处理。' : '请先选择发票类型，再编辑品项。'}</span>
                <Button type="button" size="sm" variant="outline" onClick={() => goToSection('trade')}>完善交易信息</Button>
              </div>
            ) : null}
            <MrItemTable
              order={calculated}
              editable={editable && itemSetupReady}
              vendors={vendors}
              workOptions={workOptions}
              focusIndex={focusItemIndex}
              onFocusHandled={() => setFocusItemIndex(null)}
              onChange={(items: MrItem[]) => patch({ items })}
            />
            <div className="mt-5 grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 lg:grid-cols-5">
              {[
                { label: '未税总计', value: <AnimatedMoney value={calculated.totals?.salesExcludingTax} animationKey={importAnimationKey} />, warn: false },
                { label: '销售税额', value: <AnimatedMoney value={calculated.totals?.vat} animationKey={importAnimationKey} />, warn: false },
                { label: '含税总计', value: <AnimatedMoney value={calculated.totals?.salesIncludingTax} animationKey={importAnimationKey} />, warn: false },
                { label: '采购价（未税）', value: <AnimatedMoney value={calculated.totals?.costExcludingTax} animationKey={importAnimationKey} />, warn: false },
                { label: '整单毛利率', value: <AnimatedPercent value={calculated.totals?.marginRate} animationKey={importAnimationKey} />, warn: Number(calculated.totals?.marginRate) < 15 },
              ].map(({ label, value, warn }) => (
                <div key={`${label}-${importAnimationKey}`} className={`bg-card p-4 ${importAnimationKey ? 'motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1 motion-safe:duration-700' : ''}`}>
                  <div className="text-xs text-muted-foreground">{label}</div>
                  <div className={`mt-1 text-xl font-semibold tabular-nums ${warn ? 'text-red-600' : ''}`}>{value}</div>
                </div>
              ))}
            </div>
          </SectionCard>

          <SectionCard id="billing" title="开票与付款" icon={SECTION_ICON('billing')} flash={flashSection === 'billing'}>
            <div className="grid gap-4 lg:grid-cols-2">
              <SubPanel title="开票信息">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="开票方式" editable={editable} readonlyText={textValue(calculated.invoiceProcess)}>
                    <AutoFill active={autoFilled.includes('invoiceProcess')}>
                    <Select value={calculated.invoiceProcess || ''} onValueChange={(value) => patch({ invoiceProcess: value })}>
                      <SelectTrigger><SelectValue placeholder="选择开票方式" /></SelectTrigger>
                      <SelectContent>{constants.INVOICE_PROCESSES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
                    </Select>
                    </AutoFill>
                  </Field>
                  <Field label="开票/收款时间" editable={editable} readonlyText={textValue(calculated.billingTiming)}>
                    <Input value={calculated.billingTiming || ''} placeholder="如：预计1月开票、4月收款" onChange={(e) => patch({ billingTiming: e.target.value })} />
                  </Field>
                  <Field label="开票内容" editable={editable} readonlyText={textValue(calculated.billingContent)} className="sm:col-span-2">
                    <Input value={calculated.billingContent || ''} placeholder="如：系统集成服务费 / 设备销售" onChange={(e) => patch({ billingContent: e.target.value })} />
                  </Field>
                  <div className="grid gap-4 sm:grid-cols-3 sm:col-span-2 border-t pt-4">
                    <Field label="发票收件人" editable={editable} readonlyText={textValue(calculated.invoiceRecipient)}>
                      <AutoFill active={autoFilled.includes('invoiceRecipient')}><SmartCombobox
                        value={calculated.invoiceRecipient || ''}
                        readOnly={!editable}
                        placeholder="发票收件人姓名"
                        options={contactChoices.map((contact) => ({ value: String(contact.id), label: contact.name || '', hint: [contact.phone, contact.email].filter(Boolean).join(' · ') }))}
                        onChange={(value) => patchContactField('invoiceRecipient', value)}
                      /></AutoFill>
                    </Field>
                    <Field label="发票收件电话" editable={editable} readonlyText={textValue(calculated.invoiceRecipientTel)}>
                      <AutoFill active={autoFilled.includes('invoiceRecipientTel')}><Input list="mr-contact-phone-options" value={calculated.invoiceRecipientTel || ''} readOnly={!editable} placeholder="联系电话" onChange={(e) => patchContactPhoneField('invoiceRecipientTel', e.target.value)} /></AutoFill>
                    </Field>
                    <Field label="发票收件邮箱" editable={editable} readonlyText={textValue(calculated.invoiceRecipientMail)}>
                      <AutoFill active={autoFilled.includes('invoiceRecipientMail')}><Input type="email" autoComplete="email" list="mr-contact-mail-options" value={calculated.invoiceRecipientMail || ''} readOnly={!editable} placeholder="邮箱" onChange={(e) => patchContactMailField('invoiceRecipientMail', e.target.value)} /></AutoFill>
                    </Field>
                  </div>
                </div>
              </SubPanel>
              <SubPanel title="付款信息">
                <div className="grid gap-4 sm:grid-cols-2">
                  <Field label="付款条件" editable={editable} readonlyText={textValue(calculated.paymentTerms)}>
                    <AutoFill active={autoFilled.includes('paymentTerms')}>
                    <Select value={calculated.paymentTerms || ''} onValueChange={(value) => patch({ paymentTerms: value })}>
                      <SelectTrigger><SelectValue placeholder="选择付款条件" /></SelectTrigger>
                      <SelectContent>{constants.PAYMENT_TERMS.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
                    </Select>
                    </AutoFill>
                  </Field>
                  {calculated.paymentTerms === '其他' ? (
                    <Field required={calculated.paymentTerms === '其他'} label="付款条件说明" editable={editable} readonlyText={textValue(calculated.paymentOther)}>
                      <AutoFill active={autoFilled.includes('paymentOther')}>
                      <Input value={calculated.paymentOther || ''} placeholder="如：验收后 60 天" onChange={(e) => patch({ paymentOther: e.target.value })} />
                      </AutoFill>
                    </Field>
                  ) : null}
                  <div className="grid gap-4 sm:grid-cols-3 sm:col-span-2 border-t pt-4">
                    <Field required label="采购联系人" editable={editable} readonlyText={textValue(calculated.purchaser)} help="客户侧商务对接人，谈单与付款流程联系他">
                      <AutoFill active={autoFilled.includes('purchaser')}><SmartCombobox
                        value={calculated.purchaser || ''}
                        readOnly={!editable}
                        placeholder="采购联系人姓名"
                        options={contactChoices.map((contact) => ({ value: String(contact.id), label: contact.name || '', hint: [contact.phone, contact.email].filter(Boolean).join(' · ') }))}
                        onChange={(value) => patchContactField('purchaser', value)}
                      /></AutoFill>
                    </Field>
                    <Field label="采购联系电话" editable={editable} readonlyText={textValue(calculated.purchaserTel)}>
                      <AutoFill active={autoFilled.includes('purchaserTel')}><Input list="mr-contact-phone-options" value={calculated.purchaserTel || ''} readOnly={!editable} placeholder="联系电话" onChange={(e) => patchContactPhoneField('purchaserTel', e.target.value)} /></AutoFill>
                    </Field>
                    <Field label="采购联系邮箱" editable={editable} readonlyText={textValue(calculated.purchaserMail)}>
                      <AutoFill active={autoFilled.includes('purchaserMail')}><Input type="email" autoComplete="email" list="mr-contact-mail-options" value={calculated.purchaserMail || ''} readOnly={!editable} placeholder="邮箱" onChange={(e) => patchContactMailField('purchaserMail', e.target.value)} /></AutoFill>
                    </Field>
                  </div>
                </div>
              </SubPanel>
            </div>
          </SectionCard>

          <SectionCard id="delivery" title="交付、验收与服务" icon={SECTION_ICON('delivery')} flash={flashSection === 'delivery'}>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
              <div className="grid gap-4 sm:grid-cols-3 md:col-span-2 xl:col-span-4 rounded-lg border bg-muted/20 p-4">
                <Field required label="收货人" editable={editable} readonlyText={textValue(calculated.recipient)}>
                  <AutoFill active={autoFilled.includes('recipient')}><SmartCombobox
                    value={calculated.recipient || ''}
                    readOnly={!editable}
                    placeholder="收货人姓名"
                    options={contactChoices.map((contact) => ({ value: String(contact.id), label: contact.name || '', hint: [contact.phone, contact.email].filter(Boolean).join(' · ') }))}
                    onChange={(value) => patchContactField('recipient', value)}
                  /></AutoFill>
                </Field>
                <Field label="收货联系电话" editable={editable} readonlyText={textValue(calculated.recipientTel)}>
                  <AutoFill active={autoFilled.includes('recipientTel')}><Input list="mr-contact-phone-options" value={calculated.recipientTel || ''} readOnly={!editable} placeholder="联系电话" onChange={(e) => patchContactPhoneField('recipientTel', e.target.value)} /></AutoFill>
                </Field>
                <Field label="收货邮箱" editable={editable} readonlyText={textValue(calculated.recipientMail)}>
                  <AutoFill active={autoFilled.includes('recipientMail')}><Input type="email" autoComplete="email" list="mr-contact-mail-options" value={calculated.recipientMail || ''} readOnly={!editable} placeholder="邮箱" onChange={(e) => patchContactMailField('recipientMail', e.target.value)} /></AutoFill>
                </Field>
                <Field label="交付地点" editable={editable} readonlyText={textValue(calculated.deliveryLocation)} className="sm:col-span-3" help="仅填写收货地址；收货人与联系电话见上方">
                  <AutoFill active={autoFilled.includes('deliveryLocation')}>
                  <Input list="mr-delivery-location-options" value={calculated.deliveryLocation || ''} placeholder="选择销售或工程服务地址，也可直接输入" onChange={(e) => patch({ deliveryLocation: e.target.value })} />
                  </AutoFill>
                </Field>
              </div>
              <Field label="最晚交付日期" editable={editable} readonlyText={textValue(calculated.latestDeliveryDate)}>
                <DatePicker value={calculated.latestDeliveryDate || ''} onChange={(value) => patch({ latestDeliveryDate: value })} placeholder="选择最晚交付日期" ariaLabel="最晚交付日期" />
              </Field>
              <Field label="是否允许分批交付" editable={editable} readonlyText={choiceValue(calculated.splitDelivery, '允许', '不允许')}>
                <BinaryChoice value={calculated.splitDelivery} yes="允许" no="不允许" onChange={(value) => patch({ splitDelivery: value })} />
              </Field>
              <Field label="验收条件" editable={editable} readonlyText={textValue(calculated.acceptance)}>
                <Select value={calculated.acceptance || ''} onValueChange={(value) => patch({ acceptance: value })}>
                  <SelectTrigger><SelectValue placeholder="选择验收条件" /></SelectTrigger>
                  <SelectContent>{constants.ACCEPTANCE_TYPES.map((value) => <SelectItem key={value} value={value}>{value}</SelectItem>)}</SelectContent>
                </Select>
              </Field>
              {calculated.acceptance === '其他' ? (
                <Field required={calculated.acceptance === '其他'} label="验收说明" editable={editable} readonlyText={textValue(calculated.acceptanceOther)}>
                  <Input value={calculated.acceptanceOther || ''} placeholder="请说明验收方式/标准" onChange={(e) => patch({ acceptanceOther: e.target.value })} />
                </Field>
              ) : null}
              <WorkOptions
                label="装机承担方"
                value={calculated.installOptions || []}
                choices={workOptions}
                editable={editable}
                onChange={(value) => patch({ installOptions: value, items: syncInstallOptions(calculated.items || [], calculated.installOptions || [], value) })}
              />
              <WorkOptions
                label="维护承担方"
                value={calculated.maintenanceOptions || []}
                choices={workOptions}
                editable={editable}
                onChange={(value) => patch({ maintenanceOptions: value })}
              />
            </div>
            {editable && ((calculated.installOptions || []).includes(activeCompany.shortLabel) || (calculated.maintenanceOptions || []).includes(activeCompany.shortLabel)) ? (
              <p className="mt-3 text-xs text-muted-foreground">装机或维护承担方包含“{activeCompany.shortLabel}”时，签核流程将增加工程会签步骤。</p>
            ) : null}
          </SectionCard>

          <SectionCard id="remark" title="备注与其他" icon={SECTION_ICON('remark')} flash={flashSection === 'remark'}>
            <div className="grid gap-4 lg:grid-cols-2">
              <SubPanel title="毛利认列">
                {editable ? <p className="-mt-2 text-xs text-muted-foreground">按财务要求一次性或分期确认本单毛利；分期需选开始月份、填写期数与总金额。</p> : null}
                <ScheduleEntriesEditor
                  entries={calculated.grossProfitRecognitions || []}
                  editable={editable}
                  actionLabel="认列"
                  withCategory
                  onChange={(next) => patch({ grossProfitRecognitions: next })}
                />
              </SubPanel>
              <SubPanel title="台湾业务转拨">
                {editable ? <p className="-mt-2 text-xs text-muted-foreground">将部分毛利转拨给台湾业务方，需填写接收方名称与转拨金额。</p> : null}
                <ScheduleEntriesEditor
                  entries={calculated.taiwanBusinessTransfers || []}
                  editable={editable}
                  actionLabel="转拨"
                  withBusinessName
                  onChange={(next) => patch({ taiwanBusinessTransfers: next })}
                />
                {(() => {
                  const transferTotal = (calculated.taiwanBusinessTransfers || []).reduce((sum, entry) => sum + (Number(entry.totalAmount) || 0), 0)
                  const sales = calculated.totals?.salesExcludingTax
                  const cost = calculated.totals?.costExcludingTax
                  if (!sales || cost === null || cost === undefined) return null
                  // 无转拨时不展示“扣除转拨后留存毛利”，避免出现（毛利 − 转拨 ¥ 0.00）噪音
                  if (transferTotal <= 0) return null
                  const margin = sales - cost
                  const retention = margin - transferTotal
                  const rate = sales > 0 ? retention / sales * 100 : null
                  return (
                    <div className="mt-3 rounded-md border border-emerald-200 bg-emerald-50 px-3 py-2 text-sm text-emerald-800">
                      扣除转拨后留存毛利 ¥ {money(retention)}{rate !== null ? ` · 留存毛利率 ${rate.toFixed(2)}%` : ''}
                      <span className="ml-2 text-xs text-emerald-700">（毛利 ¥ {money(margin)} − 转拨 ¥ {money(transferTotal)}）</span>
                    </div>
                  )
                })()}
              </SubPanel>
            </div>
            <Field label="备注" editable={editable} readonlyText={textValue(calculated.remark)} className="mt-4">
              <Textarea rows={4} value={calculated.remark || ''} placeholder="补充说明（选填）" onChange={(e) => patch({ remark: e.target.value })} />
            </Field>
          </SectionCard>

          <SectionCard id="approval" title="电子签核流程" icon={SECTION_ICON('approval')} flash={flashSection === 'approval'}>
            <ApprovalPanel order={calculated} layout="horizontal" />
            {status === 'approved' ? (
              <div className="mt-4 flex items-center gap-2 text-sm text-emerald-700"><ShieldCheck className="size-4" />全部签核已完成，可另存为 PDF 并归档。</div>
            ) : null}
          </SectionCard>

          {status === 'approved' && id ? (
            <MrContractNoCard order={calculated} onChanged={() => void load()} />
          ) : null}

          {status === 'approved' && id ? (
            <MrPurchaseCard order={calculated} onChanged={() => void load()} onDraftSaved={() => navigate('/mr')} />
          ) : null}

          <SectionCard id="attachments" title="附件" icon={Paperclip} description="报价、合同等附件随 MR 单一并留存；签核流转时签核人可在右侧查看。PDF/Word/Excel 点击弹窗预览，图片/文本新标签页预览，其他类型点击下载。" flash={flashSection === 'attachments'}>
            <MrAttachments files={genericFiles} editable={editable} busy={busy} onUpload={(list) => void uploadAttachments(list)} onDelete={(file) => void deleteAttachment(file)} onOpen={(file) => void openAttachment(file)} />
          </SectionCard>
        </div>
      </div>

      <div className="sticky bottom-0 z-20 border-t bg-background/95 pb-[env(safe-area-inset-bottom,0px)] backdrop-blur xl:hidden">
        {summary('bar')}
      </div>
        </>
      )}

      {id ? (
        <QuotationImportDialog
          orderId={id}
          open={importOpen}
          editable={editable}
          invoiceType={calculated.invoiceType}
          pricingMode={calculated.pricingMode}
          existingFiles={genericFiles}
          vendors={vendors}
          initialItems={calculated.items || []}
          onOpenChange={setImportOpen}
          initialEngine={importEngine}
          onApply={(result, selectedMode) => void applyQuotationImport(result, selectedMode)}
          onStoredFilesChange={(files) => patch({ quotationFiles: [...files, ...contractFiles, ...contractSignedFiles] })}
          onLinkedItemsRemoved={handleLinkedItemsRemoved}
        />
      ) : null}

      <Dialog open={Boolean(pdfPreview)} onOpenChange={(open) => { if (!open) setPdfPreview(null) }}>
        <DialogContent className="flex max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0 sm:max-w-[980px]">
          <DialogHeader className="border-b px-5 pb-4 pt-5 pr-12 sm:px-6 sm:pt-6">
            <DialogTitle title={pdfPreview?.file.name || '附件预览'} className="truncate">{pdfPreview?.file.name || '附件预览'}</DialogTitle>
            <DialogDescription>
              {pdfPreview ? `PDF 在线预览 · ${fileSizeText(pdfPreview.file.size) || '大小未知'}` : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto bg-muted/20 p-4 sm:p-6">
            {pdfPreview ? (
              pdfPreview.data ? (
                <PdfPreview data={pdfPreview.data} title={pdfPreview.file.name} />
              ) : (
                <div className="flex min-h-[360px] items-center justify-center gap-2 text-sm text-muted-foreground">
                  <span className="btn-loader" aria-hidden="true" />
                  正在加载附件…
                </div>
              )
            ) : null}
          </div>
          <DialogFooter className="flex-row justify-end gap-2 border-t bg-background px-5 py-4 sm:px-6">
            <Button variant="outline" onClick={() => setPdfPreview(null)}>取消预览</Button>
            {pdfPreview && id ? (
              <Button variant="outline" onClick={() => downloadQuotation(id, pdfPreview.file.id, pdfPreview.file.name).catch((err) => setError((err as Error).message || '附件下载失败'))}>
                <Download className="mr-2 size-4" />下载文件
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(officePreview)} onOpenChange={(open) => { if (!open) setOfficePreview(null) }}>
        <DialogContent className="flex max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0 sm:max-w-[980px]">
          <DialogHeader className="border-b px-5 pb-4 pt-5 pr-12 sm:px-6 sm:pt-6">
            <DialogTitle title={officePreview?.file.name || '附件预览'} className="truncate">{officePreview?.file.name || '附件预览'}</DialogTitle>
            <DialogDescription>
              {officePreview ? `Word/Excel 在线预览 · ${fileSizeText(officePreview.file.size) || '大小未知'}` : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-auto bg-muted/20 p-4 sm:p-6">
            {officePreview ? (
              officePreview.blob && officePreviewType(officePreview.file.name) ? (
                <OfficePreviewContent
                  blob={officePreview.blob}
                  fileName={officePreview.file.name}
                  type={officePreviewType(officePreview.file.name)!}
                />
              ) : (
                <div className="flex min-h-[360px] items-center justify-center gap-2 text-sm text-muted-foreground">
                  <span className="btn-loader" aria-hidden="true" />
                  正在加载附件…
                </div>
              )
            ) : null}
          </div>
          <DialogFooter className="flex-row justify-end gap-2 border-t bg-background px-5 py-4 sm:px-6">
            <Button variant="outline" onClick={() => setOfficePreview(null)}>取消预览</Button>
            {officePreview && id ? (
              <Button variant="outline" onClick={() => downloadQuotation(id, officePreview.file.id, officePreview.file.name).catch((err) => setError((err as Error).message || '附件下载失败'))}>
                <Download className="mr-2 size-4" />下载文件
              </Button>
            ) : null}
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={reassignOpen} onOpenChange={setReassignOpen}>
        <DialogContent>
          <DialogHeader><DialogTitle>变更业务负责人</DialogTitle><DialogDescription>变更后，所有未完成的签核任务将关闭，申请单将转交新的业务负责人。新业务负责人须在“我的设置”中确认对应助理，再由助理重新核对并提交签核；历史签核记录不受影响。</DialogDescription></DialogHeader>
          <Select value={reassignSalesId} onValueChange={setReassignSalesId}>
            <SelectTrigger><SelectValue placeholder="选择新的业务负责人" /></SelectTrigger>
            <SelectContent>{salespeople.map((sales) => <SelectItem key={sales.id} value={String(sales.id)}>{sales.realName || sales.username}</SelectItem>)}</SelectContent>
          </Select>
          <DialogFooter><Button variant="outline" onClick={() => setReassignOpen(false)}>取消</Button><Button disabled={busy || !reassignSalesId || Number(reassignSalesId) === Number(calculated.salesOwnerId)} onClick={() => void confirmReassign()}>确认变更</Button></DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(renameConfirm)} onOpenChange={(open) => { if (!open && !busy) { setRenameConfirm(null); setRenameTargetId(null) } }}>
        <DialogContent className="sm:max-w-[600px]">
          <DialogHeader>
            <DialogTitle>是老客户更名，还是新客户？</DialogTitle>
            <DialogDescription>
              你填写的客户名称「<span className="font-semibold text-foreground">{renameConfirm?.inputName}</span>」与系统中已有客户高度相似。为避免误建重复档案，请确认操作方式：
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-3 py-1">
            <div className="space-y-2">
              {(renameConfirm?.candidates || []).map((candidate) => {
                const selected = renameTargetId === candidate.id
                return (
                  <button
                    key={candidate.id}
                    type="button"
                    disabled={busy}
                    onClick={() => setRenameTargetId(candidate.id)}
                    className={`w-full rounded-lg border p-3 text-left transition-colors ${
                      selected
                        ? 'border-primary bg-primary/5 ring-1 ring-primary/25'
                        : 'border-border bg-background hover:border-primary/40 hover:bg-muted/30'
                    }`}
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0">
                        <div className="font-semibold text-sm text-foreground">{candidate.name}</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {[candidate.code || `客户 #${candidate.id}`, candidate.salesperson ? `业务：${candidate.salesperson}` : '', candidate.matchReason].filter(Boolean).join(' · ')}
                        </div>
                      </div>
                      <Badge variant={selected ? 'default' : 'outline'} className="shrink-0">
                        {selected ? '已选为更名对象' : '选择'}
                      </Badge>
                    </div>
                    <div className="mt-2 flex flex-wrap gap-2 text-xs text-muted-foreground">
                      <span className="rounded bg-muted px-2 py-0.5">工单 {candidate.serviceOrderCount}</span>
                      <span className="rounded bg-muted px-2 py-0.5">MR 单 {candidate.mrOrderCount}</span>
                      <span className="rounded bg-muted px-2 py-0.5">设备 {candidate.deviceCount}</span>
                      {candidate.formerNames?.length ? (
                        <span className="rounded bg-amber-50 px-2 py-0.5 text-amber-800">曾用名：{candidate.formerNames.join('、')}</span>
                      ) : null}
                    </div>
                  </button>
                )
              })}
            </div>
            <div className="space-y-1 rounded-md border border-slate-200 bg-slate-50 px-3 py-2 text-xs leading-5 text-slate-700">
              <div><strong className="text-slate-900">选「老客户更名」（推荐）：</strong>直接把上面选中的老客户档案改名为「{renameConfirm?.inputName}」，客户 ID 与全部设备/工单/MR 归属不变，旧名自动记入曾用名；历史 MR 单与工单保留原名快照不变。</div>
              <div><strong className="text-slate-900">选「新建客户」：</strong>老客户保持不动，按「{renameConfirm?.inputName}」新建一条独立客户档案。</div>
            </div>
          </div>
          <DialogFooter className="flex-col-reverse gap-2 sm:flex-row sm:justify-between">
            <Button variant="outline" disabled={busy} onClick={() => { setRenameConfirm(null); setRenameTargetId(null) }}>
              取消
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row">
              <Button
                variant="outline"
                disabled={busy}
                onClick={() => void submit({ action: 'create_new' })}
              >
                是新客户，建档并提交
              </Button>
              <Button
                disabled={busy || !renameTargetId}
                onClick={() => { if (renameTargetId) void submit({ action: 'rename', targetCustomerId: renameTargetId }) }}
              >
                是老客户更名并提交
              </Button>
            </div>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={Boolean(decision)} onOpenChange={(open) => { if (!open) setDecision(null) }}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{decision === 'approve' ? '确认电子签核' : decision === 'reject' ? '驳回 MR 申请' : decision === 'withdraw' ? '撤回 MR 申请' : decision === 'voidApprove' ? '同意作废申请' : decision === 'voidReject' ? '驳回作废申请' : '申请作废 MR 申请'}</DialogTitle>
            <DialogDescription>
              {decision === 'approve'
                ? `本次操作将以当前登录账号完成电子签核。签核版本为 V${assistantReview ? Number(calculated.versionNo || 0) + 1 : calculated.versionNo || calculated.currentVersion?.versionNo || 1}，未税总计为 ¥ ${money(calculated.totals?.salesExcludingTax)}；签核完成后，该版本不可修改。`
                : decision === 'reject'
                  ? '请选择退回对象并填写原因；完成修改后，签核流程将从助理步骤重新开始。'
                  : decision === 'withdraw'
                    ? '撤回后，当前待办将关闭，MR 申请将恢复为草稿；重新提交时，签核流程将从助理步骤开始。'
                    : decision === 'voidApprove'
                      ? '同意后该 MR 将正式作废（或流转下一级审批），并邮件周知签核链相关人员。'
                      : decision === 'voidReject'
                        ? '驳回后单据将解锁恢复原状，驳回原因会邮件通知发起人与采购，可再次发起作废申请。'
                        : '提交后单据将锁定并进入作废审批，审批通过后生成作废归档 PDF。'}
            </DialogDescription>
          </DialogHeader>
          {decision === 'reject' ? (
            <Field label="退回对象">
              <Select value={rejectTarget} onValueChange={(value) => setRejectTarget(value as 'sales' | 'assistant')}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent><SelectItem value="sales">业务负责人</SelectItem><SelectItem value="assistant">对应助理</SelectItem></SelectContent>
              </Select>
            </Field>
          ) : null}
          {decision && decision !== 'approve' ? (
            <Field label={decision === 'reject' ? '驳回原因' : decision === 'withdraw' ? '撤回原因' : decision === 'voidApprove' ? '审批意见（选填）' : decision === 'voidReject' ? '驳回原因（必填，将通知发起人与采购）' : '作废原因'}>
              <Textarea rows={4} value={reason} onChange={(e) => setReason(e.target.value)} />
            </Field>
          ) : null}
          <DialogFooter>
            <Button variant="outline" onClick={() => setDecision(null)}>取消</Button>
            <Button variant={decision === 'void' || decision === 'voidReject' ? 'destructive' : 'default'} disabled={busy || Boolean(decision && !['approve', 'voidApprove'].includes(decision) && !reason.trim())} onClick={() => runDecision()}>
              {decision === 'approve' ? '确认签核' : decision === 'reject' ? '确认驳回' : decision === 'withdraw' ? '确认撤回' : decision === 'voidApprove' ? '确认同意' : decision === 'voidReject' ? '确认驳回' : '提交作废申请'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
