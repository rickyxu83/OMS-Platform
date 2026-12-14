export type MrStatus = 'draft' | 'in_review' | 'approved' | 'rejected' | 'voided'
export type MrPurchaseStatus = 'pending' | 'done' | 'skipped' | 'waiting_contract'

export interface MrItem {
  id?: string | number
  rowNo?: number
  companyPartNo?: string | null
  oemSpec?: string | null
  name?: string | null
  description?: string | null
  warrantyService?: string | null
  installBy?: string | null
  qty?: number | null
  unitPrice?: number | null
  quotedUnitPrice?: number | null
  subtotal?: number | null
  vendor?: string | null
  costInclTax?: number | null
  costExcludingTax?: number | null
  taxRate?: number | null
  purchaseOrderNo?: string | null
  shipmentNo?: string | null
  costSource?: string | null
  salesSource?: string | null
  purchaseOnly?: boolean
  marginRate?: number | null
  recognitionMethod?: string
  confidence?: Record<string, number> | null
  reviewFields?: string[]
  validationMessages?: string[]
  costConfidence?: Record<string, number> | null
  costReviewFields?: string[]
  /** 整机/捆绑品项的 BOM 组件清单（实验引擎 v2 配置组收敛或捆绑解析产出；采购下单依据，打印保持全量） */
  components?: Array<{ group?: string; part?: string; description?: string; qty?: number | null; unit_price?: number | null; extended?: number | null }>
  matchCandidates?: Array<{ description: string; vendor: string; costInclTax: number; taxRate: number | null; costSource: string; score: number }>
}

export interface MrApproval {
  id?: string | number
  seq: number
  cycle?: number
  stepKey: string
  stepLabel: string
  action?: 'approve' | 'reject' | 'skipped' | null
  reason?: string | null
  approverName?: string | null
  approverRole?: string | null
  approverSignatureSnapshot?: string | null
  assigneeUserId?: string | number | null
  assigneeName?: string | null
  assignmentError?: string | null
  versionNo?: number | null
  decidedAt?: string | null
}

export interface MrOrder {
  id?: string | number
  status?: MrStatus
  // 签单主体（spec 011）：dunyang=敦阳 / dunhu=上海敦沪，仅 draft 可改
  company?: string
  customerId?: string | number | null
  customerContactId?: string | number | null
  salesOwnerId?: string | number | null
  salesOwnerName?: string | null
  salesOwnerRole?: string | null
  assistantUserId?: string | number | null
  assistantName?: string | null
  customerName?: string | null
  customerCode?: string | null
  customerAddress?: string | null
  customerMapAddress?: string | null
  contactName?: string | null
  caseCategory?: string | null
  customerPo?: string | null
  ctrlNo?: string | null
  invoiceType?: string | null
  pricingMode?: number | null
  totalExcludingTax?: number | null
  hasContract?: number | boolean | null
  contractType?: string | null
  hasPenalty?: number | boolean | null
  penaltyContent?: string | null
  invoiceProcess?: string | null
  billingContent?: string | null
  invoiceRecipient?: string | null
  invoiceRecipientTel?: string | null
  invoiceRecipientMail?: string | null
  billingTiming?: string | null
  purchaser?: string | null
  purchaserTel?: string | null
  purchaserMail?: string | null
  recipient?: string | null
  recipientTel?: string | null
  recipientMail?: string | null
  paymentTerms?: string | null
  paymentOther?: string | null
  splitDelivery?: number | boolean | null
  acceptance?: string | null
  acceptanceOther?: string | null
  installOptions?: string[]
  maintenanceOptions?: string[]
  contractNo?: string | null
  fillDate?: string | null
  latestDeliveryDate?: string | null
  deliveryLocation?: string | null
  shipmentNo?: string | null
  deliveryTerms?: string | null
  quotationFileId?: string | number | null
  quotationFiles?: QuotationFile[]
  grossProfitRecognitionStartMonth?: string | null
  grossProfitRecognitionAmount?: number | null
  grossProfitRecognitions?: ScheduleEntry[]
  remainingRecognizableGrossProfit?: number | null
  taiwanBusinessTransferStartMonth?: string | null
  taiwanBusinessTransferAmount?: number | null
  taiwanBusinessTransfers?: ScheduleEntry[]
  remainingTaiwanBusinessTransfer?: number | null
  remark?: string | null
  rejectReason?: string | null
  voidReason?: string | null
  withdrawReason?: string | null
  returnTarget?: 'sales' | 'assistant' | null
  versionNo?: number
  purchaseStatus?: MrPurchaseStatus | null
  purchaseFilledCount?: number | null
  purchaseAssigneeUserId?: string | number | null
  purchaseAssigneeName?: string | null
  purchaseAssignmentError?: string | null
  purchasedAt?: string | null
  purchasedBy?: string | number | null
  purchasedByName?: string | null
  purchaseNote?: string | null
  archiveStatus?: 'pending' | 'generating' | 'ready' | 'failed' | null
  archiveError?: string | null
  archivedDocumentTypes?: Array<'approved' | 'voided'>
  lastRemindedAt?: string | null
  autoApprovedStep?: string | null
  assignmentError?: string | null
  currentAssigneeUserId?: string | number | null
  currentAssigneeName?: string | null
  // 当前待处理签核步骤的签核人是否是我（列表接口计算，待我签核 chip 计数用）
  approvalParticipant?: boolean | number
  currentVersion?: { versionNo: number; changes: Array<{ field: string; before: unknown; after: unknown }>; createdAt?: string | null } | null
  currentStepKey?: string | null
  currentStepLabel?: string | null
  approvalSteps?: Array<{ seq: number; stepKey: string; stepLabel: string; approverName: string | null; action: string | null; decidedAt: string | null }>
  createdByName?: string | null
  createdAt?: string | null
  updatedAt?: string | null
  submittedAt?: string | null
  approvedAt?: string | null
  rejectedAt?: string | null
  voidedAt?: string | null
  voidRequestStatus?: 'pending' | 'rejected' | 'approved' | null
  voidRequestStage?: 'admin_review' | 'sales_review' | null
  voidRequestedAt?: string | null
  /** 作废审批中：最新一轮作废审批链（列表「作废审批中」hover 进度卡用） */
  voidSteps?: Array<{ stage: string; stageLabel: string; approverName: string | null; action: string | null; decidedAt: string | null; createdAt: string | null }>
  voidRejectReason?: string | null
  itemCount?: number
  items?: MrItem[]
  approvals?: MrApproval[]
  approvalHistory?: MrApproval[]
  totals?: {
    salesExcludingTax?: number
    vat?: number
    salesIncludingTax?: number
    costExcludingTax?: number | null
    costIncludingTax?: number | null
    marginRate?: number | null
  }
  fileName?: string
  permissions?: {
    canEdit?: boolean
    canDelete?: boolean
    canVoid?: boolean
    canVoidApprove?: boolean
    canApprove?: boolean
    canWithdraw?: boolean
    canRemind?: boolean
    canPurchase?: boolean
    canFillContractNo?: boolean
  }
}

export interface MrConstants {
  INVOICE_TYPES: string[]
  CONTRACT_TYPES: string[]
  INVOICE_PROCESSES: string[]
  PAYMENT_TERMS: string[]
  CASE_CATEGORIES: string[]
  ACCEPTANCE_TYPES: string[]
  WORK_OPTIONS: string[]
  pricingModes: Array<{ value: number; label: string }>
  // 签单主体（spec 011），后端 constants 下发；旧后端缺失时前端用 lib/companies.ts 兜底
  COMPANIES?: Array<{ value: string; label: string; shortLabel: string; enName: string; pricingModes: number[] }>
}

export interface CustomerOption {
  id: string | number
  code?: string
  name?: string
  formerNames?: string[]
  contactName?: string
  contactPhone?: string
  address?: string
  salesDeliveryAddress?: string
  mapAddress?: string
  mapPoiName?: string
  contacts?: Array<{ id?: string | number; customerId?: string | number; name?: string; phone?: string; email?: string }>
  sortInitial?: string
  sortKey?: string
}

export interface CustomerRenameCandidate {
  id: number
  name: string
  code?: string | null
  salesperson?: string | null
  address?: string | null
  formerNames?: string[]
  serviceOrderCount: number
  mrOrderCount: number
  deviceCount: number
  matchReason?: string
}

export type CustomerResolutionPayload =
  | { action: 'rename'; targetCustomerId: number }
  | { action: 'create_new' }

export interface UserOption {
  id: string | number
  realName?: string
  username?: string
  role?: string
  assistantUserId?: string | number | null
  email?: string | null
}
export interface ScheduleEntry {
  businessName?: string | null
  /** 认列费用类别：service 服务费用 / subscription 订阅费用（仅毛利认列使用） */
  category?: 'service' | 'subscription' | null
  type?: 'once' | 'installments' | null
  startMonth?: string | null
  periods?: number | null
  totalAmount?: number | null
  /** 旧版遗留：频率 + 每期金额（无 type/totalAmount 的旧数据） */
  frequency?: 'monthly' | 'quarterly' | null
  amount?: number | null
}

export interface VendorOption {
  id: string | number
  name: string
  officialWebsite?: string | null
}

/** 销售个人常用客户偏好（含该销售对该客户的表单快照） */
export interface SalesCustomerPref {
  customerId: number
  snapshot?: Record<string, unknown>
  useCount?: number
  lastUsedAt?: string | null
}

/** 销售个人常用供应商 */
export interface SalesVendorPref {
  name: string
  useCount?: number
  lastUsedAt?: string | null
}

export interface SalesPreferences {
  customers?: SalesCustomerPref[]
  vendors?: SalesVendorPref[]
}

export interface QuotationFile {
  id: string | number
  name: string
  size?: number
  createdAt?: string
  quoteRole?: string | null
}

export interface QuotationSource {
  index: number
  name: string
  role: 'sales' | 'purchase'
  total: number
  itemCount: number
  vendor?: string
  documentType?: string
  taxIncluded?: boolean | null
  taxRate?: number | null
  confidence?: number | null
  reviewCount?: number
  method?: string
  hash?: string
}

export interface QuotationImportResult {
  files: QuotationFile[]
  sources: QuotationSource[]
  salesSourceIndex: number
  salesTotalExcludingTax?: number | null
  items: MrItem[]
  warnings: string[]
  metadata?: { customer?: string; attn?: string; payment?: string; delivery?: string; taxRate?: number | null; customerPo?: string; latestDeliveryDate?: string; deliveryLocation?: string; matchedCustomer?: CustomerOption | null }
}

export interface MrLayoutRule {
  id: number
  ruleKey: string
  filePattern: string
  vendor: string
  matchCount: number
  source: 'auto' | 'manual'
  enabled: boolean
  createdBy?: number | null
  createdAt?: string
  updatedAt?: string
}

/** 识别规则（规则教练沉淀，spec 009 P1）：结构化规则后端执行，prompt_rule 注入 AI prompt */
export interface MrRecognitionRule {
  id: number
  scopeType: 'category' | 'vendor' | 'global'
  scopeValue: string
  actionType: 'summarize_components' | 'prompt_rule' | string
  params?: { keep?: string[] } | null
  ruleText: string
  promptText?: string
  source: 'coach' | string
  enabled: boolean
  matchCount: number
  createdBy?: number | null
  createdAt?: string
  updatedAt?: string
}

/** 规则教练对话消息；changes 为后端执行变换后的逐字段变更明细（仅 assistant 消息携带） */
export interface QuoteCoachMessage {
  role: 'user' | 'assistant'
  content: string
  changes?: Array<{ index: number; field: string; from: string; to: string }>
}

/** 蒸馏出的规则卡草稿（用户确认后入库） */
export interface QuoteRuleCard {
  scopeType: 'category' | 'vendor' | 'global'
  scopeValue: string
  actionType: string
  params?: { keep?: string[] } | null
  ruleText: string
  promptText?: string
}

export interface ParsedQuotationSheet {
  title: string
  customer?: string
  attn?: string
  payment?: string
  delivery?: string
  tax_rate?: number | null
  total?: number
  seller?: { from?: string; email?: string; tel?: string; fax?: string; mobile?: string }
  items: Array<{
    item_no?: string
    part_no?: string
    description?: string
    qty?: number
    unit_price?: number
    extended?: number
  }>
}

export interface ApprovalTask {
  id: string | number
  businessType: string
  businessId: string | number
  title: string
  assigneeName?: string | null
  initiatorName?: string | null
  status: string
  businessStatus?: string | null
  /** spec 012：MR 系任务的采购子状态（pending/done/skipped/waiting_contract），待办中心状态列组合展示用 */
  businessPurchaseStatus?: string | null
  /** 作废申请状态（pending=作废审批中、单据锁定），状态列「已通过 → 作废审批中」组合展示用 */
  businessVoidStatus?: string | null
  currentStepLabel?: string | null
  customerName?: string | null
  ctrlNo?: string | null
  // 考勤任务的时间段展示（如 "2026-02-10 09:00 ~ 2026-02-12 18:00"），替代 MR 的客户/Ctrl.NO 副标题
  timeLabel?: string | null
  detailPath: string
  createdAt?: string | null
  completedAt?: string | null
  // 状态悬浮卡的签核步骤链：MR 签核任务取最新一轮 cycle，考勤任务取 attendance_request_approvals
  approvalSteps?: Array<{ seq: number; stepKey: string; stepLabel: string; approverName: string | null; action: string | null; decidedAt: string | null }>
  lastRemindedAt?: string | null
}

export interface AssistantSetting {
  assistantUserId?: string | number | null
  assistantName?: string | null
  assistantEmail?: string | null
}
