import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useNavigate } from "react-router-dom";
import { ArrowRight, BarChart3, ChevronDown, Sparkles, TrendingDown, TrendingUp, Users, Wrench, MapPin, Navigation, Phone, Search, Send, Clock3, Hourglass, PenLine, Upload, CircleCheck, CircleSlash, CircleCheckBig, CircleX, Archive, Pencil, Radio, Building2, HardDrive, ClipboardCheck, BookOpen, MoreHorizontal, type LucideIcon } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DetailDrawer,
  DetailDrawerBody,
  DetailDrawerContent,
  DetailDrawerDescription,
  DetailDrawerField,
  DetailDrawerFooter,
  DetailDrawerGrid,
  DetailDrawerHeader,
  DetailDrawerSection,
  DetailDrawerTitle,
} from "@/components/ui/detail-drawer";
import { buildAmapSearchUrl, buildTelHref, isEmptyDetailValue } from "@/lib/detail-links";
import { Input } from "@/components/ui/input";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Amap } from "@/components/Amap";
import { ErrorToast } from "@/components/ErrorToast";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage } from "@/contexts/LanguageContext";
import { MarkdownContent } from "@/lib/markdown";
import { ProgressPanel, type ProgressState } from "@/components/ProgressPanel";
import { Skeleton } from "@/components/Skeleton";
import { EmptyState } from "@/components/EmptyState";
import { Sparkline } from "@/components/Sparkline";
import {
  TechIntelCard,
  TechIntelDetailDrawer,
  TechIntelMarquee,
  TechIntelSubscriptionsDrawer,
  buildTechIntelQueryParams,
  isEngineerIntelRole,
  nextPrefsForPreset,
  nextSortPrefsForColumn,
  readTechIntelPrefs,
  saveTechIntelPrefs,
  type TechIntelItem,
  type TechIntelPreset,
  type TechIntelSortBy,
  type TechIntelSortPrefs,
  type TechIntelSubscription,
  type TechIntelSummary,
} from "@/components/TechIntelPanel";
import { api, fetchSummaryStream } from "@/services/api";
import { formatCount, formatDate, formatDateTime, formatDateRange, formatLocalDate } from "@/lib/format";

interface Summary {
  todayTotal?: number;
  monthTotal?: number;
  monthCustomers?: number;
  monthEngineerVisits?: number;
}

interface Order {
  id: string | number;
  orderNo?: string;
  /** ERP 报修单号（完工回写成功后回填） */
  erpCalNbr?: number | null;
  displayId?: string;
  displayStatus?: string;
  displayTitle?: string;
  workflowStatus?: string;
  status: string;
  customer?: { name?: string } | string;
  customerName?: string;
  customerAddress?: string;
  contactName?: string;
  contactPhone?: string;
  deviceName?: string;
  deviceModel?: string;
  devicePn?: string;
  deviceSerialNo?: string;
  deviceRemark?: string;
  issueDescription?: string;
  internalNote?: string;
  report?: {
    departureAt?: string;
    actualStartAt?: string;
    actualEndAt?: string;
    returnAt?: string;
    workContent?: string;
    workEntries?: Array<{ workContent?: string; work_content?: string }>;
    result?: string;
    resultDescription?: string;
    customerConfirmName?: string;
    customerName?: string;
    customerSignature?: string;
    customerSignatureFileId?: string | number;
  };
  parts?: Array<{
    actionType?: string;
    action_type?: string;
    partName?: string;
    part_name?: string;
    partNo?: string;
    part_no?: string;
    quantity?: string | number;
    unit?: string;
    remark?: string;
  }>;
  files?: Array<{ id?: string | number; ownerType?: string; purpose?: string; originalName?: string; size?: string | number }>;
  engineerName?: string;
  engineers?: Array<{ id?: string | number; realName?: string; name?: string; username?: string }>;
  serviceType?: string;
  serviceMode?: string;
  timesheetCategory?: string;
  timesheetSalesperson?: string;
  serviceModules?: string[];
  priority?: string;
  plannedStartAt?: string;
  plannedEndAt?: string;
  submittedAt?: string;
  createdAt?: string;
  updatedAt?: string;
}

interface CustomerPoint {
  id: string | number;
  name: string;
  longitude?: number;
  latitude?: number;
  serviceOrderCount?: number;
  orderCount?: number;
  useCount?: number;
  address?: string;
  contact?: string;
  phone?: string;
  level?: "peak" | "high" | "active" | "quiet";
}

interface WorkSummaryTheme {
  theme?: string;
  evidenceCount?: number;
  details?: string;
}

interface EngineerCustomerReport {
  customerName?: string;
  report?: string;
}

interface WorkSummaryResult {
  reportFormat?: "engineer";
  executiveSummary?: string;
  customerReports?: EngineerCustomerReport[];
  internalWork?: string;
  coordinationNeeds?: string[];
  nextPlan?: string;
  keyThemes?: WorkSummaryTheme[];
  customerImpact?: string[];
  riskSignals?: string[];
  followUpRecommendations?: string[];
  coverageNotes?: string;
}

interface WorkSummaryResponse {
  available?: boolean;
  reason?: string;
  provider?: string;
  summary?: WorkSummaryResult | null;
  usage?: {
    model?: string;
    inputTokens?: number | null;
    outputTokens?: number | null;
  };
}

interface EngineerOption {
  id: string | number;
  realName?: string;
  username?: string;
}

interface SalespersonOption {
  id: string | number;
  realName?: string;
  username?: string;
}

interface CustomerOption {
  id: string | number;
  name?: string;
}

function textValue(value: unknown, fallback = "-") {
  const text = value == null ? "" : String(value).trim();
  return text || fallback;
}

function shortCompanyName(value: unknown, fallback = "-") {
  const name = textValue(value, fallback);
  if (name === fallback) return name;
  const compact = name
    .replace(/[（(].*?[）)]/g, "")
    .replace(/(有限责任公司|股份有限公司|集团有限公司|集团股份有限公司|有限公司|集团|公司)$/u, "")
    .trim();
  return compact || name;
}

function summaryList(items?: string[]) {
  return Array.isArray(items) ? items.filter(Boolean) : [];
}

function summaryThemes(items?: WorkSummaryTheme[]) {
  return Array.isArray(items) ? items.filter((item) => item.theme || item.details) : [];
}

function engineerCustomerReports(items?: EngineerCustomerReport[]) {
  return Array.isArray(items) ? items.filter((item) => item.customerName || item.report) : [];
}

function parseWorkSummaryJson(value?: string): WorkSummaryResult | null {
  const text = String(value || "")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "")
    .trim();
  if (!text.includes("{")) return null;
  const candidates = [text, text.slice(text.indexOf("{"), text.lastIndexOf("}") + 1)].filter(Boolean);
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        const result = parsed as WorkSummaryResult;
        const nestedExecutiveSummary = parseWorkSummaryJson(result.executiveSummary);
        return nestedExecutiveSummary ? { ...result, ...nestedExecutiveSummary, coverageNotes: result.coverageNotes || nestedExecutiveSummary.coverageNotes } : result;
      }
      if (typeof parsed === "string") {
        const nested: WorkSummaryResult | null = parseWorkSummaryJson(parsed);
        if (nested) return nested;
      }
    } catch {}
  }
  return null;
}

function normalizeWorkSummaryForDisplay(summary?: WorkSummaryResult | null) {
  if (!summary) return null;
  const embedded = parseWorkSummaryJson(summary.executiveSummary);
  if (!embedded?.executiveSummary) return summary;
  return {
    ...summary,
    ...embedded,
    coverageNotes: summary.coverageNotes || embedded.coverageNotes,
  };
}

const LAST_REPORT_EXPORT_KEY = "admin:lastMonthlyReportExport";

function parseDate(value: string) {
  const [year, month, day] = value.split("-").map(Number);
  if (!year || !month || !day) return null;
  const date = new Date(year, month - 1, day);
  if (Number.isNaN(date.getTime())) return null;
  return date;
}

function addDays(value: string, days: number) {
  const date = parseDate(value);
  if (!date) return "";
  date.setDate(date.getDate() + days);
  return formatLocalDate(date);
}

function getDefaultReportRange(lang: "zh-CN" | "zh-TW") {
  const now = new Date();
  const today = formatLocalDate(now);
  let startDate = formatLocalDate(new Date(now.getFullYear(), now.getMonth(), 1));
  let hint = lang === "zh-TW" ? "首次匯出，已預設選擇本月範圍。" : "首次导出，已默认选择本月范围。";

  try {
    const raw = window.localStorage.getItem(LAST_REPORT_EXPORT_KEY);
    const previous = raw ? JSON.parse(raw) : null;
    if (previous?.endDate && parseDate(previous.endDate)) {
      const nextDate = addDays(previous.endDate, 1);
      startDate = nextDate && nextDate <= today ? nextDate : today;
      hint = lang === "zh-TW"
        ? `上次匯出至：${previous.endDate}，本次已自動從 ${startDate} 開始。`
        : `上次导出至：${previous.endDate}，本次已自动从 ${startDate} 开始。`;
    }
  } catch {
    // localStorage 不可用时使用本月默认范围。
  }

  return { startDate, endDate: today, hint };
}

function saveReportRange(startDate: string, endDate: string) {
  try {
    window.localStorage.setItem(
      LAST_REPORT_EXPORT_KEY,
      JSON.stringify({ startDate, endDate, exportedAt: new Date().toISOString() }),
    );
  } catch {
    // 忽略本地记录失败，不影响报表导出。
  }
}

const I18N = {
  "zh-CN": {
    title: "运营总览",
    subtitle: "系统运行状态、服务工单及客户地理分布实时监测",
    searchPlaceholder: "快速搜索工单或客户…",
    exportReport: "AI 运营总结",
    unnamed: "未命名",
    reportDialog: {
      title: "AI 运营总结",
      description: "选择统计日期，使用 AI 根据工单生成运营总结并显示在当前页面。",
      startDate: "开始日期",
      endDate: "结束日期",
      salesperson: "对应业务",
      engineer: "工程师",
      customer: "客户",
      allSalespeople: "全部业务",
      unassignedSalesperson: "未关联业务",
      allEngineers: "全部工程师",
      allCustomers: "全部客户",
      cancel: "取消",
      submit: "生成总结",
      regenerate: "重新生成",
      invalidRange: "开始日期不能晚于结束日期",
      progressTitle: "AI 总结生成中",
      progress: {
        query: "正在查询并整理工单与工时记录…",
        ai: "AI 正在分析工单记录…",
        aiHints: [
          "正在提取各客户服务要点…",
          "正在归纳关键主题…",
          "正在评估客户影响…",
          "正在识别风险信号…",
          "正在整理后续建议…",
        ],
      },
    },
    stats: {
      todayTotal: "今日服务总数",
      monthTotal: "本月服务总数",
      monthCustomers: "本月客户数量",
      monthEngineerVisits: "本月工程师拜访数",
      realtime: "实时统计",
      noToday: "今日暂无工单",
      trend14: "近 14 天工单量",
      vsAvg: "较 14 日均值",
    },
    map: {
      title: "客户地理分布",
      description: "实时展示各区域客户密度及服务点位",
    },
    recent: {
      title: "最近工单",
      viewAll: "查看全部",
      loading: "正在加载",
      empty: "暂无工单",
      unnamedCustomer: "—",
      serviceRecord: "工单",
      unnamedEngineer: "—",
      previewTitle: "工单预览",
      previewLoading: "正在加载工单详情…",
      previewFailed: "工单详情加载失败",
      openFull: "查看完整工单",
      close: "关闭",
    },
    detail: {
      customerName: "客户名称",
      contactName: "联系人",
      contactPhone: "联系电话",
      customerAddress: "客户地址",
      deviceName: "设备",
      engineer: "工程师",
      planTime: "计划时间",
      createdAt: "创建时间",
      submittedAt: "结案时间",
      updatedAt: "更新时间",
      salesperson: "对应业务",
      timesheetCategory: "工时类别",
      issueDescription: "详细描述",
      internalNote: "内部备注",
      unnamedContact: "未维护联系人",
      unnamedEngineer: "未指定",
      unnamedDevice: "未指定设备",
      serviceTime: "服务时间",
      result: "处理结果",
      resultDescription: "结果说明",
      customerConfirm: "客户确认人",
      signature: "客户签名",
      signatureHistory: "已使用历史签名",
      signatureOnsite: "已完成现场签名",
      signatureRemoteNone: "远程服务无需客户手写签名",
      deviceModel: "设备型号",
      devicePn: "料号 / PN",
      deviceSerialNo: "序列号 / SN",
      deviceRemark: "设备备注",
      partsBlock: "备件与硬件部件",
      attachmentsBlock: "附件",
      resultResolved: "已完成",
      resultUnresolved: "未完成",
      resultFollowUp: "需后续跟进",
      partReplacement: "更换",
      partInstallation: "安装",
      partRecord: "记录",
      unnamedPart: "未命名部件",
      quantityLabel: "数量",
      issueOffice: "内勤工作事项",
      issueDefault: "服务需求说明",
      workOffice: "工作内容",
      workRepair: "技术处理记录",
      workInspect: "巡检处理记录",
      workOnsite: "现场处理记录",
      workRemote: "远程支持记录",
      workDefault: "处理记录",
    },
    errors: {
      loadFailed: "加载失败",
    },
    status: {
      draft: "草稿",
      assigned: "已派发",
      in_progress: "进行中",
      submitted: "已结案",
      pending_confirmation: "待确认",
      awaiting_customer_signature: "待客户签署",
      approved: "已审核",
      archived: "已归档",
      cancelled: "已作废",
      completed: "已完成",
    },
    type: {
      install: "安装",
      repair: "技术处理",
      maintain: "调优",
      inspect: "巡检",
      training: "培训",
      remote: "远程支持",
      other: "其他",
    },
    mode: {
      onsite: "现场服务",
      remote: "远程服务",
      office: "内勤工作",
    },
    priority: {
      low: "低",
      normal: "普通",
      high: "高",
      urgent: "紧急",
    },
  },
  "zh-TW": {
    title: "運營總覽",
    subtitle: "系統運行狀態、服務工單及客戶地理分佈即時監測",
    searchPlaceholder: "快速搜尋工單或客戶…",
    exportReport: "AI 營運總結",
    unnamed: "未命名",
    reportDialog: {
      title: "AI 營運總結",
      description: "選擇統計日期，使用 AI 根據服務記錄生成營運總結並顯示在目前頁面。",
      startDate: "開始日期",
      endDate: "結束日期",
      salesperson: "對應業務",
      engineer: "工程師",
      customer: "客戶",
      allSalespeople: "全部業務",
      unassignedSalesperson: "未關聯業務",
      allEngineers: "全部工程師",
      allCustomers: "全部客戶",
      cancel: "取消",
      submit: "生成總結",
      regenerate: "重新生成",
      invalidRange: "開始日期不能晚於結束日期",
      progressTitle: "AI 總結產生中",
      progress: {
        query: "正在查詢並整理工單與工時記錄…",
        ai: "AI 正在分析工單記錄…",
        aiHints: [
          "正在提取各客戶服務要點…",
          "正在歸納關鍵主題…",
          "正在評估客戶影響…",
          "正在識別風險訊號…",
          "正在整理後續建議…",
        ],
      },
    },
    stats: {
      todayTotal: "今日服務總數",
      monthTotal: "本月服務總數",
      monthCustomers: "本月客戶數量",
      monthEngineerVisits: "本月工程師拜訪數",
      realtime: "即時統計",
      noToday: "今日暫無工單",
      trend14: "近 14 天工單量",
      vsAvg: "較 14 日均值",
    },
    map: {
      title: "客戶地理分佈",
      description: "即時展示各區域客戶密度及服務點位",
    },
    recent: {
      title: "最近工單",
      viewAll: "查看全部",
      loading: "正在載入",
      empty: "暫無工單",
      unnamedCustomer: "—",
      serviceRecord: "服務記錄",
      unnamedEngineer: "—",
      previewTitle: "工單預覽",
      previewLoading: "正在載入工單詳情…",
      previewFailed: "工單詳情載入失敗",
      openFull: "查看完整工單",
      close: "關閉",
    },
    detail: {
      customerName: "客戶名稱",
      contactName: "聯絡人",
      contactPhone: "聯絡電話",
      customerAddress: "客戶地址",
      deviceName: "設備",
      engineer: "工程師",
      planTime: "計畫時間",
      createdAt: "建立時間",
      submittedAt: "結案時間",
      updatedAt: "更新時間",
      salesperson: "對應業務",
      timesheetCategory: "工時類別",
      issueDescription: "詳細描述",
      internalNote: "內部備註",
      unnamedContact: "未維護聯絡人",
      unnamedEngineer: "未指定",
      unnamedDevice: "未指定設備",
      serviceTime: "服務時間",
      result: "處理結果",
      resultDescription: "結果說明",
      customerConfirm: "客戶確認人",
      signature: "客戶簽名",
      signatureHistory: "已使用歷史簽名",
      signatureOnsite: "已完成現場簽名",
      signatureRemoteNone: "遠程服務無需客戶手寫簽名",
      deviceModel: "設備型號",
      devicePn: "料號 / PN",
      deviceSerialNo: "序列號 / SN",
      deviceRemark: "設備備註",
      partsBlock: "備件與硬體部件",
      attachmentsBlock: "附件",
      resultResolved: "已完成",
      resultUnresolved: "未完成",
      resultFollowUp: "需後續跟進",
      partReplacement: "更換",
      partInstallation: "安裝",
      partRecord: "記錄",
      unnamedPart: "未命名部件",
      quantityLabel: "數量",
      issueOffice: "內勤工作事項",
      issueDefault: "服務需求說明",
      workOffice: "工作內容",
      workRepair: "技術處理記錄",
      workInspect: "巡檢處理記錄",
      workOnsite: "現場處理記錄",
      workRemote: "遠程支持記錄",
      workDefault: "處理記錄",
    },
    errors: {
      loadFailed: "載入失敗",
    },
    status: {
      draft: "草稿",
      assigned: "已派發",
      in_progress: "進行中",
      submitted: "已結案",
      pending_confirmation: "待確認",
      awaiting_customer_signature: "待客戶簽署",
      approved: "已審核",
      archived: "已歸檔",
      cancelled: "已作廢",
      completed: "已完成",
    },
    type: {
      install: "安裝",
      repair: "技術處理",
      maintain: "調優",
      inspect: "巡檢",
      training: "培訓",
      remote: "遠端支援",
      other: "其他",
    },
    mode: {
      onsite: "現場服務",
      remote: "遠端服務",
      office: "內勤工作",
    },
    priority: {
      low: "低",
      normal: "普通",
      high: "高",
      urgent: "緊急",
    },
  },
} as const;

// —— 状态/类型 Badge → 图标+文字指示器（与全站列表页一致）——
function indicatorSpan(icon: LucideIcon, color: string, label: string) {
  const Icon = icon;
  return (
    <span className="inline-flex items-center gap-1 text-xs font-medium text-muted-foreground">
      <Icon className={`h-3.5 w-3.5 ${color}`} />
      {label}
    </span>
  );
}

const STATUS_INDICATOR: Record<string, { icon: LucideIcon; color: string }> = {
  draft: { icon: Pencil, color: "text-slate-400" },
  assigned: { icon: Send, color: "text-sky-600" },
  in_progress: { icon: Clock3, color: "text-indigo-600" },
  pending_confirmation: { icon: Hourglass, color: "text-amber-600" },
  awaiting_customer_signature: { icon: PenLine, color: "text-amber-600" },
  submitted: { icon: Upload, color: "text-emerald-600" },
  approved: { icon: CircleCheck, color: "text-emerald-600" },
  archived: { icon: Archive, color: "text-slate-400" },
  cancelled: { icon: CircleSlash, color: "text-rose-500" },
  completed: { icon: CircleCheckBig, color: "text-emerald-600" },
  rejected: { icon: CircleX, color: "text-rose-500" },
};

const TYPE_INDICATOR: Record<string, { icon: LucideIcon; color: string }> = {
  install: { icon: HardDrive, color: "text-sky-600" },
  repair: { icon: Wrench, color: "text-amber-600" },
  maintain: { icon: Clock3, color: "text-teal-600" },
  inspect: { icon: ClipboardCheck, color: "text-indigo-600" },
  training: { icon: BookOpen, color: "text-purple-600" },
  remote: { icon: Radio, color: "text-purple-600" },
  other: { icon: MoreHorizontal, color: "text-slate-400" },
};

function statusIndicatorOf(status: string, label: string) {
  const conf = STATUS_INDICATOR[status] || { icon: Clock3, color: "text-slate-400" };
  return indicatorSpan(conf.icon, conf.color, label);
}

function typeIndicatorOf(serviceType: string | undefined, label: string) {
  const conf = TYPE_INDICATOR[serviceType || ""] || TYPE_INDICATOR.other;
  return indicatorSpan(conf.icon, conf.color, label);
}

function normalizeStatus(s: string, labels: Record<string, string>) {
  return labels[s] || s;
}

function getWorkflowStatus(order: Order) {
  return order.workflowStatus || order.status;
}

function displayOrderId(order: Order) {
  return order.orderNo || order.displayId || `SR-${order.id}`;
}

function compactText(value?: string, fallback = "-") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

function orderMainContent(order: Order, fallback = "-") {
  if (order.serviceMode === "office") {
    return compactText(order.issueDescription || order.displayTitle || order.deviceName || order.internalNote || order.report?.workContent, fallback);
  }
  return compactText(order.issueDescription || order.displayTitle || order.deviceName, fallback);
}

function previewSummary(order: Order, fallback = "") {
  const text = orderMainContent(order, fallback);
  return text.length > 90 ? `${text.slice(0, 90)}...` : text;
}

function reportServiceTime(order: Order) {
  return formatDateRange(order.report?.actualStartAt || order.report?.departureAt, order.report?.actualEndAt || order.report?.returnAt);
}

function reportWorkContent(order: Order) {
  const entries = (order.report?.workEntries || [])
    .map((entry) => entry.workContent || entry.work_content || "")
    .filter(Boolean)
    .join("\n\n");
  return order.report?.workContent || entries;
}

type DetailStrings = { [K in keyof (typeof I18N)["zh-CN"]["detail"]]: string };

function resultLabel(value: string | undefined, detail: DetailStrings) {
  if (value === "resolved") return detail.resultResolved;
  if (value === "unresolved") return detail.resultUnresolved;
  if (value === "follow_up_required") return detail.resultFollowUp;
  return value || "";
}

function partActionLabel(value: string | undefined, detail: DetailStrings) {
  if (value === "replacement") return detail.partReplacement;
  if (value === "installation") return detail.partInstallation;
  return detail.partRecord;
}

function partsSummary(order: Order, detail: DetailStrings) {
  return (order.parts || [])
    .map((part) => {
      const name = part.partName || part.part_name || detail.unnamedPart;
      const pn = part.partNo || part.part_no ? `PN ${part.partNo || part.part_no}` : "";
      const quantity = [part.quantity, part.unit].filter(Boolean).join("");
      const details = [pn, quantity ? `${detail.quantityLabel} ${quantity}` : "", part.remark].filter(Boolean);
      return `${partActionLabel(part.actionType || part.action_type, detail)} ${name}${details.length ? `（${details.join("，")}）` : ""}`;
    })
    .filter(Boolean)
    .join("\n");
}

function filesSummary(order: Order, detail: DetailStrings) {
  const files = (order.files || []).filter((file) => file.ownerType !== "signature");
  if (!files.length) return "";
  return files.map((file) => file.originalName || `${detail.attachmentsBlock} #${file.id}`).join("\n");
}

function issuePreviewLabel(order: Order, detail: DetailStrings) {
  if (order.serviceMode === "office") return detail.issueOffice;
  return detail.issueDefault;
}

function workContentPreviewLabel(order: Order, detail: DetailStrings) {
  if (order.serviceMode === "office") return detail.workOffice;
  const modules = Array.isArray(order.serviceModules) ? order.serviceModules : [];
  if (order.serviceMode === "onsite") {
    if (modules.includes("repair")) return detail.workRepair;
    if (modules.includes("inspect") || order.serviceType === "inspect") return detail.workInspect;
    return detail.workOnsite;
  }
  if (order.serviceMode === "remote" && modules.includes("repair")) return detail.workRemote;
  return detail.workDefault;
}

function samePreviewText(a?: string, b?: string) {
  const normalize = (value?: string) => String(value || "").replace(/\s+/g, " ").trim();
  const left = normalize(a);
  const right = normalize(b);
  return Boolean(left && right && left === right);
}

function engineerText(order: Order, fallback: string) {
  const names = (order.engineers || [])
    .map((engineer) => engineer.realName || engineer.name || engineer.username || "")
    .filter(Boolean);
  if (names.length) return names.join("、");
  return order.engineerName || fallback;
}

function PreviewField({ label, value, className }: { label: string; value?: string; className?: string }) {
  return (
    <div className={`min-w-0 ${className || ""}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-0.5 break-words text-sm leading-5 sm:mt-1 sm:leading-6">{textValue(value)}</div>
    </div>
  );
}

function PreviewBlock({ label, value, markdown = false }: { label: string; value?: string; markdown?: boolean }) {
  const displayValue = compactText(value);
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 rounded-md border bg-muted/30 px-3 py-2 text-sm leading-6 ${markdown ? "" : "whitespace-pre-wrap"}`}>
        {markdown && displayValue !== "-" ? <MarkdownContent content={displayValue} /> : displayValue}
      </div>
    </div>
  );
}

interface SummaryProgress extends ProgressState {}

// 通过 SSE 读取 AI 总结生成进度（复用 api.ts 的 resolveApiBase 与鉴权处理）
// 进度面板组件见上方 WorkSummaryProgress

export function Dashboard() {
  const navigate = useNavigate();
  const { lang } = useLanguage();
  const { user, hasPermission } = useAuth();
  const t = I18N[lang];
  const userRole = String(user?.role || "");
  const isEngineerFeedDefault = isEngineerIntelRole(userRole);
  const canSwitchIntelFeed = ["admin", "operations_director", "engineering_supervisor"].includes(userRole);
  const canRefreshTechIntel = ["admin", "operations_director", "engineering_supervisor"].includes(userRole);
  // 监控范围订阅审核（确认启用/屏蔽/恢复）按徐 2026-12-18 裁决放开给工程师；此前工程师看不到按钮的根因就是此白名单
  const canManageTechIntelSubscriptions = ["admin", "operations_director", "engineering_supervisor", "engineer"].includes(userRole);
  const canUseWorkSummary = userRole !== "assistant";
  const useOwnScope = hasPermission("order.engineer.own") && !hasPermission("order.view");
  const canSelectReportSalesperson = canUseWorkSummary && userRole !== "sales" && !useOwnScope;
  const canSelectReportEngineer = canUseWorkSummary && !useOwnScope;
  const [summary, setSummary] = useState<Summary>({});
  const [feedMode, setFeedMode] = useState<"intel" | "news">(isEngineerFeedDefault ? "intel" : "news");
  const [customerNews, setCustomerNews] = useState<Array<{
    id: number; customerId: number; customerName: string; customerNames: string | null; customerLevel: string;
    title: string; url: string | null; source: string; sourceName: string | null;
    summary: string | null; publishedAt: string | null;
  }>>([]);
  const [newsLoading, setNewsLoading] = useState(false);
  const [newsOnlyMine, setNewsOnlyMine] = useState(false);
  const [newsExpanded, setNewsExpanded] = useState(false);
  const [techIntel, setTechIntel] = useState<TechIntelItem[]>([]);
  const [techIntelSummary, setTechIntelSummary] = useState<TechIntelSummary | null>(null);
  const [techIntelLoading, setTechIntelLoading] = useState(false);
  const [intelPrefs, setIntelPrefs] = useState<TechIntelSortPrefs>(() => readTechIntelPrefs());
  const [techIntelRefreshing, setTechIntelRefreshing] = useState(false);
  const [selectedIntel, setSelectedIntel] = useState<TechIntelItem | null>(null);
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false);
  const [subscriptions, setSubscriptions] = useState<TechIntelSubscription[]>([]);
  const [sourceHealth, setSourceHealth] = useState<Array<{ sourceKey: string; sourceName: string; lastRunAt: string; errorCount: number; totalFetched: number; runCount: number; status: "green" | "yellow" | "red" }>>([]);
  const [subscriptionsLoading, setSubscriptionsLoading] = useState(false);
  // 当前用户的客户名列表（用于「只看我的客户」过滤）
  const [myCustomerNames, setMyCustomerNames] = useState<Set<string>>(new Set());
  const [trend, setTrend] = useState<Array<{ date: string; total: number }>>([]);
  const [orders, setOrders] = useState<Order[]>([]);
  const [mapPoints, setMapPoints] = useState<any[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [exporting, setExporting] = useState(false);
  const [workSummary, setWorkSummary] = useState<WorkSummaryResponse | null>(null);
  const [workSummaryRange, setWorkSummaryRange] = useState("");
  const [summaryProgress, setSummaryProgress] = useState<SummaryProgress | null>(null);
  const [reportDialogOpen, setReportDialogOpen] = useState(false);
  const [reportStartDate, setReportStartDate] = useState("");
  const [reportEndDate, setReportEndDate] = useState("");
  const [reportEngineerId, setReportEngineerId] = useState("all");
  const [reportSalesperson, setReportSalesperson] = useState("all");
  const [reportCustomerId, setReportCustomerId] = useState("all");
  const [reportEngineers, setReportEngineers] = useState<EngineerOption[]>([]);
  const [reportSalespeople, setReportSalespeople] = useState<SalespersonOption[]>([]);
  const [reportCustomers, setReportCustomers] = useState<CustomerOption[]>([]);
  const [reportHint, setReportHint] = useState("");
  const [previewOrder, setPreviewOrder] = useState<Order | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [isCompactViewport, setIsCompactViewport] = useState(false);
  const newsCardRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const media = window.matchMedia("(max-width: 767px)");
    const sync = () => setIsCompactViewport(media.matches);
    sync();
    media.addEventListener("change", sync);
    return () => media.removeEventListener("change", sync);
  }, []);

  useEffect(() => {
    setFeedMode(isEngineerFeedDefault ? "intel" : "news");
  }, [isEngineerFeedDefault]);

  const loadTechIntel = async (prefsOverride?: TechIntelSortPrefs) => {
    const activePrefs = prefsOverride || intelPrefs;
    setTechIntelLoading(true);
    try {
      const qs = buildTechIntelQueryParams(activePrefs, { limit: 40 });
      const res: any = await api.get(`/tech-intel?${qs}`);
      setTechIntel(Array.isArray(res?.items) ? res.items : []);
      setTechIntelSummary(res?.summary || null);
    } catch {
      // 独立加载失败不阻断首页主数据
    } finally {
      setTechIntelLoading(false);
    }
  };

  const handleIntelPresetChange = (nextPreset: TechIntelPreset) => {
    const nextPrefs = nextPrefsForPreset(nextPreset);
    setIntelPrefs(nextPrefs);
    saveTechIntelPrefs(nextPrefs);
    void loadTechIntel(nextPrefs);
  };

  const handleIntelSortChange = (column: TechIntelSortBy) => {
    const nextPrefs = nextSortPrefsForColumn(intelPrefs, column);
    setIntelPrefs(nextPrefs);
    saveTechIntelPrefs(nextPrefs);
    void loadTechIntel(nextPrefs);
  };

  const loadCustomerNews = async () => {
    setNewsLoading(true);
    try {
      const newsRes: any = await api.get("/customers/news?days=90&limit=30");
      setCustomerNews(Array.isArray(newsRes?.items) ? newsRes.items : []);
    } catch {
      // 独立加载失败不阻断首页主数据
    } finally {
      setNewsLoading(false);
    }
  };

  const handleOpenSubscriptions = async () => {
    setSubscriptionsOpen(true);
    setSubscriptionsLoading(true);
    try {
      const res: any = await api.get("/tech-intel/subscriptions");
      setSubscriptions(Array.isArray(res?.items) ? res.items : []);
      setSourceHealth(Array.isArray(res?.sourceHealth) ? res.sourceHealth : []);
    } catch {
      setSubscriptions([]);
      setSourceHealth([]);
    } finally {
      setSubscriptionsLoading(false);
    }
  };

  const handleReviewSubscription = async (id: number, action: "confirm" | "block" | "enable") => {
    await api.patch(`/tech-intel/subscriptions/${id}`, { action });
    const res: any = await api.get("/tech-intel/subscriptions");
    setSubscriptions(Array.isArray(res?.items) ? res.items : []);
    await loadTechIntel();
  };

  const handleAddSubscription = async (payload: { displayName: string; category: string }) => {
    await api.post("/tech-intel/subscriptions", payload);
    const res: any = await api.get("/tech-intel/subscriptions");
    setSubscriptions(Array.isArray(res?.items) ? res.items : []);
    await loadTechIntel();
  };

  const handleRefreshTechIntel = async () => {
    if (techIntelRefreshing) return;
    setTechIntelRefreshing(true);
    try {
      await api.post("/tech-intel/refresh", {});
      await loadTechIntel();
    } catch (err: any) {
      setError(err?.message || "刷新产品与漏洞情报失败");
    } finally {
      setTechIntelRefreshing(false);
    }
  };

  const handleSwitchFeedMode = (next: "intel" | "news") => {
    setFeedMode(next);
    if (next === "intel" && techIntel.length === 0 && !techIntelLoading) {
      void loadTechIntel();
    } else if (next === "news" && customerNews.length === 0 && !newsLoading) {
      void loadCustomerNews();
    }
  };

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      setLoading(true);
      setError("");
      try {
        const [stats, orderRes, customerRes] = await Promise.all([
          api.get(`/service-orders/stats/overview${useOwnScope ? "?mine=1" : ""}`),
          api.get(`/service-orders?pageSize=20&sortBy=createdAt&sortDir=desc${useOwnScope ? "&mine=1" : ""}`),
          api.get("/customers?pageSize=200").catch(() => null),
        ]);
        // 按角色分流加载顶部跑马灯与底部情报/动态源（独立异步，不阻塞主数据）
        if (isEngineerFeedDefault) {
          setTechIntelLoading(true);
          const qs = buildTechIntelQueryParams(intelPrefs, { limit: 40 });
          api.get(`/tech-intel?${qs}`).then((intelRes: any) => {
            if (!cancelled) {
              setTechIntel(Array.isArray(intelRes?.items) ? intelRes.items : []);
              setTechIntelSummary(intelRes?.summary || null);
            }
          }).catch(() => {}).finally(() => { if (!cancelled) setTechIntelLoading(false); });
        } else {
          setNewsLoading(true);
          api.get("/customers/news?days=90&limit=30").then((newsRes: any) => {
            if (!cancelled) setCustomerNews(newsRes?.items || []);
          }).catch(() => {}).finally(() => { if (!cancelled) setNewsLoading(false); });
        }
        if (cancelled) return;
        setSummary(stats?.summary || {});
        setTrend(Array.isArray(stats?.trend) ? stats.trend : []);
        const items = (stats?.recent || orderRes?.items || []) as Order[];
        setOrders(items);
        const rawCustomers = customerRes?.items || customerRes?.data?.items || customerRes?.data || [];
        setReportCustomers((Array.isArray(rawCustomers) ? rawCustomers : []) as CustomerOption[]);
        // 「只看我的客户」：按当前用户的销售身份匹配客户名
        if (user?.role === 'sales' || user?.role === 'sales_supervisor') {
          const myName = String(user?.realName || user?.real_name || user?.username || '');
          setMyCustomerNames(new Set(
            (Array.isArray(rawCustomers) ? rawCustomers : [])
              .filter((c: any) => String(c.salesperson || '').trim() === myName)
              .map((c: any) => String(c.name || ''))
          ));
        }
        setMapPoints(
          (Array.isArray(rawCustomers) ? rawCustomers : [])
            .map((c: any) => ({
              id: c.id,
              name: c.name || c.customerName || t.unnamed,
              lng: Number(c.longitude ?? c.lng ?? c.lon),
              lat: Number(c.latitude ?? c.lat),
              annualServices: c.annualServices ?? c.serviceOrderCount ?? c.orderCount ?? c.useCount ?? 0,
              address: c.address,
              contact: c.contactPerson || c.contact,
              phone: c.contactPhone || c.phone,
            }))
            .filter((p: any) => Number.isFinite(p.lng) && Number.isFinite(p.lat) && p.lng !== 0 && p.lat !== 0)
        );
      } catch (e: any) {
        if (!cancelled) setError(e?.message || t.errors.loadFailed);
      } finally {
        if (!cancelled) setLoading(false);
      }
    };
    load();
    return () => { cancelled = true; };
  }, [t.errors.loadFailed, useOwnScope, isEngineerFeedDefault]);

  useEffect(() => {
    if (!canUseWorkSummary) return;
    Promise.all([
      canSelectReportEngineer ? api.get("/users/engineers").catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      canSelectReportSalesperson ? api.get("/users/salespeople").catch(() => ({ items: [] })) : Promise.resolve({ items: [] }),
      api.get("/customers?pageSize=200").catch(() => ({ items: [] })),
    ]).then(([engineerData, salespersonData, customerData]) => {
      setReportEngineers((engineerData?.items || []) as EngineerOption[]);
      setReportSalespeople((salespersonData?.items || []) as SalespersonOption[]);
      setReportCustomers((customerData?.items || []) as CustomerOption[]);
    }).catch(() => undefined);
  }, [canSelectReportEngineer, canSelectReportSalesperson, canUseWorkSummary]);

  const orderTrend = trend.map((point) => Number(point.total) || 0);
  const todayTrendCount = trend.length ? Number(trend[trend.length - 1]?.total) || 0 : null;
  const previousTrendDays = trend.slice(0, -1).map((point) => Number(point.total) || 0);
  const avgPreviousTrend = previousTrendDays.length
    ? previousTrendDays.reduce((sum, value) => sum + value, 0) / previousTrendDays.length
    : 0;
  const todayDelta = todayTrendCount !== null && avgPreviousTrend > 0
    ? (todayTrendCount - avgPreviousTrend) / avgPreviousTrend
    : null;
  const stats = [
    { key: "today", title: t.stats.todayTotal, value: summary.todayTotal ?? 0, icon: Wrench, color: "text-purple-600", bg: "bg-purple-50", delta: todayDelta, spark: null as number[] | null },
    { key: "month", title: t.stats.monthTotal, value: summary.monthTotal ?? 0, icon: BarChart3, color: "text-blue-600", bg: "bg-blue-50", delta: null as number | null, spark: orderTrend.length ? orderTrend : null },
    { key: "customers", title: t.stats.monthCustomers, value: summary.monthCustomers ?? 0, icon: Users, color: "text-emerald-600", bg: "bg-emerald-50", delta: null as number | null, spark: null as number[] | null },
    { key: "visits", title: t.stats.monthEngineerVisits, value: summary.monthEngineerVisits ?? 0, icon: TrendingUp, color: "text-orange-600", bg: "bg-orange-50", delta: null as number | null, spark: null as number[] | null },
  ];
  const displayWorkSummary = normalizeWorkSummaryForDisplay(workSummary?.summary);

  const recentOrders = orders.slice(0, 7).map((o) => {
    const status = getWorkflowStatus(o);
    const customerName = typeof o.customer === "string" ? o.customer : o.customer?.name || o.customerName;
    return {
      key: String(o.id),
      source: o,
      id: displayOrderId(o),
      customer: shortCompanyName(customerName, t.recent.unnamedCustomer),
      status,
      statusLabel: normalizeStatus(status, t.status),
      title: orderMainContent(o, t.recent.serviceRecord),
      engineer: o.engineerName || t.recent.unnamedEngineer,
      date: o.createdAt ? o.createdAt.split(" ")[0] : "",
    };
  });

  function submitSearch() {
    const keyword = searchQuery.trim();
    if (!keyword) return;
    navigate(
      useOwnScope
        ? `/service-report?keyword=${encodeURIComponent(keyword)}`
        : `/service-orders?keyword=${encodeURIComponent(keyword)}`,
    );
  }

  function openReportDialog() {
    const range = getDefaultReportRange(lang);
    setReportStartDate(range.startDate);
    setReportEndDate(range.endDate);
    setReportHint(range.hint);
    setError("");
    setReportDialogOpen(true);
  }

  async function exportMonthlyReport() {
    if (exporting) return;
    if (!reportStartDate || !reportEndDate) return;
    if (reportStartDate > reportEndDate) {
      setError(t.reportDialog.invalidRange);
      return;
    }
    setExporting(true);
    setError("");
    setSummaryProgress({ stage: "query", progress: 2, message: t.reportDialog.progress.query });
    try {
      const params = new URLSearchParams({
        startDate: reportStartDate,
        endDate: reportEndDate,
        engineerId: useOwnScope ? "all" : reportEngineerId,
        includeWorkSummary: "1",
      });
      if (useOwnScope) params.set("mine", "1");
      if (canSelectReportSalesperson && reportSalesperson !== "all") params.set("salesperson", reportSalesperson);
      if (reportCustomerId !== "all") params.set("customerId", reportCustomerId);
      const data = await fetchSummaryStream(`/service-orders/timesheet/monthly?${params.toString()}`, setSummaryProgress);
      const rangeLabel = data?.label || `${reportStartDate} 至 ${reportEndDate}`;
      setWorkSummary((data?.workSummary || null) as WorkSummaryResponse | null);
      setWorkSummaryRange(rangeLabel);
      saveReportRange(reportStartDate, reportEndDate);
      setReportDialogOpen(false);
    } catch (e) {
      setError(e instanceof Error ? e.message : t.errors.loadFailed);
    } finally {
      setExporting(false);
      setSummaryProgress(null);
    }
  }

  async function openOrderPreview(order: Order) {
    if (!order?.id) return;
    setPreviewOrder(order);
    setPreviewError("");
    setPreviewLoading(true);
    try {
      const data = await api.get(`/service-orders/${order.id}${useOwnScope ? "?mine=1" : ""}`);
      setPreviewOrder((data?.item || data) as Order);
    } catch (e) {
      setPreviewError(e instanceof Error ? e.message : t.recent.previewFailed);
    } finally {
      setPreviewLoading(false);
    }
  }

  function closeOrderPreview() {
    setPreviewOrder(null);
    setPreviewError("");
    setPreviewLoading(false);
  }

  function openFullOrder() {
    if (!previewOrder?.id) return;
    const keyword = (
      previewOrder.orderNo
      || previewOrder.displayId
      || previewOrder.customerName
      || previewOrder.issueDescription
      || String(previewOrder.id)
    );
    closeOrderPreview();
    navigate(
      useOwnScope
        ? `/service-report/${previewOrder.id}`
        : `/service-orders?keyword=${encodeURIComponent(keyword)}`,
    );
  }

  return (
    <div className="mx-auto max-w-[1600px] space-y-3 p-3 sm:space-y-4 sm:p-6 lg:space-y-6">
      <div className="flex flex-col justify-between gap-2.5 md:flex-row md:items-center md:gap-3">
        <div className="flex min-w-0 items-center justify-between gap-2">
          <div className="min-w-0">
            <h1 className="text-xl font-semibold sm:text-3xl">{t.title}</h1>
            <p className="mt-1 hidden text-sm text-muted-foreground sm:block sm:text-base">{t.subtitle}</p>
          </div>
          {canUseWorkSummary && (
            <Button
              size="sm"
              className="h-8 shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs md:hidden"
              onClick={openReportDialog}
              disabled={exporting}
            >
              {exporting ? <span className="btn-loader" aria-hidden="true" /> : <Sparkles className="h-3.5 w-3.5" />}
              {t.exportReport}
            </Button>
          )}
        </div>
        <div className="flex w-full flex-nowrap items-center gap-2 md:w-auto">
          <div className="relative min-w-0 flex-1 md:w-48 md:flex-none lg:w-52 xl:w-64">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              className="h-9 w-full bg-card pl-9 text-sm md:h-10"
              placeholder={t.searchPlaceholder}
              aria-label={t.searchPlaceholder}
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submitSearch();
              }}
            />
          </div>
          <Button className="h-9 shrink-0 whitespace-nowrap px-3 text-xs sm:text-sm md:h-10 md:px-4" variant="outline" onClick={submitSearch} disabled={!searchQuery.trim()}>
            <Search className="mr-1.5 h-3.5 w-3.5 md:mr-2 md:h-4 md:w-4" />
            搜索
          </Button>
          {canUseWorkSummary && (
            <Button className="hidden h-10 shrink-0 whitespace-nowrap md:inline-flex" onClick={openReportDialog} disabled={exporting}>
              {exporting ? <span className="btn-loader mr-2" aria-hidden="true" /> : <Sparkles className="mr-2 h-4 w-4" />}
              {t.exportReport}
            </Button>
          )}
        </div>
      </div>

      <ErrorToast message={error} />

      {/* 顶部跑马灯按角色分流：工程师看产品与漏洞情报，销售/非工程师看客户动态 */}
      {feedMode === "intel" ? (
        <TechIntelMarquee
          items={techIntel}
          summary={techIntelSummary}
          onSelect={setSelectedIntel}
          onScrollToList={() => newsCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
          canSwitchFeed={canSwitchIntelFeed}
          onSwitchToNews={() => handleSwitchFeedMode("news")}
        />
      ) : customerNews.length > 0 ? (
        <div className="news-marquee flex h-9 items-center gap-1.5 rounded-xl border border-border/80 bg-card px-2 shadow-xs sm:h-10 sm:gap-2 sm:px-3">
          <span className="inline-flex shrink-0 items-center gap-1 rounded-md bg-primary-soft px-1.5 py-0.5 text-[11px] font-medium text-primary sm:gap-1.5 sm:px-2 sm:py-1 sm:text-xs">
            <Radio className="h-3 w-3 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
            <span className="hidden sm:inline">客户动态</span>
            <span className="sm:hidden">动态</span>
          </span>
          <span className="h-3.5 w-px shrink-0 bg-border sm:h-4" aria-hidden="true" />
          <div className="news-marquee-mask flex min-w-0 flex-1 items-center overflow-hidden">
            <div
              className="news-marquee-track flex shrink-0 items-center whitespace-nowrap"
              style={{ "--marquee-duration": `${Math.max(60, customerNews.length * 14)}s` } as CSSProperties}
            >
              {[...customerNews, ...customerNews].map((item, index) => (
                <span key={`${item.id}-${index}`} className="inline-flex shrink-0 items-center">
                  <button
                    type="button"
                    disabled={!item.url}
                    onClick={() => item.url && window.open(item.url, "_blank", "noopener,noreferrer")}
                    className="group inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-xs transition-colors hover:bg-muted/60 disabled:cursor-default"
                    title={item.title}
                  >
                    <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground/80">
                      {item.customerNames || item.customerName}
                    </span>
                    <span className="max-w-[180px] truncate text-foreground transition-colors group-hover:text-primary sm:max-w-[340px]">
                      {item.title}
                    </span>
                    {item.publishedAt ? (
                      <span className="tabular-nums text-muted-foreground">{formatDate(item.publishedAt)}</span>
                    ) : null}
                  </button>
                  <span className="mx-3 select-none text-border" aria-hidden="true">·</span>
                </span>
              ))}
            </div>
          </div>
          {canSwitchIntelFeed ? (
            <button
              type="button"
              onClick={() => handleSwitchFeedMode("intel")}
              className="hidden shrink-0 items-center rounded-md border border-border/80 bg-muted/50 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-primary md:inline-flex"
              title="预览工程师视角的漏洞与产品情报"
            >
              切漏洞情报
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => newsCardRef.current?.scrollIntoView({ behavior: "smooth", block: "start" })}
            className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-primary sm:px-2"
            title="跳转到下方完整客户动态"
          >
            <span className="hidden sm:inline">查看全部</span>
            <span className="sm:hidden">全部</span>
            <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
          </button>
        </div>
      ) : null}

      <div className="grid grid-cols-2 gap-2 sm:gap-3 md:grid-cols-2 lg:grid-cols-4 lg:gap-6">
        {stats.map((stat, statIndex) => {
          const Icon = stat.icon;
          return (
            <Card key={stat.title} className="gap-1.5 overflow-hidden border-none shadow-sm ring-1 ring-border sm:gap-4 lg:gap-6">
              <CardHeader className="flex flex-row items-center justify-between gap-1 px-2.5 pb-0 pt-2.5 sm:px-4 sm:pb-1 sm:pt-3">
                <CardTitle className="truncate text-xs font-medium text-muted-foreground sm:text-sm" title={stat.title}>
                  {stat.title}
                </CardTitle>
                <div className={`shrink-0 rounded-md p-1 sm:rounded-lg sm:p-1.5 ${stat.bg}`}>
                  <Icon className={`h-3.5 w-3.5 sm:h-4 sm:w-4 ${stat.color}`} />
                </div>
              </CardHeader>
              <CardContent className="px-2.5 pb-2.5 [&:last-child]:pb-2.5 sm:px-4 sm:pb-3 sm:[&:last-child]:pb-3">
                <div className="flex items-end justify-between gap-2">
                  <div className="text-xl font-bold leading-none sm:text-2xl tabular-nums">
                    {loading ? (
                      <Skeleton className="h-7 w-14 sm:h-8 sm:w-16" />
                    ) : (
                      <span
                        className="stat-value-enter inline-block"
                        style={{ animationDelay: `${Math.min(statIndex * 120, 480)}ms` }}
                      >
                        {formatCount(stat.value)}
                      </span>
                    )}
                  </div>
                  {!loading && stat.spark ? (
                    <Sparkline data={stat.spark} className={`h-5 w-14 shrink-0 sm:hidden ${stat.color}`} />
                  ) : null}
                </div>
                {loading ? null : stat.spark ? (
                  <div className="mt-1">
                    <Sparkline data={stat.spark} className={`hidden h-6 w-full sm:block ${stat.color}`} />
                    <p className="mt-1 truncate text-[11px] text-muted-foreground sm:text-xs">{t.stats.trend14}</p>
                  </div>
                ) : stat.key === "today" ? (
                  // 今日为 0 时不显示 -100% 红箭头（刺眼且无信息量），改中性文案
                  todayTrendCount === 0 ? (
                    <p className="mt-1 truncate text-[11px] text-muted-foreground sm:text-xs">{t.stats.noToday}</p>
                  ) : stat.delta !== null && stat.delta !== undefined ? (
                    <p className="mt-1 flex items-center gap-1 truncate text-[11px] sm:text-xs">
                      {stat.delta >= 0 ? (
                        <TrendingUp className="h-3 w-3 shrink-0 text-emerald-600 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      ) : (
                        <TrendingDown className="h-3 w-3 shrink-0 text-red-500 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
                      )}
                      <span className={stat.delta >= 0 ? "font-medium text-emerald-600" : "font-medium text-red-500"}>
                        {stat.delta >= 0 ? "+" : ""}{Math.round(stat.delta * 100)}%
                      </span>
                      <span className="truncate text-muted-foreground">{t.stats.vsAvg}</span>
                    </p>
                  ) : null
                ) : null}
              </CardContent>
            </Card>
          );
        })}
      </div>

      {canUseWorkSummary && workSummary && (
        <Card className="gap-3 border-purple-100 bg-purple-50/40 sm:gap-6">
          <CardHeader className="px-3.5 pt-3.5 sm:px-6 sm:pt-6">
            <div className="flex items-start justify-between gap-2 md:items-center">
              <div className="min-w-0">
                <CardTitle className="text-base sm:text-lg">{t.reportDialog.title}</CardTitle>
                <CardDescription className="mt-0.5 truncate text-xs sm:text-sm">
                  {workSummaryRange || "—"}
                  {workSummary.available && (workSummary.provider || workSummary.usage?.model)
                    ? ` · ${[workSummary.provider, workSummary.usage?.model].filter(Boolean).join(" / ")}`
                    : ""}
                </CardDescription>
              </div>
              <Button className="h-8 shrink-0 whitespace-nowrap px-2.5 text-xs sm:h-9 sm:px-3 sm:text-sm" variant="outline" size="sm" onClick={openReportDialog} disabled={exporting}>
                {exporting ? <span className="btn-loader mr-1.5" aria-hidden="true" /> : null}
                {t.reportDialog.regenerate}
              </Button>
            </div>
          </CardHeader>
          <CardContent className="space-y-3.5 px-3.5 text-sm [&:last-child]:pb-3.5 sm:space-y-5 sm:px-6 sm:[&:last-child]:pb-6">
            {!workSummary.available || !displayWorkSummary ? (
              <div className="rounded-lg border bg-popover px-4 py-3 text-muted-foreground">
                {workSummary.reason || (lang === "zh-TW" ? "AI 營運總結暫不可用" : "AI 运营总结暂不可用")}
              </div>
            ) : (
              displayWorkSummary.reportFormat === "engineer" ? (
                <>
                  <section>
                    <div className="mb-2 font-medium">{lang === "zh-TW" ? "本期工作概況" : "本期工作概况"}</div>
                    <p className="rounded-md border bg-popover px-4 py-3 leading-7">
                      {textValue(displayWorkSummary.executiveSummary, lang === "zh-TW" ? "記錄未體現足夠的可總結內容。" : "记录未体现足够的可总结内容。")}
                    </p>
                  </section>
                  {engineerCustomerReports(displayWorkSummary.customerReports).length > 0 && (
                    <section>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "客戶工作情況" : "客户工作情况"}</div>
                      <div className="divide-y rounded-md border bg-popover">
                        {engineerCustomerReports(displayWorkSummary.customerReports).map((item, index) => (
                          <div key={`${item.customerName}-${index}`} className="px-4 py-3">
                            <div className="font-medium">{item.customerName || (lang === "zh-TW" ? "未命名客戶" : "未命名客户")}</div>
                            <p className="mt-1 whitespace-pre-wrap leading-7 text-muted-foreground">{item.report || "—"}</p>
                          </div>
                        ))}
                      </div>
                    </section>
                  )}
                  {displayWorkSummary.internalWork && (
                    <section>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "內部工作" : "内部工作"}</div>
                      <p className="whitespace-pre-wrap leading-7 text-muted-foreground">{displayWorkSummary.internalWork}</p>
                    </section>
                  )}
                  {summaryList(displayWorkSummary.coordinationNeeds).length > 0 && (
                    <section>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "需要協調的事項" : "需要协调的事项"}</div>
                      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                        {summaryList(displayWorkSummary.coordinationNeeds).map((item, index) => <li key={index}>{item}</li>)}
                      </ul>
                    </section>
                  )}
                  {displayWorkSummary.nextPlan && (
                    <section>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "下一步計劃" : "下一步计划"}</div>
                      <p className="whitespace-pre-wrap leading-7 text-muted-foreground">{displayWorkSummary.nextPlan}</p>
                    </section>
                  )}
                  {displayWorkSummary.coverageNotes && (
                    <div className="text-xs text-muted-foreground">{displayWorkSummary.coverageNotes}</div>
                  )}
                </>
              ) : (
                <>
                  <p className="rounded-lg border bg-popover px-4 py-3 leading-7">
                    {textValue(displayWorkSummary.executiveSummary, lang === "zh-TW" ? "記錄未體現足夠的可總結內容。" : "记录未体现足够的可总结内容。")}
                  </p>
                  {summaryThemes(displayWorkSummary.keyThemes).length > 0 && (
                    <div>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "重點主題" : "重点主题"}</div>
                      <div className="grid gap-3 md:grid-cols-2">
                        {summaryThemes(displayWorkSummary.keyThemes).map((item, index) => (
                          <div key={`${item.theme}-${index}`} className="rounded-lg border bg-popover p-3">
                            <div className="font-medium">{item.theme || (lang === "zh-TW" ? "未命名主題" : "未命名主题")}</div>
                            <div className="mt-1 text-muted-foreground leading-6">
                              {item.evidenceCount ? `${item.evidenceCount} ${lang === "zh-TW" ? "條相關記錄" : "条相关记录"}：` : ""}{item.details || "—"}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                  {summaryList(displayWorkSummary.customerImpact).length > 0 && (
                    <div>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "客戶影響" : "客户影响"}</div>
                      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                        {summaryList(displayWorkSummary.customerImpact).map((item, index) => <li key={index}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                  {summaryList(displayWorkSummary.riskSignals).length > 0 && (
                    <div>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "風險信號" : "风险信号"}</div>
                      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                        {summaryList(displayWorkSummary.riskSignals).map((item, index) => <li key={index}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                  {summaryList(displayWorkSummary.followUpRecommendations).length > 0 && (
                    <div>
                      <div className="mb-2 font-medium">{lang === "zh-TW" ? "後續建議" : "后续建议"}</div>
                      <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
                        {summaryList(displayWorkSummary.followUpRecommendations).map((item, index) => <li key={index}>{item}</li>)}
                      </ul>
                    </div>
                  )}
                  {displayWorkSummary.coverageNotes && (
                    <div className="text-xs text-muted-foreground">{displayWorkSummary.coverageNotes}</div>
                  )}
                </>
              )
            )}
          </CardContent>
        </Card>
      )}


      <div className="grid grid-cols-1 items-start gap-3 sm:gap-4 lg:grid-cols-12 lg:gap-6">
        <section className="order-2 lg:order-1 lg:col-span-7 xl:col-span-8">
          <div className="mb-2 px-0.5 sm:mb-4 sm:px-1">
            <h2 className="text-base font-semibold sm:text-xl">{t.map.title}</h2>
          </div>
          <Amap
            center={{ lng: 120.71518, lat: 31.31962, name: "苏州办事处" }}
            points={mapPoints}
            zoom={7}
            height={isCompactViewport ? 240 : 440}
            fitView={false}
            fullscreenable
            fullscreenStats={[
              { label: t.stats.todayTotal, value: summary.todayTotal ?? 0 },
              { label: t.stats.monthTotal, value: summary.monthTotal ?? 0, tone: "accent" },
              { label: t.stats.monthCustomers, value: summary.monthCustomers ?? 0, tone: "green" },
              { label: t.stats.monthEngineerVisits, value: summary.monthEngineerVisits ?? 0, tone: "red" },
            ]}
          />
        </section>

        <section className="order-1 lg:order-2 lg:col-span-5 xl:col-span-4">
          <div className="mb-2 flex items-center justify-between gap-2 px-0.5 sm:mb-4 sm:px-1">
            <h2 className="text-base font-semibold sm:text-xl">{t.recent.title}</h2>
            <button
              type="button"
              className="inline-flex shrink-0 items-center gap-1 text-xs font-medium text-primary transition-colors hover:underline sm:text-sm"
              onClick={() => navigate(useOwnScope ? "/service-report" : "/service-orders")}
            >
              {t.recent.viewAll}
              <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>
          <Card className="flex h-auto flex-col gap-0 overflow-hidden border-none shadow-sm ring-1 ring-border lg:h-[440px]">
            <CardContent className="min-h-0 flex-1 p-1 [&:last-child]:pb-1 sm:p-2 sm:[&:last-child]:pb-2 lg:overflow-y-auto">
              {loading ? (
                <div className="divide-y divide-border/60">
                  {Array.from({ length: 6 }).map((_, i) => (
                    <div key={`recent-skeleton-${i}`} className="space-y-1.5 px-2.5 py-2 sm:py-2.5">
                      <div className="flex items-center justify-between gap-2">
                        <Skeleton className="h-4 w-36" />
                        <Skeleton className="h-4 w-14" />
                      </div>
                      <div className="flex items-center justify-between gap-2">
                        <Skeleton className="h-3.5 w-44" />
                        <Skeleton className="h-3.5 w-16" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : recentOrders.length === 0 ? (
                <EmptyState title={t.recent.empty} />
              ) : (
                <div className="divide-y divide-border/60">
                  {recentOrders.map((order) => (
                    <div
                      key={order.key}
                      role="button"
                      tabIndex={0}
                      className="group cursor-pointer rounded-lg px-2.5 py-2 transition-colors hover:bg-muted/50 active:bg-muted/70 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30 sm:py-2.5"
                      onClick={() => openOrderPreview(order.source)}
                      onKeyDown={(event) => {
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          openOrderPreview(order.source);
                        }
                      }}
                    >
                      <div className="flex min-w-0 items-center justify-between gap-2">
                        <div className="flex min-w-0 items-baseline gap-1.5">
                          <span
                            className="min-w-0 truncate text-sm font-semibold text-foreground transition-colors group-hover:text-primary"
                            title={order.customer}
                          >
                            {order.customer}
                          </span>
                          <span className="shrink-0 text-xs text-muted-foreground/60" aria-hidden="true">·</span>
                          <span className="shrink-0 truncate text-xs text-muted-foreground" title={order.engineer}>
                            {order.engineer}
                          </span>
                        </div>
                        <span className="shrink-0">{statusIndicatorOf(order.status, order.statusLabel)}</span>
                      </div>
                      <div className="mt-0.5 flex min-w-0 items-center justify-between gap-3 sm:mt-1">
                        <p className="min-w-0 flex-1 truncate text-xs leading-5 text-muted-foreground" title={order.title}>
                          {order.title}
                        </p>
                        <span className="shrink-0 whitespace-nowrap text-xs tabular-nums text-muted-foreground/80">
                          {order.date}
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </CardContent>
          </Card>
        </section>
      </div>

      {/* 底部动态/情报区：工程师看「产品与漏洞情报」，销售/非工程师看「客户动态」 */}
      {feedMode === "intel" ? (
        <div ref={newsCardRef} className="scroll-mt-4">
          <TechIntelCard
            items={techIntel}
            summary={techIntelSummary}
            loading={techIntelLoading}
            refreshing={techIntelRefreshing}
            isCompactViewport={isCompactViewport}
            canRefresh={canRefreshTechIntel}
            canSwitchFeed={canSwitchIntelFeed}
            preset={intelPrefs.preset}
            sortBy={intelPrefs.sortBy}
            sortDir={intelPrefs.sortDir}
            onPresetChange={handleIntelPresetChange}
            onSortChange={handleIntelSortChange}
            onViewAll={() => navigate("/tech-intel")}
            onSelect={setSelectedIntel}
            onRefresh={handleRefreshTechIntel}
            onOpenSubscriptions={handleOpenSubscriptions}
            onSwitchToNews={() => handleSwitchFeedMode("news")}
          />
        </div>
      ) : customerNews.length > 0 && (() => {
        const filteredNews = newsOnlyMine
          ? customerNews.filter((item) => {
              const names = String(item.customerNames || item.customerName || "").split("、");
              return names.some((n) => myCustomerNames.has(n));
            })
          : customerNews;
        const visibleNews = isCompactViewport && !newsExpanded ? filteredNews.slice(0, 5) : filteredNews;
        const hiddenNewsCount = filteredNews.length - visibleNews.length;
        return (
        <div ref={newsCardRef} className="scroll-mt-4">
        <Card className="gap-3 sm:gap-6">
          <CardHeader className="px-3.5 pb-0 pt-3.5 sm:px-6 sm:pb-3 sm:pt-6">
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <CardTitle className="text-base sm:text-lg">客户动态</CardTitle>
                <CardDescription className="text-xs sm:text-sm">近 3 个月客户相关新闻与公告</CardDescription>
              </div>
              <div className="flex items-center gap-1.5">
                {canSwitchIntelFeed ? (
                  <Button variant="outline" size="sm" className="h-8 text-xs" onClick={() => handleSwitchFeedMode("intel")}>
                    切至漏洞情报
                  </Button>
                ) : null}
                {(user?.role === 'sales' || user?.role === 'sales_supervisor') && myCustomerNames.size > 0 ? (
                  <button
                    type="button"
                    onClick={() => setNewsOnlyMine(!newsOnlyMine)}
                    className={`inline-flex shrink-0 items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                      newsOnlyMine ? 'bg-primary text-white' : 'bg-muted text-muted-foreground hover:bg-muted/80'
                    }`}
                  >
                    {newsOnlyMine ? '✓ 只看我的客户' : '只看我的客户'}
                  </button>
                ) : null}
              </div>
            </div>
          </CardHeader>
          <CardContent className="px-3 pb-3 [&:last-child]:pb-3 sm:px-6 sm:pb-4 sm:[&:last-child]:pb-4">
            <div className="space-y-2 sm:max-h-[340px] sm:space-y-2.5 sm:overflow-y-auto sm:pr-1">
              {visibleNews.map((item) => {
                // 3 天内的新闻标 NEW
                const isNew = item.publishedAt && (Date.now() - new Date(String(item.publishedAt).replace(' ', 'T')).getTime()) < 3 * 24 * 3600 * 1000
                return (
                <div key={item.id} className="flex items-start gap-2.5 rounded-lg border bg-popover px-2.5 py-2 text-sm sm:gap-3 sm:px-3 sm:py-2.5">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 sm:gap-2">
                      {isNew ? <span className="shrink-0 rounded bg-red-100 px-1.5 py-0.5 text-[10px] font-bold text-red-700">NEW</span> : null}
                      <span
                        className={`max-w-[170px] truncate rounded px-1.5 py-0.5 text-[10px] font-medium sm:max-w-none ${item.customerLevel === 'vip' ? 'bg-warning-soft text-warning-text' : 'bg-muted text-muted-foreground'}`}
                        title={item.customerNames || item.customerName}
                      >
                        {item.customerNames || item.customerName}
                      </span>
                      <span className="shrink-0 text-[11px] text-muted-foreground sm:text-xs">{item.sourceName || item.source}</span>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground sm:text-xs">{item.publishedAt ? formatDate(item.publishedAt) : ''}</span>
                    </div>
                    {item.url ? (
                      <a href={item.url} target="_blank" rel="noopener noreferrer" className="mt-1 block line-clamp-2 text-[13px] font-medium leading-snug text-foreground hover:text-primary hover:underline sm:truncate sm:text-sm">
                        {item.title}
                      </a>
                    ) : (
                      <div className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-foreground sm:truncate sm:text-sm">{item.title}</div>
                    )}
                    {item.summary ? <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">{item.summary}</div> : null}
                  </div>
                </div>
                )
              })}
            </div>
            {isCompactViewport && filteredNews.length > 5 && (
              <button
                type="button"
                onClick={() => setNewsExpanded((prev) => !prev)}
                className="mt-2.5 flex w-full items-center justify-center gap-1 rounded-lg border border-border/80 bg-muted/40 py-2 text-xs font-medium text-muted-foreground transition-colors active:bg-muted"
              >
                {newsExpanded ? "收起动态" : `展开其余 ${hiddenNewsCount} 条动态`}
                <ChevronDown className={`h-3.5 w-3.5 transition-transform ${newsExpanded ? "rotate-180" : ""}`} />
              </button>
            )}
          </CardContent>
        </Card>
        </div>
        );
      })()}

      <DetailDrawer open={Boolean(previewOrder)} onOpenChange={(open) => { if (!open) closeOrderPreview(); }}>
        <DetailDrawerContent size="md">
          {previewOrder ? (() => {
            const status = getWorkflowStatus(previewOrder);
            const statusLabel = previewOrder.displayStatus || normalizeStatus(status, t.status);
            const typeLabel = t.type[previewOrder.serviceType as keyof typeof t.type] || previewOrder.serviceType || "-";
            const serviceTime = reportServiceTime(previewOrder);
            const workContent = reportWorkContent(previewOrder);
            const displayWorkContent = previewOrder.serviceMode === "office"
              ? workContent
              : samePreviewText(previewOrder.issueDescription, workContent) ? "" : workContent;
            const previewIsOnsite = !previewOrder.serviceMode || previewOrder.serviceMode === "onsite";
            const previewIsOffice = previewOrder.serviceMode === "office";
            const resultText = resultLabel(previewOrder.report?.result, t.detail);
            const signatureText = previewIsOnsite
              ? previewOrder.report?.customerSignatureFileId
                ? t.detail.signatureHistory
                : previewOrder.report?.customerSignature
                  ? t.detail.signatureOnsite
                  : ""
              : "";
            const partText = partsSummary(previewOrder, t.detail);
            const fileText = filesSummary(previewOrder, t.detail);
            const phoneHref = buildTelHref(previewOrder.contactPhone);
            const mapHref = buildAmapSearchUrl(previewOrder.customerAddress, previewOrder.customerName);
            const hasResult = Boolean(resultText || previewOrder.report?.resultDescription || (previewIsOnsite && (previewOrder.report?.customerConfirmName || previewOrder.report?.customerName || signatureText)));
            const hasDeviceMeta = Boolean(previewOrder.deviceModel || previewOrder.devicePn || previewOrder.deviceSerialNo || previewOrder.deviceRemark);
            return (
              <>
                <DetailDrawerHeader>
                  <div className="flex flex-wrap items-center gap-2">
                    <DetailDrawerTitle className="font-mono tracking-tight">
                      {displayOrderId(previewOrder)}
                    </DetailDrawerTitle>
                    {statusIndicatorOf(status, statusLabel)}
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                    {typeIndicatorOf(previewOrder.serviceType, typeLabel)}
                  </div>
                  <DetailDrawerDescription className="line-clamp-2">
                    {[textValue(previewOrder.customerName), previewSummary(previewOrder)].filter((v) => !isEmptyDetailValue(v)).join(" · ")}
                  </DetailDrawerDescription>
                </DetailDrawerHeader>

                <DetailDrawerBody>
                  {(previewLoading || previewError) ? (
                    <div className="space-y-2 px-4 py-3 md:px-6">
                      {previewLoading ? (
                        <div className="space-y-2">
                          <Skeleton className="h-4 w-1/3" />
                          <Skeleton className="h-4 w-2/3" />
                        </div>
                      ) : null}
                      {previewError ? (
                        <div className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                          {previewError}
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  <DetailDrawerSection title="基本信息" tinted>
                    <DetailDrawerGrid cols={2}>
                      <DetailDrawerField label={t.detail.customerName} value={previewOrder.customerName} fullWidth={!previewOrder.contactName && !previewOrder.contactPhone} />
                      <DetailDrawerField label={t.detail.engineer} value={engineerText(previewOrder, "")} />
                      {previewOrder.erpCalNbr ? <DetailDrawerField label="ERP报修单号" value={previewOrder.erpCalNbr} tabular /> : null}
                      <DetailDrawerField label={t.detail.contactName} value={previewOrder.contactName} />
                      {!isEmptyDetailValue(previewOrder.contactPhone) ? (
                        <DetailDrawerField
                          label={t.detail.contactPhone}
                          value={
                            phoneHref ? (
                              <a href={phoneHref} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                                <Phone className="h-3.5 w-3.5 shrink-0" />
                                <span className="tabular-nums">{previewOrder.contactPhone}</span>
                              </a>
                            ) : previewOrder.contactPhone
                          }
                        />
                      ) : null}
                      <DetailDrawerField label={t.detail.deviceName} value={previewOrder.deviceName} />
                      <DetailDrawerField label={t.detail.salesperson} value={previewOrder.timesheetSalesperson} />
                      {!isEmptyDetailValue(previewOrder.customerAddress) ? (
                        <DetailDrawerField
                          label={t.detail.customerAddress}
                          fullWidth
                          value={
                            mapHref ? (
                              <a href={mapHref} target="_blank" rel="noopener noreferrer" className="group inline-flex items-start gap-1.5 text-foreground hover:text-primary">
                                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                                <span className="underline-offset-4 group-hover:underline">{previewOrder.customerAddress}</span>
                                <Navigation className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground group-hover:text-primary" />
                              </a>
                            ) : previewOrder.customerAddress
                          }
                        />
                      ) : null}
                    </DetailDrawerGrid>
                  </DetailDrawerSection>

                  {(!isEmptyDetailValue(previewOrder.issueDescription) || displayWorkContent) ? (
                    <DetailDrawerSection title={previewIsOffice ? "工作内容" : "服务与处理内容"}>
                      <div className="space-y-4">
                        {!isEmptyDetailValue(previewOrder.issueDescription) ? (
                          <div>
                            <div className="mb-1.5 text-xs font-medium text-muted-foreground">{issuePreviewLabel(previewOrder, t.detail)}</div>
                            <div className="border-l-2 border-primary/35 pl-3 text-sm leading-6 text-foreground">
                              <MarkdownContent content={String(previewOrder.issueDescription || "")} />
                            </div>
                          </div>
                        ) : null}
                        {displayWorkContent ? (
                          <div>
                            <div className="mb-1.5 text-xs font-medium text-muted-foreground">{workContentPreviewLabel(previewOrder, t.detail)}</div>
                            <div className="border-l-2 border-border pl-3 text-sm leading-6 text-foreground">
                              <MarkdownContent content={displayWorkContent} />
                            </div>
                          </div>
                        ) : null}
                      </div>
                    </DetailDrawerSection>
                  ) : null}

                  {hasResult ? (
                    <DetailDrawerSection title={previewIsOnsite ? "处理结果与确认" : "处理结果"} tinted>
                      <DetailDrawerGrid cols={2}>
                        <DetailDrawerField label={t.detail.result} value={resultText} />
                        {previewIsOnsite ? <DetailDrawerField label={t.detail.signature} value={signatureText} /> : null}
                        {previewIsOnsite ? <DetailDrawerField label={t.detail.customerConfirm} value={previewOrder.report?.customerConfirmName || previewOrder.report?.customerName} /> : null}
                        <DetailDrawerField label={t.detail.resultDescription} value={previewOrder.report?.resultDescription} fullWidth />
                      </DetailDrawerGrid>
                    </DetailDrawerSection>
                  ) : null}

                  {(hasDeviceMeta || partText || fileText) ? (
                    <DetailDrawerSection title="设备与附件">
                      <div className="space-y-3">
                        {hasDeviceMeta ? (
                          <DetailDrawerGrid cols={3}>
                            <DetailDrawerField label={t.detail.deviceModel} value={previewOrder.deviceModel} />
                            <DetailDrawerField label={t.detail.devicePn} value={previewOrder.devicePn} tabular />
                            <DetailDrawerField label={t.detail.deviceSerialNo} value={previewOrder.deviceSerialNo} tabular />
                            <DetailDrawerField label={t.detail.deviceRemark} value={previewOrder.deviceRemark} fullWidth />
                          </DetailDrawerGrid>
                        ) : null}
                        {partText ? (
                          <div>
                            <div className="mb-1 text-xs font-medium text-muted-foreground">{t.detail.partsBlock}</div>
                            <div className="border-l-2 border-border pl-3 text-sm leading-6"><MarkdownContent content={partText} /></div>
                          </div>
                        ) : null}
                        {fileText ? (
                          <div>
                            <div className="mb-1 text-xs font-medium text-muted-foreground">{t.detail.attachmentsBlock}</div>
                            <div className="border-l-2 border-border pl-3 text-sm leading-6"><MarkdownContent content={fileText} /></div>
                          </div>
                        ) : null}
                      </div>
                    </DetailDrawerSection>
                  ) : null}

                  <DetailDrawerSection title="时间记录" tinted>
                    <DetailDrawerGrid cols={2}>
                      <DetailDrawerField label={t.detail.serviceTime} value={serviceTime} tabular fullWidth />
                      <DetailDrawerField label={t.detail.createdAt} value={formatDateTime(previewOrder.createdAt)} tabular />
                      <DetailDrawerField label={t.detail.submittedAt} value={formatDateTime(previewOrder.submittedAt)} tabular />
                      <DetailDrawerField label={t.detail.updatedAt} value={formatDateTime(previewOrder.updatedAt)} tabular />
                    </DetailDrawerGrid>
                  </DetailDrawerSection>
                </DetailDrawerBody>

                <DetailDrawerFooter>
                  <Button variant="outline" onClick={closeOrderPreview}>
                    {t.recent.close}
                  </Button>
                  <Button onClick={openFullOrder} disabled={!previewOrder?.id}>
                    <ArrowRight className="mr-1.5 h-4 w-4" />
                    {t.recent.openFull}
                  </Button>
                </DetailDrawerFooter>
              </>
            );
          })() : null}
        </DetailDrawerContent>
      </DetailDrawer>

      <Dialog open={reportDialogOpen} onOpenChange={setReportDialogOpen}>
        <DialogContent className="sm:max-w-[720px]">
          <DialogHeader className="text-left">
            <DialogTitle>{t.reportDialog.title}</DialogTitle>
            <DialogDescription>{t.reportDialog.description}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4 py-2">
            {reportHint && (
              <div className="rounded-lg border bg-muted/40 px-3 py-2 text-sm text-muted-foreground">
                {reportHint}
              </div>
            )}
            <div className="space-y-2 text-sm font-medium">
              <span>{t.reportDialog.startDate} ~ {t.reportDialog.endDate}</span>
              <DateRangePicker
                start={reportStartDate}
                end={reportEndDate}
                onChange={(s2, e2) => { setReportStartDate(s2); setReportEndDate(e2); }}
                placeholder={`${t.reportDialog.startDate} ~ ${t.reportDialog.endDate}`}
                ariaLabel={`${t.reportDialog.startDate} / ${t.reportDialog.endDate}`}
              />
            </div>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {canSelectReportSalesperson && (
                <label className="space-y-2 text-sm font-medium">
                  <span>{t.reportDialog.salesperson}</span>
                  <Select value={reportSalesperson} onValueChange={setReportSalesperson}>
                    <SelectTrigger>
                      <SelectValue placeholder={t.reportDialog.allSalespeople} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t.reportDialog.allSalespeople}</SelectItem>
                      <SelectItem value="__unassigned">{t.reportDialog.unassignedSalesperson}</SelectItem>
                      {reportSalespeople.map((sales) => {
                        const name = (sales.realName || sales.username || "").trim();
                        if (!name) return null;
                        return (
                          <SelectItem key={sales.id} value={name}>
                            {name}
                          </SelectItem>
                        );
                      })}
                    </SelectContent>
                  </Select>
                </label>
              )}
              {canSelectReportEngineer && (
                <label className="space-y-2 text-sm font-medium">
                  <span>{t.reportDialog.engineer}</span>
                  <Select value={reportEngineerId} onValueChange={setReportEngineerId}>
                    <SelectTrigger>
                      <SelectValue placeholder={t.reportDialog.allEngineers} />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value="all">{t.reportDialog.allEngineers}</SelectItem>
                      {reportEngineers.map((engineer) => (
                        <SelectItem key={engineer.id} value={String(engineer.id)}>
                          {engineer.realName || engineer.username || `#${engineer.id}`}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                </label>
              )}
              <label className="space-y-2 text-sm font-medium">
                <span>{t.reportDialog.customer}</span>
                <Select value={reportCustomerId} onValueChange={setReportCustomerId}>
                  <SelectTrigger>
                    <SelectValue placeholder={t.reportDialog.allCustomers} />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="all">{t.reportDialog.allCustomers}</SelectItem>
                    {reportCustomers.map((customer) => (
                      <SelectItem key={customer.id} value={String(customer.id)}>
                        {customer.name || `#${customer.id}`}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </label>
            </div>
          </div>
          {summaryProgress ? (
            <ProgressPanel
              progress={summaryProgress}
              title={t.reportDialog.progressTitle}
              animated={summaryProgress.stage === "ai"}
              creep={{ from: 35, to: 89, perSecond: 0.8 }}
              hints={[...t.reportDialog.progress.aiHints]}
            />
          ) : null}
          <DialogFooter className="flex-row justify-end gap-2">
            <Button variant="outline" onClick={() => setReportDialogOpen(false)} disabled={exporting}>
              {t.reportDialog.cancel}
            </Button>
            <Button onClick={exportMonthlyReport} disabled={exporting || !reportStartDate || !reportEndDate}>
              {exporting ? <span className="btn-loader mr-2" aria-hidden="true" /> : <Sparkles className="mr-2 h-4 w-4" />}
              {t.reportDialog.submit}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <TechIntelDetailDrawer
        item={selectedIntel}
        onClose={() => setSelectedIntel(null)}
      />
      <TechIntelSubscriptionsDrawer
        open={subscriptionsOpen}
        onClose={() => setSubscriptionsOpen(false)}
        subscriptions={subscriptions}
        sourceHealth={sourceHealth}
        loading={subscriptionsLoading}
        canManage={canManageTechIntelSubscriptions}
        onReview={handleReviewSubscription}
        onAdd={handleAddSubscription}
      />
    </div>
  );
}
