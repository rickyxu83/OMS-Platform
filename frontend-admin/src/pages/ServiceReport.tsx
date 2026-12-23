import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type DragEvent } from "react";
import { createPortal } from "react-dom";
import { useLocation, useNavigate, useParams, useSearchParams } from "react-router-dom";
import {
  ArrowLeft,
  Archive,
  Bold,
  BookOpen,
  Braces,
  Building2,
  Camera,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CheckCircle,
  CircleCheck,
  CircleCheckBig,
  CircleDot,
  CircleSlash,
  CircleX,
  ClipboardCheck,
  Clock,
  Clock3,
  Code2,
  Copy,
  ClipboardPenLine,
  Download,
  FileText,
  HardDrive,
  Heading2,
  History,
  Hourglass,
  Link,
  List,
  ListOrdered,
  MapPin,
  MonitorCog,
  MoreHorizontal,
  Navigation,
  Package,
  Paperclip,
  PenLine,
  PenTool,
  Pencil,
  Phone,
  Plus,
  QrCode,
  Radio,
  RotateCcw,
  Save,
  Search,
  Send,
  Settings,
  Share2,
  Trash2,
  Upload,
  User,
  Users,
  Wrench,
  X,
  type LucideIcon,
} from "lucide-react";
import QRCode from "qrcode";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import {
  DetailDrawer,
  DetailDrawerAside,
  DetailDrawerContent,
  DetailDrawerDescription,
  DetailDrawerField,
  DetailDrawerFooter,
  DetailDrawerGrid,
  DetailDrawerHeader,
  DetailDrawerMain,
  DetailDrawerSection,
  DetailDrawerSplit,
  DetailDrawerTitle,
} from "@/components/ui/detail-drawer";
import { buildAmapSearchUrl, buildTelHref, formatDurationSummary, isEmptyDetailValue } from "@/lib/detail-links";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorToast } from "@/components/ErrorToast";
import { indicatorSpan } from "@/components/StatusIndicator";
import { ResponsiveCard, ResponsiveList } from "@/components/ResponsiveList";
import { PdfPreview } from "@/components/PdfPreview";
import { OfficePreviewContent } from "@/components/OfficePreviewContent";
import { MarkdownPreviewContent } from "@/components/MarkdownPreviewContent";
import { useAuth } from "@/contexts/AuthContext";
import { useLanguage, type AppLang } from "@/contexts/LanguageContext";
import { MarkdownContent } from "@/lib/markdown";
import { remoteCategoryLabel, serviceItemLabels, serviceItemsLabel } from "@/lib/service-items";
import { matchesSearchText, normalizeSearchText } from "@/lib/text-i18n";
import { api } from "@/services/api";
import { Skeleton } from "@/components/Skeleton";
import type {
  AttachmentPurpose, BadgeVariant, CreateDraftItem, CustomerContact, CustomerOption,
  CustomerSignatureMode, CustomerSignatureRequest, CustomerSignatureRequestInfo, DeviceOption,
  EngineerOption, GeoCandidate, InstallDeviceDraft, InstallDeviceInputMode, InstalledDevice,
  ModelSuggestion, ModelSuggestionValueMode, OperationOption, OrderFile, ReportForm,
  ServiceMode, ServiceModuleId, ServiceModuleOption, ServiceOrder, ServiceOrderDeletePreview,
  ServicePart, ServicePartDraft, ServiceReport as ServiceReportModel, TargetDeviceDraft, MarkdownAction,
} from "./service-report/types";
import {
  ATTACHMENT_PURPOSES, COMPRESSIBLE_IMAGE_EXTENSIONS, COMPRESSIBLE_IMAGE_MIME_TYPES,
  FORM_SKIN, IMAGE_COMPRESSION_MAX_EDGE, IMAGE_COMPRESSION_QUALITY,
  INSPECTION_DOCUMENT_ACCEPT, INSPECTION_DOCUMENT_EXTENSIONS, MARKDOWN_TOOLS, MAX_FILE_SIZE,
  MODE_OPTIONS, OFFICE_SERVICE_MODULE_OPTIONS, ONSITE_SERVICE_MODULE_OPTIONS,
  PART_ACTION_OPTIONS, PRIORITY_OPTIONS, REMOTE_SERVICE_MODULE_OPTIONS,
  RESULT_OPTIONS, SERVICE_TYPE_OPTIONS,
} from "./service-report/constants";
import {
  allowedServiceModules, attachmentFileExtension, attachmentPreviewKind, buildDeleteConfirmationMessage,
  canCancelServiceOrder, canDeleteServiceOrder, canExportServiceRecord, candidateCoordinates,
  compactDraftLabel, compressAttachmentImages, compressImageFile, compressedImageName, contactKey,
  contactsForCustomer, coordinateLabel, defaultForm, defaultServiceModules, deletePreviewDeviceLabel, deletePreviewFileLabel,
  deletePreviewInstalledDeviceLabel, deletePreviewPartActionLabel, deriveModulesFromLegacyForm,
  derivePrimaryServiceType, deriveRemoteTimesheetCategory, deviceLabel, deviceMatchesKeyword, deviceMeta,
  deviceSearchText, deviceSelectLabel, displayText, downloadBlob, emptyInstallDevice, emptyPart,
  emptyTargetDevice, fileExtension, formatDateRange, formatDateTime, formatFileSize, geoCandidateMeta,
  inputNow, inputToday, installDeviceDraftId, installDeviceHasContent,
  installDeviceTitle, isCompressibleImage, isDispatchOrder, isFilledServiceOrder, isServiceModuleId,
  loadImageFile, mergeAttachmentFiles, normalizeDeviceSearchText, normalizeInstallDeviceDraft,
  normalizeLoadedForm, normalizeMode, normalizeResult, normalizeServiceModules, normalizeTargetDeviceDraft,
  numberOrNull, optionLabel, optionText, orderMatchesKeyword,
  orderStatusLabel, partActionFor, payloadFromOrder, previewBlob, reportIssuePreviewLabel,
  reportOrderDisplayId, reportOrderEngineerText, reportOrderMainContent, reportOrderPreviewSummary,
  reportOrderServiceTime, reportWorkContentPreviewLabel, safeFilenamePart, samePreviewText,
  serviceCategoryText, serviceModuleLabel, servicePartHasContent,
  serviceRecordFileName, splitInputDateTime, submitDateTime, targetDeviceDraftId, targetDeviceHasContent,
  targetDeviceTitle, toInputDateTime, uniqueServiceModules, validateFiles,
} from "./service-report/utils";
import {
  DateTimeFieldControl, DenseField, Field, FieldClearButton, FullscreenSignatureDialog, InlineError, MarkdownTextarea,
  NativeTimeInput, ReportPreviewBlock, ReportPreviewField, ReportSection, SignaturePad,
  hasPreviewValue, markdownReplacement,
} from "./service-report/components";
import { CustomerIndexSuggestions } from "@/components/CustomerIndexSuggestions";
import {
  customerMatches, customerMeta, customerInitial, customerName, customerSortKey,
  groupCustomersByInitial, mergeCustomers,
} from "@/lib/customer-index";

// —— 工单处理风格扩散：状态/模式 徽章 → 图标+文字（去 Badge 大色块）——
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
const MODE_INDICATOR: Record<string, { icon: LucideIcon; color: string }> = {
  onsite: { icon: Wrench, color: "text-sky-600" },
  remote: { icon: Radio, color: "text-purple-600" },
  office: { icon: Building2, color: "text-indigo-600" },
};
const INDICATOR_FALLBACK = { icon: Send, color: "text-slate-400" };

// 服务事项/类型图标（与工单处理 TYPE_INDICATOR 同语义色）
const TYPE_INDICATOR: Record<string, { icon: LucideIcon; color: string }> = {
  install: { icon: HardDrive, color: "text-sky-600" },
  repair: { icon: Wrench, color: "text-amber-600" },
  maintain: { icon: Settings, color: "text-teal-600" },
  inspect: { icon: ClipboardCheck, color: "text-indigo-600" },
  training: { icon: BookOpen, color: "text-purple-600" },
  remote: { icon: Radio, color: "text-purple-600" },
  other: { icon: MoreHorizontal, color: "text-slate-400" },
};

/** 预览头部服务事项标签 → 图标：关键词优先（模块标签如“备件更换”），兜底 serviceType */
function serviceItemIndicator(label: string, serviceType?: string): { icon: LucideIcon; color: string } {
  if (label.includes("安装")) return TYPE_INDICATOR.install;
  if (label.includes("巡检")) return TYPE_INDICATOR.inspect;
  if (label.includes("备件")) return { icon: Package, color: "text-amber-600" };
  if (label.includes("故障") || label.includes("排查")) return TYPE_INDICATOR.repair;
  if (label.includes("远程")) return TYPE_INDICATOR.remote;
  if (label.includes("内勤") || label.includes("方案") || label.includes("资料")) return { icon: FileText, color: "text-indigo-600" };
  return TYPE_INDICATOR[serviceType || ""] || TYPE_INDICATOR.other;
}
function ReportSlidingTabs({
  activeTab,
  recordsCount,
  dispatchCount,
  onSelect,
}: {
  activeTab: "records" | "dispatch";
  recordsCount: number;
  dispatchCount: number;
  onSelect: (tab: "records" | "dispatch") => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const [barStyle, setBarStyle] = useState<{ left: number; width: number }>({ left: 0, width: 0 });

  useLayoutEffect(() => {
    const syncBar = () => {
      const activeEl = listRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!activeEl) return;
      setBarStyle({ left: activeEl.offsetLeft, width: activeEl.offsetWidth });
    };
    syncBar();
    window.addEventListener("resize", syncBar);
    return () => window.removeEventListener("resize", syncBar);
  }, [activeTab, recordsCount, dispatchCount]);

  const items = [
    { key: "records", label: "服务记录", count: recordsCount, Icon: ClipboardCheck },
    { key: "dispatch", label: "派单待处理", count: dispatchCount, Icon: ClipboardPenLine },
  ] as const;

  return (
    <div
      ref={listRef}
      className="relative -mx-3 flex items-end gap-1 overflow-x-auto border-b border-border px-3 sm:mx-0 sm:px-1"
      role="tablist"
      aria-label="工单分类"
    >
      {items.map(({ key, label, count, Icon }) => {
        const active = activeTab === key;
        return (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={active}
            className={`relative flex items-center gap-1.5 px-2.5 pb-2 pt-1 text-[13px] font-medium transition-colors sm:gap-2 sm:px-4 sm:pb-2.5 sm:pt-3 sm:text-sm ${
              active
                ? "text-primary"
                : "text-muted-foreground hover:bg-accent/50 hover:text-foreground"
            }`}
            onClick={() => onSelect(key)}
          >
            <Icon className="hidden h-4 w-4 sm:block" />
            <span className="whitespace-nowrap">{label}</span>
            <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
              active ? "bg-primary-soft text-primary" : "bg-muted text-muted-foreground"
            }`}>{count}</span>
          </button>
        );
      })}
      {barStyle.width > 0 ? (
        <span
          aria-hidden="true"
          className="oms-tab-indicator"
          style={{ width: `${barStyle.width}px`, transform: `translateX(${barStyle.left}px)` }}
        />
      ) : null}
    </div>
  );
}

function statusPillTone(color: string): string {
  if (color.includes("emerald")) return "oms-status-pill--emerald";
  if (color.includes("sky")) return "oms-status-pill--sky";
  if (color.includes("indigo")) return "oms-status-pill--indigo";
  if (color.includes("amber")) return "oms-status-pill--amber";
  if (color.includes("rose")) return "oms-status-pill--rose";
  return "oms-status-pill--slate";
}
function statusIndicator(status: string, label: string) {
  const conf = STATUS_INDICATOR[status] || INDICATOR_FALLBACK;
  return (
    <span className={`oms-status-pill ${statusPillTone(conf.color)}`}>
      {indicatorSpan(conf.icon, conf.color, label)}
    </span>
  );
}
function modeIndicator(mode: string, label: string) {
  const conf = MODE_INDICATOR[mode];
  const dotClass = mode === "onsite"
    ? "oms-mode-dot--onsite"
    : mode === "remote"
      ? "oms-mode-dot--remote"
      : mode === "office"
        ? "oms-mode-dot--office"
        : "";
  if (!conf) return <span className="text-xs text-muted-foreground">{label}</span>;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground">
      {dotClass ? <span className={`oms-mode-dot ${dotClass}`} aria-hidden="true" /> : null}
      <span>{label}</span>
    </span>
  );
}

/** 列表日期筛选：取工单代表日期（服务开始 ｜ 出发 ｜ 创建），返回 YYYY-MM-DD */
function orderFilterDate(order: ServiceOrder) {
  const raw = order.report?.actualStartAt || order.report?.departureAt || order.createdAt || "";
  return String(raw).replace("T", " ").slice(0, 10);
}
/** 草稿代表日期（服务开始 ｜ 出发 ｜ 草稿更新时间） */
function draftFilterDate(payload: ReportForm, fallback?: string) {
  const raw = payload.actualStartAt || payload.departureAt || fallback || "";
  return String(raw).replace("T", " ").slice(0, 10);
}
function dateInRange(date: string, start: string, end: string) {
  if (!start && !end) return true;
  if (!date) return false;
  if (start && date < start) return false;
  if (end && date > end) return false;
  return true;
}

/** 时间段悬浮卡（现场：出发/到达/完成/返回；远程/内勤：开始/完成） */
function ServiceTimeHoverCard({ serviceMode, departureAt, arriveAt, leaveAt, returnAt }: {
  serviceMode?: string | null;
  departureAt?: string | null;
  arriveAt?: string | null;
  leaveAt?: string | null;
  returnAt?: string | null;
}) {
  const isOnsite = !serviceMode || serviceMode === "onsite";
  const segments = (isOnsite
    ? [
        { key: "departure", label: "出发", at: departureAt, dot: "bg-sky-100 text-sky-700" },
        { key: "arrive", label: "到达", at: arriveAt, dot: "bg-emerald-100 text-emerald-700" },
        { key: "leave", label: "完成", at: leaveAt, dot: "bg-amber-100 text-amber-700" },
        { key: "return", label: "返回", at: returnAt, dot: "bg-muted text-muted-foreground" },
      ]
    : [
        { key: "arrive", label: "开始", at: arriveAt, dot: "bg-emerald-100 text-emerald-700" },
        { key: "leave", label: "完成", at: leaveAt, dot: "bg-amber-100 text-amber-700" },
      ]
  ).filter((seg) => seg.at);
  if (!segments.length) return null;
  return (
    <div className="pointer-events-none absolute left-0 top-full z-50 mt-1 hidden min-w-[190px] rounded-lg border border-border bg-popover text-popover-foreground p-2.5 text-xs shadow-lg group-hover:block">
      {segments.map((seg, i, arr) => (
        <div key={seg.key}>
          <div className="flex items-center gap-1.5 text-muted-foreground">
            <span className={`inline-flex h-4 w-4 items-center justify-center rounded-full ${seg.dot}`}><CircleDot className="h-2.5 w-2.5" /></span>
            {seg.label} <span className="font-medium text-foreground">{formatDateTime(seg.at)}</span>
          </div>
          {i < arr.length - 1 ? <div className="my-1 ml-2 h-3 border-l border-dashed border-slate-300" /> : null}
        </div>
      ))}
    </div>
  );
}



export function ServiceReport() {
  const { id } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { user } = useAuth();
  const { lang } = useLanguage();
  const isNewRoute = location.pathname.endsWith("/new");
  const isFormRoute = isNewRoute || Boolean(id);
  const routeMode = normalizeMode(searchParams.get("mode"));
  const routeShouldLoadDraft = searchParams.get("draft") === "1";
  const routeDraftKey = String(searchParams.get("draftKey") || searchParams.get("draftId") || "").trim();
  const routeKeyword = normalizeSearchText(searchParams.get("keyword") || "");
  const [orders, setOrders] = useState<ServiceOrder[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [recentCustomers, setRecentCustomers] = useState<CustomerOption[]>([]);
  const [engineers, setEngineers] = useState<EngineerOption[]>([]);
  const [currentOrder, setCurrentOrder] = useState<ServiceOrder | null>(null);
  const [previewOrder, setPreviewOrder] = useState<ServiceOrder | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState("");
  const [attachmentPreviewFile, setAttachmentPreviewFile] = useState<OrderFile | null>(null);
  const [attachmentPreviewFiles, setAttachmentPreviewFiles] = useState<OrderFile[]>([]);
  const [attachmentPreviewUrl, setAttachmentPreviewUrl] = useState("");
  const [attachmentPreviewPdfData, setAttachmentPreviewPdfData] = useState<Uint8Array | null>(null);
const [attachmentPreviewOffice, setAttachmentPreviewOffice] = useState<{ blob: Blob; kind: "docx" | "xlsx" } | null>(null);
  const [attachmentPreviewText, setAttachmentPreviewText] = useState("");
  const [attachmentPreviewLoading, setAttachmentPreviewLoading] = useState(false);
  const [attachmentPreviewError, setAttachmentPreviewError] = useState("");
  const [attachmentThumbnailUrls, setAttachmentThumbnailUrls] = useState<Record<string, string>>({});
  const attachmentPreviewUrlRef = useRef("");
  const attachmentThumbnailUrlsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    let cancelled = false;
    const photoFiles = (previewOrder?.files || []).filter((file) => file.purpose === "site_photo");
    setAttachmentThumbnailUrls({});
    attachmentThumbnailUrlsRef.current = {};
    if (!photoFiles.length) return undefined;

    void Promise.all(photoFiles.map(async (file) => {
      try {
        const blob = await api.download(`/files/${file.id}?mine=1`);
        if (attachmentPreviewKind(file, blob) !== "image") return null;
        return [String(file.id), URL.createObjectURL(blob)] as const;
      } catch {
        return null;
      }
    })).then((entries) => {
      if (cancelled) {
        entries.forEach((entry) => { if (entry) URL.revokeObjectURL(entry[1]); });
        return;
      }
      const urls = Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => Boolean(entry)));
      attachmentThumbnailUrlsRef.current = urls;
      setAttachmentThumbnailUrls(urls);
    });

    return () => {
      cancelled = true;
      Object.values(attachmentThumbnailUrlsRef.current).forEach((url) => URL.revokeObjectURL(url));
      attachmentThumbnailUrlsRef.current = {};
      setAttachmentThumbnailUrls({});
    };
  }, [previewOrder]);
  const [form, setForm] = useState<ReportForm>(() => defaultForm(routeMode));
  const [createDrafts, setCreateDrafts] = useState<CreateDraftItem[]>([]);
  const [currentCreateDraftKey, setCurrentCreateDraftKey] = useState("");
  const [editDraftLoaded, setEditDraftLoaded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [formLoading, setFormLoading] = useState(false);
  // 右侧目录指示点：当前分区高亮（IntersectionObserver 跟踪,表单渲染完成后激活）
  const [activeFormSection, setActiveFormSection] = useState("customer");

  useEffect(() => {
    if (formLoading || isFormRoute === false) return;
    // 滚动位置计算（捕获监听容器滚动）：取'上边距 ≤ 视口40% 线'的最后一项为当前分区。
    // IntersectionObserver 在嵌套滚动容器 + 视口中部窄带的几何判定不可靠（滚到底不带触发），改位置判断更稳。
    // 末尾元素（提交栏）滚动到底时仍停在视口下部,永远滚不过 40% 线——必须把签名区
    // 纳入计算:滚到底时最后一个'顶边滚过 60% 线'的是签名区,它将映射到'保存提交'点亮
    const KEYS = ["customer", "module", "work", "attachment", "signoff", "submit"] as const;
    const compute = () => {
      const probe = window.innerHeight * 0.6;
      let current: string = KEYS[0];
      for (const key of KEYS) {
        const el = key === "submit" ? document.getElementById("report-submit-actions") : document.getElementById(`report-section-${key}`);
        if (el && el.getBoundingClientRect().top <= probe) current = key;
      }
      setActiveFormSection(current);
    };
    compute();
    // scroll 不冒泡：用捕获阶段监听以覆盖滚动容器（mobile-admin-content）内的滚动
    window.addEventListener("scroll", compute, { passive: true, capture: true });
    return () => window.removeEventListener("scroll", compute, { capture: true });
  }, [formLoading, isFormRoute]);
  // 列表页筛选：草稿默认折叠 + 全文搜索 + 服务日期范围（与工单处理页一致的筛选行）
  // 当前列表 tab（草稿/派单待处理/已填写）,持久化到 localStorage 刷新保持（默认派单待处理）
  const [reportTab, setReportTab] = useState<"records" | "dispatch">(() => {
    const saved = localStorage.getItem("sr:reportTab");
    // 草稿已并入'服务记录'（草稿=未提交的服务记录,置顶红标）;默认服务记录
    return saved === "dispatch" ? "dispatch" : "records";
  });
  // 无限下拉：分页游标（ref 避免滚动闭包读到过期值）
  const ordersPageRef = useRef(1);
  const ordersTotalRef = useRef(0);
  const loadingMoreRef = useRef(false);
  const [searchQuery, setSearchQuery] = useState(searchParams.get("keyword") || "");
  const [startDate, setStartDate] = useState(searchParams.get("startDate") || "");
  const [endDate, setEndDate] = useState(searchParams.get("endDate") || "");

  // 列表筛选：URL → 本地状态（浏览器前进/后退或外部带参跳转时同步）
  useEffect(() => {
    setSearchQuery(searchParams.get("keyword") || "");
    setStartDate(searchParams.get("startDate") || "");
    setEndDate(searchParams.get("endDate") || "");
  }, [searchParams]);

  // 列表筛选：搜索词防抖 300ms 写回 URL（routeKeyword 驱动实际过滤）
  useEffect(() => {
    const timer = window.setTimeout(() => {
      const keyword = searchQuery.trim();
      setSearchParams((prev) => {
        if ((prev.get("keyword") || "") === keyword) return prev;
        const next = new URLSearchParams(prev);
        if (keyword) next.set("keyword", keyword); else next.delete("keyword");
        return next;
      }, { replace: true });
    }, 300);
    return () => window.clearTimeout(timer);
  }, [searchQuery, setSearchParams]);

  // 列表筛选：日期范围写回 URL
  useEffect(() => {
    setSearchParams((prev) => {
      const prevStart = prev.get("startDate") || "";
      const prevEnd = prev.get("endDate") || "";
      if (prevStart === startDate && prevEnd === endDate) return prev;
      const next = new URLSearchParams(prev);
      if (startDate) next.set("startDate", startDate); else next.delete("startDate");
      if (endDate) next.set("endDate", endDate); else next.delete("endDate");
      return next;
    }, { replace: true });
  }, [startDate, endDate, setSearchParams]);
  const [formHeaderVisible, setFormHeaderVisible] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  // 新建路径下已成功创建的工单 id:建单成功但后续步骤(附件/签署)失败时,
  // 重试改走更新路径,避免重复建单
  const createdOrderIdRef = useRef("");
  const [draftSavedAt, setDraftSavedAt] = useState("");
  const [inspectionFiles, setInspectionFiles] = useState<File[]>([]);
  const [supportConfigFiles, setSupportConfigFiles] = useState<File[]>([]);
  const [sitePhotoFiles, setSitePhotoFiles] = useState<File[]>([]);
  const [screenshotLogFiles, setScreenshotLogFiles] = useState<File[]>([]);
  const [officeDocumentFiles, setOfficeDocumentFiles] = useState<File[]>([]);
  const [draggingAttachmentPurpose, setDraggingAttachmentPurpose] = useState<AttachmentPurpose | null>(null);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const [downloadingFileId, setDownloadingFileId] = useState<string | number | null>(null);
  const [exportingOrderId, setExportingOrderId] = useState<string | number | null>(null);
  const [deletingOrderId, setDeletingOrderId] = useState<string | number | null>(null);
  const [deletingDraft, setDeletingDraft] = useState(false);
  const [customerDevices, setCustomerDevices] = useState<DeviceOption[]>([]);
  const [loadingCustomerDevices, setLoadingCustomerDevices] = useState(false);
  const [customerOptionsOpen, setCustomerOptionsOpen] = useState(false);
  const [targetDeviceOpenId, setTargetDeviceOpenId] = useState<string | null>(null);
  // 备件行「关联设备」可输入过滤的浮层（2026-11-12 佬裁决：设备多时纯下拉不便）
  const [partDeviceOpenIndex, setPartDeviceOpenIndex] = useState<number | null>(null);
  const [partDeviceFilter, setPartDeviceFilter] = useState("");
  const [installTargetOpenId, setInstallTargetOpenId] = useState<string | null>(null);
  const [installModelSuggestionDeviceId, setInstallModelSuggestionDeviceId] = useState<string | null>(null);
  const [installModelSuggestions, setInstallModelSuggestions] = useState<ModelSuggestion[]>([]);
  const [installModelLoading, setInstallModelLoading] = useState(false);
  const [modelSuggestionInputId, setModelSuggestionInputId] = useState<string | null>(null);
  const [modelCatalogSuggestions, setModelCatalogSuggestions] = useState<ModelSuggestion[]>([]);
  const [modelCatalogLoading, setModelCatalogLoading] = useState(false);
  const [customerSearching, setCustomerSearching] = useState(false);
  const [geoCandidates, setGeoCandidates] = useState<GeoCandidate[]>([]);
  const [geoLoading, setGeoLoading] = useState(false);
  const [contactOptionsOpen, setContactOptionsOpen] = useState(false);
  const [engineerPanelOpen, setEngineerPanelOpen] = useState(false);
  const [loadingLatestSignature, setLoadingLatestSignature] = useState(false);
  const [signatureShareOpen, setSignatureShareOpen] = useState(false);
  const [signatureFullscreenOpen, setSignatureFullscreenOpen] = useState(false);
  const [signatureRequest, setSignatureRequest] = useState<CustomerSignatureRequestInfo | null>(null);
  const [signatureRequestOrderId, setSignatureRequestOrderId] = useState<string | number | null>(null);
  const [signatureRecipientEmail, setSignatureRecipientEmail] = useState("");
  const [signatureRequestLoading, setSignatureRequestLoading] = useState(false);
  const [signatureShareError, setSignatureShareError] = useState("");
  const [signatureShareNotice, setSignatureShareNotice] = useState("");
  const [signatureQrCodeUrl, setSignatureQrCodeUrl] = useState("");
  const customerSearchTimerRef = useRef<number | null>(null);
  const customerSearchRequestRef = useRef(0);
  const installModelSearchTimerRef = useRef<number | null>(null);
  const installModelSearchRequestRef = useRef(0);
  const modelCatalogSearchTimerRef = useRef<number | null>(null);
  const modelCatalogSearchRequestRef = useRef(0);
  const formScrollTopRef = useRef(0);

  useEffect(() => {
    if (!isFormRoute || typeof window === "undefined") {
      setFormHeaderVisible(true);
      return;
    }

    const scrollContainer = document.querySelector<HTMLElement>(".mobile-admin-content");
    if (!scrollContainer) return;
    const media = window.matchMedia("(max-width: 639px)");

    const handleScroll = () => {
      if (!media.matches) {
        setFormHeaderVisible(true);
        return;
      }

      const currentTop = scrollContainer.scrollTop;
      const delta = currentTop - formScrollTopRef.current;
      formScrollTopRef.current = currentTop;

      if (currentTop < 24 || delta < -8) {
        setFormHeaderVisible(true);
        return;
      }
      if (delta > 8 && currentTop > 72) {
        setFormHeaderVisible(false);
      }
    };

    setFormHeaderVisible(true);
    formScrollTopRef.current = scrollContainer.scrollTop;
    scrollContainer.addEventListener("scroll", handleScroll, { passive: true });
    return () => scrollContainer.removeEventListener("scroll", handleScroll);
  }, [isFormRoute, location.pathname]);

  const isOnsite = form.serviceMode === "onsite";
  const isRemote = form.serviceMode === "remote";
  const isOffice = form.serviceMode === "office";
  const signatureRequestUrl = signatureRequest?.signUrl || "";
  const electronicSignatureSelected = isOnsite && form.customerSignatureMode === "electronic";
  const selectedServiceModules = useMemo(() => normalizeServiceModules(form, form.serviceMode), [form]);
  const hasServiceModule = (module: ServiceModuleId) => selectedServiceModules.includes(module);
  const isInstall = isOnsite && hasServiceModule("install");
  const isInspection = isOnsite && (hasServiceModule("inspect") || currentOrder?.serviceType === "inspect");
  const moduleOptions = isOnsite ? ONSITE_SERVICE_MODULE_OPTIONS : isRemote ? REMOTE_SERVICE_MODULE_OPTIONS : OFFICE_SERVICE_MODULE_OPTIONS;
  const selectedCustomer = useMemo(() => (
    customers.find((customer) => String(customer.id) === form.customerId)
      || customers.find((customer) => customer.name && customer.name === form.customerName)
      || null
  ), [customers, form.customerId, form.customerName]);
  const recentCustomerIds = useMemo(() => new Set(recentCustomers.map((customer) => String(customer.id))), [recentCustomers]);
  const matchingRecentCustomers = useMemo(() => (
    recentCustomers.filter((customer) => customerMatches(customer, form.customerName)).slice(0, 4)
  ), [form.customerName, recentCustomers]);
  const customerGroups = useMemo(() => (
    groupCustomersByInitial(
      customers
        .filter((customer) => !recentCustomerIds.has(String(customer.id)))
        .filter((customer) => customerMatches(customer, form.customerName))
        .slice(0, 160),
      lang,
    )
  ), [customers, form.customerName, lang, recentCustomerIds]);
  const contactOptions = useMemo(() => contactsForCustomer(selectedCustomer), [selectedCustomer]);
  const selectedCustomerDevices = useMemo(() => (
    form.customerId ? customerDevices : []
  ), [customerDevices, form.customerId]);
  const dateRange = useMemo(() => {
    if (startDate && endDate && startDate > endDate) return { start: endDate, end: startDate };
    return { start: startDate, end: endDate };
  }, [startDate, endDate]);
  const filtersActive = Boolean(routeKeyword || dateRange.start || dateRange.end);
  const matchingReportOrders = useMemo(() => (
    orders
      .filter((order) => (order.workflowStatus || order.status || "") !== "cancelled")
      .filter((order) => orderMatchesKeyword(order, routeKeyword))
      .filter((order) => dateInRange(orderFilterDate(order), dateRange.start, dateRange.end))
  ), [orders, routeKeyword, dateRange]);
  // 草稿同样参与全文搜索与日期范围过滤（工程师名需经 engineers 表解析）
  const filteredCreateDrafts = useMemo(() => (
    createDrafts.filter((draftItem) => {
      const payload = draftItem.payload;
      if (!dateInRange(draftFilterDate(payload, draftItem.updatedAt || draftItem.createdAt), dateRange.start, dateRange.end)) return false;
      if (!routeKeyword) return true;
      const mode = normalizeMode(payload.serviceMode);
      const modeLabel = MODE_OPTIONS.find((item) => item.value === mode)?.label || mode;
      const engineerNames = payload.engineerIds?.length
        ? engineers
            .filter((engineer) => payload.engineerIds.includes(String(engineer.id)))
            .map(optionLabel)
            .filter(Boolean)
            .join("、")
        : "";
      return [
        payload.customerName,
        compactDraftLabel(payload),
        serviceItemLabels(payload).join(" "),
        modeLabel,
        engineerNames,
        "草稿",
      ].some((value) => matchesSearchText(value, routeKeyword));
    })
  ), [createDrafts, routeKeyword, dateRange, engineers]);
  // 无限下拉：滚动接近页面底部时加载下一页,直到拉完 total
  const loadMoreOrders = useCallback(async () => {
    if (loadingMoreRef.current) return;
    if (ordersPageRef.current * 100 >= ordersTotalRef.current) return;
    loadingMoreRef.current = true;
    try {
      const nextPage = ordersPageRef.current + 1;
      const data = await api.get(`/service-orders?mine=1&page=${nextPage}&pageSize=100&sortBy=createdAt&sortDir=desc`);
      const items = (data?.items || []) as ServiceOrder[];
      setOrders((prev) => [...prev, ...items]);
      ordersPageRef.current = nextPage;
      ordersTotalRef.current = Number(data?.total || ordersTotalRef.current);
    } catch {
      // 静默失败,滚动再次触底时重试
    } finally {
      loadingMoreRef.current = false;
    }
  }, []);

  useEffect(() => {
    const onScroll = () => {
      if (window.scrollY + window.innerHeight >= document.documentElement.scrollHeight - 400) {
        void loadMoreOrders();
      }
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, [loadMoreOrders]);

  useEffect(() => {
    localStorage.setItem("sr:reportTab", reportTab);
  }, [reportTab]);

  const dispatchOrders = useMemo(() => (
    matchingReportOrders.filter(isDispatchOrder)
  ), [matchingReportOrders]);
  const filledOrders = useMemo(() => (
    matchingReportOrders.filter(isFilledServiceOrder)
  ), [matchingReportOrders]);
  const currentUserId = user?.id ? String(user.id) : "";
  const activePartRows = useMemo(() => form.parts.filter(servicePartHasContent), [form.parts]);
  const replacementParts = useMemo(() => activePartRows.filter((part) => part.actionType === "replacement"), [activePartRows]);
  const installationParts = useMemo(() => activePartRows.filter((part) => part.actionType === "installation"), [activePartRows]);
  const generalParts = useMemo(() => activePartRows.filter((part) => !["replacement", "installation"].includes(part.actionType)), [activePartRows]);
  const isRepairModule = isOnsite && hasServiceModule("repair");
  const isRemoteSupportModule = isRemote && hasServiceModule("repair");
  const hasOfficeMaterialsModule = isOffice && hasServiceModule("office_materials");
  const hasReplacementModule = hasServiceModule("replacement") || replacementParts.length > 0;
  const hasHardwareInstallDetails = isInstall || installationParts.length > 0;
  const showAssetSection = isInstall || isRepairModule || isRemoteSupportModule || hasOfficeMaterialsModule || hasReplacementModule || generalParts.length > 0;
  // 2026-11-06 佬裁决：备件更换模块存在时不显示目标设备卡片——服务对象由备件行关联设备承担
  // （提交时反向联动自动补进目标设备）；不换件的维修/远程/内勤场景仍保留目标设备卡片。
  const showTargetDeviceFields = (isRepairModule || isRemoteSupportModule || hasOfficeMaterialsModule) && !hasReplacementModule;
  const showInlineInstallParts = isInstall;
  const showPartsModule = hasReplacementModule || generalParts.length > 0 || (!showInlineInstallParts && hasHardwareInstallDetails);
  const installDeviceRows = useMemo(() => (
    form.installDevices.length ? form.installDevices : [emptyInstallDevice()]
  ), [form.installDevices]);
  const activeInstallDevices = useMemo(() => form.installDevices.filter(installDeviceHasContent), [form.installDevices]);
  const activeInstallDeviceCount = activeInstallDevices.length;
  const targetDeviceRows = useMemo(() => (
    form.targetDevices.length ? form.targetDevices : [emptyTargetDevice()]
  ), [form.targetDevices]);
  const activeTargetDevices = useMemo(() => form.targetDevices.filter(targetDeviceHasContent), [form.targetDevices]);
  const activeTargetDeviceCount = activeTargetDevices.length;
  const installationPartEntries = useMemo(
    () => form.parts
      .map((part, index) => ({ part, index }))
      .filter(({ part }) => (part.actionType || "general") === "installation"),
    [form.parts],
  );
  const visiblePartEntries = useMemo(
    () => form.parts
      .map((part, index) => ({ part, index }))
      .filter(({ part }) => !(showInlineInstallParts && (part.actionType || "general") === "installation")),
    [form.parts, showInlineInstallParts],
  );
  const detailCounters = [
    replacementParts.length ? `备件更换 ${replacementParts.length}` : "",
    installationParts.length ? `硬件部件安装 ${installationParts.length}` : "",
    generalParts.length ? `部件记录 ${generalParts.length}` : "",
    isInspection ? "巡检文档" : "",
    showTargetDeviceFields && activeTargetDeviceCount ? `目标设备 ${activeTargetDeviceCount}` : "",
    isInstall && activeInstallDeviceCount ? `安装设备 ${activeInstallDeviceCount}` : "",
  ].filter(Boolean);
  const partsModuleTitle = hasReplacementModule && !showInlineInstallParts && hasHardwareInstallDetails ? "备件更换与硬件部件明细" : hasHardwareInstallDetails && !showInlineInstallParts ? "硬件部件安装明细" : "备件更换明细";
  const partsModuleDescription = hasReplacementModule && !showInlineInstallParts && hasHardwareInstallDetails
    ? "记录备件更换、硬件部件安装及相关明细。"
    : hasHardwareInstallDetails && !showInlineInstallParts
      ? "记录 CPU、内存、硬盘、扩展柜、交换机模块等硬件部件安装明细。"
      : "记录故障备件拆下、换上及相关明细。";
  const issueFieldLabel = isOffice ? "内勤工作事项" : "服务需求说明";
  const workContentLabel = isOffice
    ? "工作内容"
    : isOnsite
      ? isRepairModule ? "技术处理记录" : isInspection ? "巡检处理记录" : "现场处理记录"
      : isRemoteSupportModule ? "远程支持记录" : "处理记录";
  const shouldShowAttachments = isInstall || isRepairModule || isRemoteSupportModule || isInspection || hasOfficeMaterialsModule || hasReplacementModule;
  const workSectionStep = 3;
  const attachmentSectionStep = 4;
  const assetSectionStep = 5;
  const signoffSectionStep = 6;
  const visibleAttachmentPurposes: AttachmentPurpose[] = [
    ...((isInstall || isRepairModule || isRemoteSupportModule) ? (["support_config"] as AttachmentPurpose[]) : []),
    ...(isInspection ? (["inspection_document"] as AttachmentPurpose[]) : []),
    ...((isInstall || isInspection || (isOnsite && hasReplacementModule)) ? (["site_photo"] as AttachmentPurpose[]) : []),
    ...((isRepairModule || isRemoteSupportModule || hasReplacementModule) ? (["screenshot_log"] as AttachmentPurpose[]) : []),
    ...(hasOfficeMaterialsModule ? (["office_document"] as AttachmentPurpose[]) : []),
  ];
  const engineerSummary = useMemo(() => {
    const names = engineers
      .filter((engineer) => form.engineerIds.includes(String(engineer.id)) || String(engineer.id) === currentUserId)
      .map(optionLabel);
    if (!names.length && user) names.push(user.realName || user.username || user.name || "当前工程师");
    return [...new Set(names.filter(Boolean))].join("、") || "-";
  }, [currentUserId, engineers, form.engineerIds, user]);

  const loadReferenceData = useCallback(async () => {
    const sortLocale = encodeURIComponent(lang);
    const [customerData, recentCustomerData, engineerData] = await Promise.all([
      api.get(`/customers?pageSize=200&sortLocale=${sortLocale}`).catch(() => ({ items: [] })),
      api.get(`/customers?mine=1&pageSize=4&sortLocale=${sortLocale}`).catch(() => ({ items: [] })),
      api.get("/users/engineers").catch(() => ({ items: [] })),
    ]);
    const regularItems = (customerData?.items || []) as CustomerOption[];
    const recentItems = ((recentCustomerData?.items || []) as CustomerOption[]).slice(0, 4);
    setRecentCustomers(recentItems);
    setCustomers(mergeCustomers(regularItems, recentItems));
    setEngineers((engineerData?.items || []) as EngineerOption[]);
  }, [lang]);

  const loadCustomerDevices = useCallback(async (customerId: string) => {
    if (!customerId) {
      setCustomerDevices([]);
      return;
    }
    setLoadingCustomerDevices(true);
    try {
      const data = await api.get(`/customers/${customerId}/devices`);
      const items = (data?.items || []) as DeviceOption[];
      setCustomerDevices(items);
      const validDeviceIds = new Set(items.map((device) => String(device.id)));
      setForm((current) => ({
        ...current,
        deviceId: current.deviceId && validDeviceIds.has(current.deviceId) ? current.deviceId : "",
        targetDeviceIds: current.targetDeviceIds.filter((deviceId) => validDeviceIds.has(deviceId)),
        targetDevices: current.targetDevices.map((device) => (
          device.deviceId && !validDeviceIds.has(device.deviceId)
            ? { ...device, inputMode: "manual", deviceId: "" }
            : device
        )),
        installDevices: current.installDevices.map((device) => (
          device.deviceId && !validDeviceIds.has(device.deviceId)
            ? { ...device, inputMode: "manual", deviceId: "" }
            : device
        )),
        parts: current.parts.map((part) => (
          part.deviceId && !validDeviceIds.has(part.deviceId) ? { ...part, deviceId: "" } : part
        )),
      }));
    } catch {
      setCustomerDevices([]);
    } finally {
      setLoadingCustomerDevices(false);
    }
  }, []);

  const loadHome = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      await loadReferenceData();
      const [orderData, draftData] = await Promise.all([
        api.get("/service-orders?mine=1&pageSize=100&sortBy=createdAt&sortDir=desc"),
        api.get("/service-orders/draft/self-report?all=1").catch(() => ({ items: [], item: null })),
      ]);
      const initialItems = (orderData?.items || []) as ServiceOrder[];
      setOrders(initialItems);
      ordersPageRef.current = 1;
      ordersTotalRef.current = Number(orderData?.total || initialItems.length);
      const draftItems = Array.isArray(draftData?.items)
        ? draftData.items
        : draftData?.item
          ? [draftData.item]
          : [];
      setCreateDrafts(draftItems
        .map((item: any) => {
          const draftPayload = item?.payload;
          if (!draftPayload || typeof draftPayload !== "object") return null;
          const draftKey = String(item?.draftKey || item?.draftId || item?.id || "").trim();
          if (!draftKey) return null;
          return {
            id: item?.id,
            draftKey,
            payload: normalizeLoadedForm(draftPayload, normalizeMode(draftPayload.serviceMode)),
            clientUpdatedAt: item?.clientUpdatedAt,
            createdAt: item?.createdAt,
            updatedAt: item?.updatedAt,
          } as CreateDraftItem;
        })
        .filter(Boolean) as CreateDraftItem[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }, [loadReferenceData]);

  const loadForm = useCallback(async () => {
    if (!isFormRoute) return;
    setFormLoading(true);
    setError("");
    setEditDraftLoaded(false);
    setSignatureShareOpen(false);
    setSignatureRequest(null);
    setSignatureRequestOrderId(null);
    setSignatureShareError("");
    setSignatureShareNotice("");
    setSignatureQrCodeUrl("");
    try {
      await loadReferenceData();
      if (id) {
        const [detailData, draftData] = await Promise.all([
          api.get(`/service-orders/${id}?mine=1`),
          api.get(`/service-orders/draft/self-report?serviceOrderId=${id}`).catch(() => ({ item: null })),
        ]);
        const order = detailData?.item as ServiceOrder;
        setCurrentOrder(order);
        const base = payloadFromOrder(order);
        const draftPayload = draftData?.item?.payload;
        if (draftPayload && typeof draftPayload === "object") {
          setForm(normalizeLoadedForm({ ...base, ...draftPayload }, base.serviceMode));
          setEditDraftLoaded(true);
        } else {
          setForm(normalizeLoadedForm(base, base.serviceMode));
        }
      } else {
        setCurrentOrder(null);
        const base = defaultForm(routeMode);
        const draftData = routeShouldLoadDraft
          ? await api.get(`/service-orders/draft/self-report${routeDraftKey ? `?draftKey=${encodeURIComponent(routeDraftKey)}` : ""}`).catch(() => ({ item: null }))
          : { item: null };
        const draftPayload = draftData?.item?.payload;
        if (routeShouldLoadDraft && draftPayload && typeof draftPayload === "object" && normalizeMode(draftPayload.serviceMode) === routeMode) {
          setForm(normalizeLoadedForm({
            ...base,
            ...draftPayload,
            ...(routeMode === "office" && Array.isArray(draftPayload.serviceModules) && draftPayload.serviceModules.includes("office_materials")
              ? { timesheetCategory: "方案与资料" }
              : routeMode === "office" ? { timesheetCategory: base.timesheetCategory } : {}),
          }, routeMode));
          setEditDraftLoaded(true);
          setCurrentCreateDraftKey(String(draftData?.item?.draftKey || routeDraftKey || "").trim());
        } else {
          setForm(normalizeLoadedForm(base, routeMode));
          setCurrentCreateDraftKey("");
        }
      }
      setInspectionFiles([]);
      setSupportConfigFiles([]);
      setSitePhotoFiles([]);
      setScreenshotLogFiles([]);
      setOfficeDocumentFiles([]);
      setDraftSavedAt("");
    } catch (err) {
      setError(err instanceof Error ? err.message : "加载失败");
    } finally {
      setFormLoading(false);
    }
  }, [id, isFormRoute, loadReferenceData, routeDraftKey, routeMode, routeShouldLoadDraft]);

  useEffect(() => {
    if (isFormRoute) {
      loadForm();
    } else {
      loadHome();
    }
  }, [isFormRoute, loadForm, loadHome]);

  useEffect(() => {
    if (isFormRoute) setPreviewOrder(null);
  }, [isFormRoute]);

  useEffect(() => {
    if (!isFormRoute) return;
    loadCustomerDevices(form.customerId);
  }, [form.customerId, isFormRoute, loadCustomerDevices]);

  useEffect(() => () => {
    if (customerSearchTimerRef.current) window.clearTimeout(customerSearchTimerRef.current);
    if (installModelSearchTimerRef.current) window.clearTimeout(installModelSearchTimerRef.current);
    if (modelCatalogSearchTimerRef.current) window.clearTimeout(modelCatalogSearchTimerRef.current);
  }, []);

  function patchForm(patch: Partial<ReportForm>) {
    setForm((current) => ({ ...current, ...patch }));
  }

  function scheduleCustomerSearch(value: string) {
    if (customerSearchTimerRef.current) window.clearTimeout(customerSearchTimerRef.current);
    const keyword = value.trim();
    const requestId = ++customerSearchRequestRef.current;
    if (!keyword || (!/[\u3400-\u9fff]/u.test(keyword) && keyword.length < 2)) {
      setCustomerSearching(false);
      return;
    }
    customerSearchTimerRef.current = window.setTimeout(async () => {
      setCustomerSearching(true);
      try {
        const sortLocale = encodeURIComponent(lang);
        const data = await api.get(`/customers?pageSize=50&keyword=${encodeURIComponent(keyword)}&sortLocale=${sortLocale}`);
        if (requestId === customerSearchRequestRef.current) {
          setCustomers((current) => mergeCustomers(current, (data?.items || []) as CustomerOption[]));
        }
      } catch {
        // Local customer candidates stay available when remote search fails.
      } finally {
        if (requestId === customerSearchRequestRef.current) setCustomerSearching(false);
      }
    }, 250);
  }

  function scheduleInstallModelSearch(installDeviceDraftIdValue: string, value: string) {
    if (installModelSearchTimerRef.current) window.clearTimeout(installModelSearchTimerRef.current);
    const keyword = value.trim();
    const requestId = ++installModelSearchRequestRef.current;
    setInstallModelSuggestionDeviceId(installDeviceDraftIdValue);
    if (keyword.length < 2) {
      setInstallModelSuggestions([]);
      setInstallModelLoading(false);
      return;
    }
    installModelSearchTimerRef.current = window.setTimeout(async () => {
      setInstallModelLoading(true);
      try {
        const data = await api.get(`/device-model-catalog/suggestions?keyword=${encodeURIComponent(keyword)}`);
        if (requestId === installModelSearchRequestRef.current) {
          setInstallModelSuggestions((data?.items || []) as ModelSuggestion[]);
        }
      } catch {
        if (requestId === installModelSearchRequestRef.current) {
          setInstallModelSuggestions([]);
        }
      } finally {
        if (requestId === installModelSearchRequestRef.current) {
          setInstallModelLoading(false);
        }
      }
    }, 250);
  }

  function applyInstallModelSuggestion(installDeviceDraftIdValue: string, suggestion: ModelSuggestion) {
    const model = suggestion.canonicalModel || "";
    if (!model) return;
    updateInstallDevice(installDeviceDraftIdValue, { model });
    setInstallModelSuggestions([]);
    setInstallModelSuggestionDeviceId(null);
    setInstallTargetOpenId(null);
  }

  function modelSuggestionValue(suggestion: ModelSuggestion, mode: ModelSuggestionValueMode) {
    if (mode === "partNo") return suggestion.partNumber || suggestion.canonicalModel || "";
    return suggestion.canonicalModel || suggestion.partNumber || "";
  }

  function scheduleModelCatalogSearch(inputId: string, value: string) {
    if (modelCatalogSearchTimerRef.current) window.clearTimeout(modelCatalogSearchTimerRef.current);
    const keyword = value.trim();
    const requestId = ++modelCatalogSearchRequestRef.current;
    setModelSuggestionInputId(inputId);
    if (keyword.length < 2) {
      setModelCatalogSuggestions([]);
      setModelCatalogLoading(false);
      return;
    }
    modelCatalogSearchTimerRef.current = window.setTimeout(async () => {
      setModelCatalogLoading(true);
      try {
        const data = await api.get(`/device-model-catalog/suggestions?keyword=${encodeURIComponent(keyword)}`);
        if (requestId === modelCatalogSearchRequestRef.current) {
          setModelCatalogSuggestions((data?.items || []) as ModelSuggestion[]);
        }
      } catch {
        if (requestId === modelCatalogSearchRequestRef.current) {
          setModelCatalogSuggestions([]);
        }
      } finally {
        if (requestId === modelCatalogSearchRequestRef.current) {
          setModelCatalogLoading(false);
        }
      }
    }, 250);
  }

  function closeModelCatalogSuggestions(inputId: string) {
    window.setTimeout(() => {
      setModelSuggestionInputId((current) => (current === inputId ? null : current));
    }, 160);
  }

  function renderModelCatalogSuggestionInput({
    inputId,
    value,
    onChange,
    placeholder,
    valueMode = "model",
  }: {
    inputId: string;
    value: string;
    onChange: (value: string) => void;
    placeholder?: string;
    valueMode?: ModelSuggestionValueMode;
  }) {
    const active = modelSuggestionInputId === inputId;
    const suggestions = active ? modelCatalogSuggestions : [];
    const loadingSuggestions = active ? modelCatalogLoading : false;
    const showDropdown = active && (loadingSuggestions || suggestions.length > 0);

    return (
      <div className="relative">
        <Input
          value={value}
          placeholder={placeholder}
          autoComplete="off"
          onFocus={() => {
            setModelSuggestionInputId(inputId);
            if (value.trim().length >= 2) scheduleModelCatalogSearch(inputId, value);
          }}
          onBlur={() => closeModelCatalogSuggestions(inputId)}
          onChange={(event) => {
            const nextValue = event.target.value;
            onChange(nextValue);
            scheduleModelCatalogSearch(inputId, nextValue);
          }}
        />
        {showDropdown ? (
          <div
            className="absolute z-50 mt-1 max-h-56 w-full overflow-auto overscroll-contain rounded-md border bg-popover p-1 text-sm shadow-md"
            onPointerDown={(event) => event.preventDefault()}
            onMouseDown={(event) => event.preventDefault()}
          >
            <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">型号库建议</div>
            {loadingSuggestions ? (
              <div className="flex items-center gap-2 px-2 py-2 text-muted-foreground">
                <span className="btn-loader" aria-hidden="true" />
                搜索型号中…
              </div>
            ) : null}
            {suggestions.map((suggestion, suggestionIndex) => (
              <button
                key={`${inputId}-${suggestion.canonicalModel}-${suggestion.partNumber}-${suggestionIndex}`}
                type="button"
                className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
                onClick={() => {
                  const nextValue = modelSuggestionValue(suggestion, valueMode);
                  if (!nextValue) return;
                  onChange(nextValue);
                  setModelCatalogSuggestions([]);
                  setModelSuggestionInputId(null);
                }}
              >
                <span className="font-medium">{modelSuggestionValue(suggestion, valueMode)}</span>
                <span className="text-xs text-muted-foreground">
                  {[suggestion.brand, suggestion.canonicalModel, suggestion.partNumber, suggestion.category].filter(Boolean).join(" · ") || "标准型号"}
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>
    );
  }

  function applyCustomer(customer?: CustomerOption | null) {
    if (!customer) return;
    const contacts = contactsForCustomer(customer);
    const preferredContact = contacts.find((contact) => contact.engineerLastUsedAt || Number(contact.engineerUseCount || 0) > 0) || contacts[0];
    patchForm({
      customerId: customer.id ? String(customer.id) : "",
      customerName: customer.name || form.customerName,
      customerAddress: customer.address || customer.mapAddress || form.customerAddress,
      customerLatitude: customer.latitude ? String(customer.latitude) : "",
      customerLongitude: customer.longitude ? String(customer.longitude) : "",
      customerMapProvider: customer.mapProvider || "",
      customerMapPoiId: customer.mapPoiId || "",
      customerMapPoiName: customer.mapPoiName || "",
      customerMapAddress: customer.mapAddress || "",
      contactName: preferredContact?.name || customer.contactName || form.contactName,
      contactPhone: preferredContact?.phone || customer.contactPhone || form.contactPhone,
      customerConfirmName: preferredContact?.name || customer.contactName || form.customerConfirmName,
      deviceId: "",
      targetDeviceIds: [],
      targetDevices: [emptyTargetDevice()],
      parts: form.parts.map((part) => ({ ...part, deviceId: "", installDeviceDraftId: "" })),
      installDevices: isInstall ? [emptyInstallDevice()] : form.installDevices,
    });
    setCustomerOptionsOpen(false);
    setGeoCandidates([]);
    setContactOptionsOpen(false);
  }

  async function searchCustomerGeo() {
    const keyword = form.customerName.trim() || form.customerAddress.trim();
    if (!keyword) {

      return;
    }

    const params = new URLSearchParams({ keyword });
    if (form.customerLatitude && form.customerLongitude) {
      params.set("latitude", form.customerLatitude);
      params.set("longitude", form.customerLongitude);
    }
    setGeoLoading(true);
    try {
      const data = await api.get(`/geo/companies?${params.toString()}`);
      const items = ((data?.items || []) as GeoCandidate[]).slice(0, 8);
      setGeoCandidates(items);
    } catch (err) {
      setGeoCandidates([]);
    } finally {
      setGeoLoading(false);
    }
  }

  function applyGeoCandidate(candidate: GeoCandidate) {
    if (candidate.source === "customer" && candidate.customerId) {
      applyCustomer({
        id: candidate.customerId,
        name: candidate.name,
        address: candidate.address,
        contactName: candidate.contactName,
        contactPhone: candidate.contactPhone,
        contacts: candidate.contacts,
        latitude: candidate.latitude,
        longitude: candidate.longitude,
        mapProvider: candidate.mapProvider,
        mapPoiId: candidate.mapPoiId,
        mapPoiName: candidate.mapPoiName,
        mapAddress: candidate.mapAddress,
      });
      return;
    }

    const coordinates = candidateCoordinates(candidate);
    const address = candidate.address || candidate.mapAddress || form.customerAddress;
    patchForm({
      customerId: "",
      customerName: candidate.name || form.customerName,
      customerAddress: address,
      customerLatitude: coordinates ? String(coordinates.latitude) : form.customerLatitude,
      customerLongitude: coordinates ? String(coordinates.longitude) : form.customerLongitude,
      customerMapProvider: candidate.mapProvider || "amap",
      customerMapPoiId: String(candidate.mapPoiId || candidate.id || ""),
      customerMapPoiName: candidate.mapPoiName || candidate.name || "",
      customerMapAddress: candidate.mapAddress || address,
      contactName: candidate.contactName || form.contactName,
      contactPhone: candidate.contactPhone || form.contactPhone,
      customerConfirmName: candidate.contactName || form.customerConfirmName,
    });
    setGeoCandidates([]);
  }

  function changeCustomerAddress(value: string) {
    patchForm({
      customerAddress: value,
      customerLatitude: "",
      customerLongitude: "",
      customerMapProvider: "",
      customerMapPoiId: "",
      customerMapPoiName: "",
      customerMapAddress: value,
    });
    setGeoCandidates([]);
  }

  function changeCustomerName(value: string) {
    patchForm({
      customerId: "",
      customerName: value,
    });
    setGeoCandidates([]);
    setCustomerOptionsOpen(true);
    scheduleCustomerSearch(value);
  }

  function selectContact(contact: CustomerContact) {
    patchForm({
      contactName: contact.name || contact.contactName || "",
      contactPhone: contact.phone || contact.contactPhone || "",
      customerConfirmName: contact.name || contact.contactName || "",
      customerSignature: "",
      customerSignatureFileId: "",
    });
    setContactOptionsOpen(false);
  }

  function changeServiceType(serviceType: string) {
    const nextModules = normalizeServiceModules({ ...form, serviceType }, form.serviceMode);
    const actionType = partActionFor(form.serviceMode, serviceType, form.timesheetCategory);
    patchForm({
      serviceModules: nextModules,
      serviceType,
      parts: form.parts.map((part) => ({ ...part, actionType })),
      installDevices: serviceType === "install" && !form.installDevices.length ? [emptyInstallDevice()] : form.installDevices,
    });
  }

  function toggleServiceModule(module: ServiceModuleId) {
    const nextModules = selectedServiceModules.includes(module)
      ? selectedServiceModules.filter((item) => item !== module)
      : [...selectedServiceModules, module];
    const serviceType = derivePrimaryServiceType(form.serviceMode, nextModules);
    const timesheetCategory = isRemote
      ? deriveRemoteTimesheetCategory(nextModules)
      : isOffice && nextModules.includes("office_materials")
        ? "方案与资料"
        : form.timesheetCategory;
    const nextParts = module === "replacement" && !selectedServiceModules.includes("replacement") && !form.parts.some((part) => part.actionType === "replacement")
      ? [...form.parts, emptyPart("replacement", form.deviceId)]
      : form.parts;

    patchForm({
      serviceModules: nextModules,
      serviceType,
      timesheetCategory,
      parts: nextParts,
      installDevices: module === "install" && !form.installDevices.length ? [emptyInstallDevice()] : form.installDevices,
    });
  }

  function addPartAction(actionType: string) {
    const modulePatch: Partial<ReportForm> = {};
    let nextInstallDevices = form.installDevices;
    if (actionType === "replacement" && !selectedServiceModules.includes("replacement")) {
      const nextModules = [...selectedServiceModules, "replacement" as ServiceModuleId];
      modulePatch.serviceModules = nextModules;
      modulePatch.serviceType = derivePrimaryServiceType(form.serviceMode, nextModules);
      if (isRemote) modulePatch.timesheetCategory = deriveRemoteTimesheetCategory(nextModules);
    }
    if (actionType === "installation" && isOnsite && !selectedServiceModules.includes("install")) {
      const nextModules = [...selectedServiceModules, "install" as ServiceModuleId];
      modulePatch.serviceModules = nextModules;
      modulePatch.serviceType = derivePrimaryServiceType(form.serviceMode, nextModules);
      if (!nextInstallDevices.length) {
        nextInstallDevices = [emptyInstallDevice()];
        modulePatch.installDevices = nextInstallDevices;
      }
    }
    const firstInstallDevice = nextInstallDevices[0];
    const installDeviceDraftIdValue = actionType === "installation" && firstInstallDevice ? firstInstallDevice.id : "";
    const partDeviceId = actionType === "installation" && firstInstallDevice
      ? firstInstallDevice.deviceId
      : form.deviceId;
    patchForm({ ...modulePatch, parts: [...form.parts, emptyPart(actionType, partDeviceId, installDeviceDraftIdValue)] });
  }

  function addInstallationPart(installDeviceDraftIdValue: string) {
    const installDevice = form.installDevices.find((device) => device.id === installDeviceDraftIdValue) || form.installDevices[0];
    patchForm({
      parts: [
        ...form.parts,
        emptyPart("installation", installDevice?.deviceId || "", installDevice?.id || installDeviceDraftIdValue),
      ],
    });
  }

  function targetDevicePatch(device: DeviceOption): Partial<ReportForm> {
    return {
      deviceId: String(device.id),
      deviceName: deviceLabel(device) || form.deviceName,
      deviceModel: device.model || form.deviceModel,
      devicePn: device.pn || form.devicePn,
      deviceSerialNo: device.serialNo || form.deviceSerialNo,
    };
  }

  function primaryTargetDevicePatch(devices: TargetDeviceDraft[]): Partial<ReportForm> {
    const primary = devices.find(targetDeviceHasContent) || devices[0];
    if (!primary) {
      return {
        deviceId: "",
        deviceName: "",
        deviceModel: "",
        devicePn: "",
        deviceSerialNo: "",
        deviceRemark: "",
        targetDeviceIds: [],
      };
    }
    if (primary.inputMode === "existing" && primary.deviceId) {
      const device = selectedCustomerDevices.find((item) => String(item.id) === primary.deviceId);
      return targetDevicePatch(device || {
        id: primary.deviceId,
        model: primary.model,
        pn: primary.pn,
        serialNo: primary.serialNo,
        remark: primary.remark,
      });
    }
    return {
      deviceId: "",
      deviceName: "",
      deviceModel: primary.model,
      devicePn: primary.pn,
      deviceSerialNo: primary.serialNo,
      deviceRemark: primary.remark,
    };
  }

  function primaryInstallDevicePatch(devices: InstallDeviceDraft[]): Partial<ReportForm> {
    const primary = devices.find(installDeviceHasContent) || devices[0];
    if (!primary) {
      return {
        installDeviceInputMode: "manual",
        deviceId: "",
        deviceName: "",
        deviceModel: "",
        devicePn: "",
        deviceSerialNo: "",
        deviceRemark: "",
      };
    }
    if (primary.inputMode === "existing" && primary.deviceId) {
      const device = selectedCustomerDevices.find((item) => String(item.id) === primary.deviceId);
      return {
        ...targetDevicePatch(device || { id: primary.deviceId, model: primary.model, pn: primary.pn, serialNo: primary.serialNo }),
        installDeviceInputMode: "existing",
      };
    }
    return {
      installDeviceInputMode: "manual",
      deviceId: "",
      deviceName: "",
      deviceModel: primary.model,
      devicePn: primary.pn,
      deviceSerialNo: primary.serialNo,
      deviceRemark: primary.remark,
    };
  }

  function installTargetValue(device: InstallDeviceDraft) {
    if (device.inputMode === "existing" && device.deviceId) {
      const selectedDevice = selectedCustomerDevices.find((item) => String(item.id) === device.deviceId);
      return selectedDevice ? deviceSelectLabel(selectedDevice) : device.model;
    }
    return device.model;
  }

  function installTargetOptions(device: InstallDeviceDraft) {
    const keyword = device.inputMode === "existing" ? "" : device.model;
    return selectedCustomerDevices
      .filter((item) => deviceMatchesKeyword(item, keyword))
      .slice(0, 50);
  }
  function targetDeviceValue(device: TargetDeviceDraft) {
    if (device.inputMode === "existing" && device.deviceId) {
      const selectedDevice = selectedCustomerDevices.find((item) => String(item.id) === device.deviceId);
      return selectedDevice ? deviceSelectLabel(selectedDevice) : device.model;
    }
    return device.model;
  }

  function targetDeviceOptions(device: TargetDeviceDraft) {
    const keyword = device.inputMode === "existing" ? "" : device.model;
    return selectedCustomerDevices
      .filter((item) => !form.targetDevices.some((targetDevice) => (
        targetDevice.id !== device.id && targetDevice.deviceId === String(item.id)
      )))
      .filter((item) => deviceMatchesKeyword(item, keyword))
      .slice(0, 50);
  }
  function patchTargetDevices(devices: TargetDeviceDraft[], patch: Partial<ReportForm> = {}) {
    const targetDeviceIds = devices
      .filter((device) => device.inputMode === "existing" && device.deviceId)
      .map((device) => String(device.deviceId));
    patchForm({
      ...patch,
      ...primaryTargetDevicePatch(devices),
      targetDeviceIds: [...new Set(targetDeviceIds)],
      targetDevices: devices,
    });
  }

  function patchInstallDevices(devices: InstallDeviceDraft[], patch: Partial<ReportForm> = {}) {
    patchForm({
      ...patch,
      ...primaryInstallDevicePatch(devices),
      installDevices: devices,
    });
  }

  function partsWithTargetDevice(deviceId: string, ensureReplacement = false) {
    let nextParts = form.parts.map((part) => (part.deviceId ? part : { ...part, deviceId }));
    if (ensureReplacement && !nextParts.some((part) => part.actionType === "replacement" && part.deviceId === deviceId)) {
      nextParts = [...nextParts, emptyPart("replacement", deviceId)];
    }
    return nextParts;
  }

  function changeTargetDevice(targetDeviceDraftIdValue: string, value: string) {
    const nextDevices = form.targetDevices.map((device) => (
      device.id === targetDeviceDraftIdValue
        ? { ...device, inputMode: "manual" as InstallDeviceInputMode, deviceId: "", model: value }
        : device
    ));
    patchTargetDevices(nextDevices, {
      parts: form.parts.map((part) => (
        part.deviceId && !nextDevices.some((device) => device.deviceId === part.deviceId) ? { ...part, deviceId: "" } : part
      )),
    });
    setTargetDeviceOpenId(targetDeviceDraftIdValue);
    scheduleInstallModelSearch(targetDeviceDraftIdValue, value);
  }

  // 清除已选的已有设备，重置为手动输入空草稿（2026-11-06 佬验收反馈：选了目标设备后无法清除）
  function clearTargetDeviceChoice(targetDeviceDraftIdValue: string) {
    const nextDevices = form.targetDevices.map((device) => (
      device.id === targetDeviceDraftIdValue ? emptyTargetDevice({ id: device.id }) : device
    ));
    patchTargetDevices(nextDevices, {
      parts: form.parts.map((part) => (
        part.deviceId && !nextDevices.some((device) => device.deviceId === part.deviceId) ? { ...part, deviceId: "" } : part
      )),
    });
  }

  function clearInstallDeviceChoice(installDeviceDraftIdValue: string) {
    const nextDevices = form.installDevices.map((device) => (
      device.id === installDeviceDraftIdValue ? emptyInstallDevice({ id: device.id }) : device
    ));
    patchInstallDevices(nextDevices, {
      parts: form.parts.map((part) => (
        part.installDeviceDraftId === installDeviceDraftIdValue ? { ...part, deviceId: "" } : part
      )),
    });
  }
  function chooseTargetDevice(targetDeviceDraftIdValue: string, deviceId: string) {
    const device = selectedCustomerDevices.find((item) => String(item.id) === deviceId);
    if (!device) {
      const nextDevices = form.targetDevices.map((item) => (
        item.id === targetDeviceDraftIdValue ? { ...item, inputMode: "manual" as InstallDeviceInputMode, deviceId: "" } : item
      ));
      patchTargetDevices(nextDevices);
      return;
    }
    const nextDevices = form.targetDevices.map((item) => (
      item.id === targetDeviceDraftIdValue
        ? emptyTargetDevice({
            id: item.id,
            inputMode: "existing",
            deviceId: String(device.id),
            model: device.model || deviceLabel(device),
            pn: device.pn || "",
            serialNo: device.serialNo || "",
            remark: device.remark || "",
          })
        : item
    ));
    patchTargetDevices(nextDevices, {
      parts: partsWithTargetDevice(String(device.id), hasReplacementModule),
    });
    setInstallModelSuggestions([]);
    setInstallModelSuggestionDeviceId(null);
    setTargetDeviceOpenId(null);
  }

  function applyTargetModelSuggestion(targetDeviceDraftIdValue: string, suggestion: ModelSuggestion) {
    const model = suggestion.canonicalModel || "";
    if (!model) return;
    updateTargetDevice(targetDeviceDraftIdValue, { model });
    setInstallModelSuggestions([]);
    setInstallModelSuggestionDeviceId(null);
    setTargetDeviceOpenId(null);
  }

  function updateTargetDevice(targetDeviceDraftIdValue: string, patch: Partial<TargetDeviceDraft>) {
    const nextDevices = form.targetDevices.map((device) => (
      device.id === targetDeviceDraftIdValue ? normalizeTargetDeviceDraft({ ...device, ...patch }) : device
    ));
    patchTargetDevices(nextDevices);
  }

  function addTargetDeviceRow() {
    patchTargetDevices([...form.targetDevices, emptyTargetDevice()]);
  }

  function removeTargetDeviceRow(targetDeviceDraftIdValue: string) {
    const nextDevices = form.targetDevices.filter((device) => device.id !== targetDeviceDraftIdValue);
    patchTargetDevices(nextDevices.length ? nextDevices : [emptyTargetDevice()], {
      parts: form.parts.map((part) => (
        part.deviceId && form.targetDevices.some((device) => device.id === targetDeviceDraftIdValue && device.deviceId === part.deviceId)
          ? { ...part, deviceId: "" }
          : part
      )),
    });
  }

  async function resolveTargetDevicesForSubmit() {
    if (isInstall || !showTargetDeviceFields) return form.targetDeviceIds.map(Number).filter(Boolean);
    if (!form.customerId) return [];
    const activeDevices = form.targetDevices.filter(targetDeviceHasContent);
    const resolvedIds: string[] = [];
    const createdDevices: DeviceOption[] = [];
    // 逐台建档时若中途失败,已建成的设备必须立即回写为 existing,
    // 否则重试会对同一设备重复 POST /devices;用 finally 保证部分成功也持久化
    const workingDrafts: TargetDeviceDraft[] = [...activeDevices];

    try {
      for (let i = 0; i < activeDevices.length; i += 1) {
        const device = activeDevices[i];
        if (device.inputMode === "existing" && device.deviceId) {
          resolvedIds.push(String(device.deviceId));
          continue;
        }
        const model = device.model.trim();
        const serialNo = device.serialNo.trim();
        if (!model || !serialNo) {
          throw new Error("请补齐目标设备的型号和序列号");
        }
        const data = await api.post("/devices", {
          customerId: Number(form.customerId),
          name: null,
          model,
          pn: device.pn.trim() || undefined,
          serialNo,
          remark: device.remark.trim() || undefined,
        });
        const newDevice: DeviceOption = {
          id: data?.id,
          customerId: form.customerId,
          model,
          pn: device.pn.trim(),
          serialNo,
          remark: device.remark.trim(),
        };
        if (!newDevice.id) throw new Error("目标设备已创建，但未返回设备 ID");
        const newDeviceId = String(newDevice.id);
        resolvedIds.push(newDeviceId);
        createdDevices.push(newDevice);
        workingDrafts[i] = emptyTargetDevice({
          id: device.id,
          inputMode: "existing",
          deviceId: newDeviceId,
          model,
          pn: device.pn.trim(),
          serialNo,
          remark: device.remark.trim(),
        });
      }
    } finally {
      if (createdDevices.length) {
        setCustomerDevices((current) => [
          ...createdDevices,
          ...current.filter((device) => !createdDevices.some((created) => String(created.id) === String(device.id))),
        ]);
      }
      if (activeDevices.length) {
        patchTargetDevices(workingDrafts);
      }
    }

    const uniqueIds = [...new Set(resolvedIds)];
    return uniqueIds.map(Number).filter(Boolean);
  }

  function updatePart(index: number, patch: Partial<ServicePartDraft>) {
    patchForm({ parts: form.parts.map((part, partIndex) => partIndex === index ? { ...part, ...patch } : part) });
  }

  function removePart(index: number) {
    patchForm({ parts: form.parts.filter((_, partIndex) => partIndex !== index) });
  }

  function choosePartDevice(index: number, deviceId: string) {
    const nextDeviceId = deviceId === "none" ? "" : deviceId;
    const device = selectedCustomerDevices.find((item) => String(item.id) === nextDeviceId);
    const nextParts = form.parts.map((part, partIndex) => (
      partIndex === index ? { ...part, deviceId: nextDeviceId } : part
    ));
    patchForm({
      ...(device && !form.deviceId ? targetDevicePatch(device) : {}),
      parts: nextParts,
    });
  }

  function changeInstallTarget(installDeviceDraftIdValue: string, value: string) {
    const nextDevices = form.installDevices.map((device) => (
      device.id === installDeviceDraftIdValue
        ? { ...device, inputMode: "manual" as InstallDeviceInputMode, deviceId: "", model: value }
        : device
    ));
    patchInstallDevices(nextDevices, {
      parts: form.parts.map((part) => (
        part.installDeviceDraftId === installDeviceDraftIdValue ? { ...part, deviceId: "" } : part
      )),
    });
    setInstallTargetOpenId(installDeviceDraftIdValue);
    scheduleInstallModelSearch(installDeviceDraftIdValue, value);
  }

  function chooseInstallDevice(installDeviceDraftIdValue: string, deviceId: string) {
    if (deviceId === "none") {
      const nextDevices = form.installDevices.map((device) => (
        device.id === installDeviceDraftIdValue
          ? { ...device, inputMode: "manual" as InstallDeviceInputMode, deviceId: "" }
          : device
      ));
      patchInstallDevices(nextDevices);
      return;
    }
    const device = selectedCustomerDevices.find((item) => String(item.id) === deviceId);
    if (!device) {
      const nextDevices = form.installDevices.map((item) => (
        item.id === installDeviceDraftIdValue ? { ...item, inputMode: "manual" as InstallDeviceInputMode, deviceId: "" } : item
      ));
      patchInstallDevices(nextDevices);
      return;
    }
    const nextDevices = form.installDevices.map((item) => (
      item.id === installDeviceDraftIdValue
        ? emptyInstallDevice({
            id: item.id,
            inputMode: "existing",
            deviceId: String(device.id),
            model: device.model || deviceLabel(device),
            pn: device.pn || "",
            serialNo: device.serialNo || "",
            remark: device.remark || "",
          })
        : item
    ));
    patchInstallDevices(nextDevices, {
      parts: form.parts.map((part) => (
        part.installDeviceDraftId === installDeviceDraftIdValue ? { ...part, deviceId: String(device.id) } : part
      )),
    });
    setInstallModelSuggestions([]);
    setInstallModelSuggestionDeviceId(null);
    setInstallTargetOpenId(null);
  }

  function updateInstallDevice(installDeviceDraftIdValue: string, patch: Partial<InstallDeviceDraft>) {
    const nextDevices = form.installDevices.map((device) => (
      device.id === installDeviceDraftIdValue ? normalizeInstallDeviceDraft({ ...device, ...patch }) : device
    ));
    patchInstallDevices(nextDevices);
  }

  function addInstallDevice() {
    const nextDevices = [...form.installDevices, emptyInstallDevice()];
    patchInstallDevices(nextDevices);
  }

  function removeInstallDevice(installDeviceDraftIdValue: string) {
    const removedIndex = form.installDevices.findIndex((device) => device.id === installDeviceDraftIdValue);
    const nextDevices = form.installDevices.filter((device) => device.id !== installDeviceDraftIdValue);
    const fallbackDevices = nextDevices.length ? nextDevices : [emptyInstallDevice()];
    patchInstallDevices(fallbackDevices, {
      parts: form.parts.filter((part) => (
        part.installDeviceDraftId
          ? part.installDeviceDraftId !== installDeviceDraftIdValue
          : removedIndex !== 0
      )),
    });
  }

  function activeParts() {
    return activePartRows;
  }

  async function useLatestCustomerSignature() {
    if (!form.customerId && !form.customerName.trim()) {
      setError("请先选择或填写客户");
      return;
    }
    setLoadingLatestSignature(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (form.customerId) params.set("customerId", form.customerId);
      if (form.customerName.trim()) params.set("customerName", form.customerName.trim());
      if (form.contactName.trim()) params.set("contactName", form.contactName.trim());
      const data = await api.get(`/service-orders/customer-signature/latest?${params.toString()}`);
      if (!data?.customerSignature) {
        setError("未找到该客户的历史签名");
        return;
      }
      patchForm({
        customerSignatureMode: "onsite",
        customerSignature: data.customerSignature,
        customerSignatureFileId: data.customerSignatureFileId ? String(data.customerSignatureFileId) : "",
      });
      toast.success("已套用该客户最近一次签名");
    } catch (err) {
      setError(err instanceof Error ? err.message : "历史签名读取失败");
    } finally {
      setLoadingLatestSignature(false);
    }
  }

  function resolveCustomerSignaturePublicBaseUrl() {
    const viteBase = String((import.meta as any).env.BASE_URL || "/").trim();
    const pathname = window.location.pathname || "/";
    const basePath = viteBase && viteBase !== "/"
      ? viteBase
      : pathname.startsWith("/engineer/") || pathname === "/engineer" ? "/engineer/" : "/";
    return new URL(basePath, window.location.origin).toString().replace(/\/+$/, "");
  }

  async function updateSignatureQrCode(url: string) {
    if (!url) {
      setSignatureQrCodeUrl("");
      return;
    }
    try {
      const dataUrl = await QRCode.toDataURL(url, {
        margin: 1,
        width: 220,
        color: {
          dark: "#0f172a",
          light: "#ffffff",
        },
      });
      setSignatureQrCodeUrl(dataUrl);
    } catch {
      setSignatureQrCodeUrl("");
    }
  }

  async function createCustomerSignatureRequest(orderId: string | number, sendEmail = false) {
    const targetOrderId = orderId || signatureRequestOrderId;
    if (!targetOrderId) throw new Error("缺少服务记录编号，无法生成签署链接");
    const recipientEmail = signatureRecipientEmail.trim();
    if (sendEmail && !recipientEmail) throw new Error("请先填写客户邮箱");
    setSignatureRequestLoading(true);
    setSignatureShareError("");
    setSignatureShareNotice("");
    try {
      const data = await api.post(`/service-orders/${targetOrderId}/customer-signature-requests`, {
        sendEmail,
        recipientEmail: recipientEmail || undefined,
        publicBaseUrl: resolveCustomerSignaturePublicBaseUrl(),
      });
      const request = (data?.item || null) as CustomerSignatureRequestInfo | null;
      setSignatureRequest(request);
      setSignatureRequestOrderId(targetOrderId);
      setSignatureShareOpen(true);
      await updateSignatureQrCode(request?.signUrl || "");
      if (sendEmail) {
        setSignatureShareNotice(request?.mail?.sent
          ? "确认函邮件已发送"
          : `签署链接已生成，但邮件未发送：${request?.mail?.reason || "邮件服务未配置"}`);
      } else {
        setSignatureShareNotice("签署链接已生成，可复制链接、扫码或使用系统分享发送给客户");
      }
      return request;
    } catch (err) {
      setSignatureShareError(err instanceof Error ? err.message : "签署链接生成失败");
      throw err;
    } finally {
      setSignatureRequestLoading(false);
    }
  }

  function fallbackCopyText(value: string) {
    const textarea = document.createElement("textarea");
    textarea.value = value;
    textarea.setAttribute("readonly", "");
    textarea.style.position = "fixed";
    textarea.style.left = "-9999px";
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand("copy");
    } finally {
      textarea.remove();
    }
  }

  async function copySignatureRequestLink() {
    if (!signatureRequestUrl) return;
    try {
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(signatureRequestUrl);
      else fallbackCopyText(signatureRequestUrl);
      setSignatureShareNotice("签署链接已复制");
      setSignatureShareError("");
    } catch {
      fallbackCopyText(signatureRequestUrl);
      setSignatureShareNotice("签署链接已复制");
      setSignatureShareError("");
    }
  }

  async function nativeShareSignatureRequest() {
    if (!signatureRequestUrl) return;
    const title = `客户服务确认函 ${currentOrder?.orderNo || signatureRequest?.serviceOrderId || signatureRequestOrderId || ""}`.trim();
    if (navigator.share) {
      try {
        await navigator.share({
          title,
          text: "请打开链接查看服务内容并完成签署确认。",
          url: signatureRequestUrl,
        });
        setSignatureShareNotice("已打开系统分享");
        setSignatureShareError("");
        return;
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") return;
      }
    }
    await copySignatureRequestLink();
  }

  async function sendSignatureRequestMail() {
    try {
      await createCustomerSignatureRequest(signatureRequestOrderId || "", true);
    } catch (err) {
      setSignatureShareError(err instanceof Error ? err.message : "邮件发送失败");
    }
  }

  async function downloadInspectionDocument(file: OrderFile) {
    if (!file.id || downloadingFileId) return;
    setDownloadingFileId(file.id);
    setError("");
    try {
      const blob = await api.download(`/files/${file.id}?mine=1`);
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = file.originalName || `inspection-document-${file.id}`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setError(err instanceof Error ? err.message : "巡检文档下载失败");
    } finally {
      setDownloadingFileId(null);
    }
  }

  function clearAttachmentPreview() {
    if (attachmentPreviewUrlRef.current) {
      URL.revokeObjectURL(attachmentPreviewUrlRef.current);
      attachmentPreviewUrlRef.current = "";
    }
    setAttachmentPreviewFile(null);
    setAttachmentPreviewFiles([]);
    setAttachmentPreviewUrl("");
    setAttachmentPreviewPdfData(null);
    setAttachmentPreviewOffice(null);
    setAttachmentPreviewText("");
    setAttachmentPreviewLoading(false);
    setAttachmentPreviewError("");
  }

  async function openAttachmentPreview(file: OrderFile, files: OrderFile[] = [file]) {
    if (!file.id) return;
    clearAttachmentPreview();
    setAttachmentPreviewFile(file);
    setAttachmentPreviewFiles(files);
    setAttachmentPreviewLoading(true);
    try {
      const blob = await api.download(`/files/${file.id}?mine=1`);
      const kind = attachmentPreviewKind(file, blob);
      if (kind === "unsupported") {
        throw new Error("当前文件类型暂不支持在线预览，请下载后查看");
      }
      if (kind === "text" || kind === "markdown") {
        setAttachmentPreviewText(await blob.text());
      } else if (kind === "pdf") {
        setAttachmentPreviewPdfData(new Uint8Array(await previewBlob(blob, kind).arrayBuffer()));
      } else if (kind === "docx" || kind === "xlsx") {
        setAttachmentPreviewOffice({ blob, kind });
      } else {
        const url = URL.createObjectURL(blob);
        attachmentPreviewUrlRef.current = url;
        setAttachmentPreviewUrl(url);
      }
    } catch (err) {
      setAttachmentPreviewError(err instanceof Error ? err.message : "附件预览失败");
    } finally {
      setAttachmentPreviewLoading(false);
    }
  }

  function switchAttachmentPreview(delta: number) {
    if (!attachmentPreviewFiles.length || !attachmentPreviewFile) return;
    const currentIndex = attachmentPreviewFiles.findIndex((file) => String(file.id) === String(attachmentPreviewFile.id));
    const nextIndex = (currentIndex + delta + attachmentPreviewFiles.length) % attachmentPreviewFiles.length;
    void openAttachmentPreview(attachmentPreviewFiles[nextIndex], attachmentPreviewFiles);
  }

  async function fetchServiceRecordPdf(order: ServiceOrder) {
    if (!order?.id) throw new Error("工单不存在");
    return api.download(`/service-orders/${order.id}/export-pdf?mine=1`);
  }

  async function downloadServiceRecordPdf(order: ServiceOrder) {
    if (!canExportServiceRecord(order) || exportingOrderId) return;
    setExportingOrderId(order.id);
    setError("");
    try {
      const blob = await fetchServiceRecordPdf(order);
      downloadBlob(blob, serviceRecordFileName(order));
      toast.success("服务记录 PDF 已导出");
    } catch (err) {
      setError(err instanceof Error ? err.message : "服务记录导出失败");
    } finally {
      setExportingOrderId(null);
    }
  }

  async function shareServiceRecordPdf(order: ServiceOrder) {
    if (!canExportServiceRecord(order) || exportingOrderId) return;
    setExportingOrderId(order.id);
    setError("");
    try {
      const blob = await fetchServiceRecordPdf(order);
      const filename = serviceRecordFileName(order);
      const file = new File([blob], filename, { type: blob.type || "application/pdf" });
      if (navigator.canShare?.({ files: [file] }) && navigator.share) {
        await navigator.share({
          title: order.orderNo || "服务记录",
          text: `${order.customerName || "客户"}服务记录`,
          files: [file],
        });
        toast.success("已打开系统分享");
      } else {
        downloadBlob(blob, filename);
        toast.info("当前浏览器不支持直接分享 PDF，已改为下载文件。");
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      setError(err instanceof Error ? err.message : "服务记录分享失败");
    } finally {
      setExportingOrderId(null);
    }
  }

  async function deleteServiceOrder(order: ServiceOrder) {
    if (!canDeleteServiceOrder(order) || deletingOrderId) return;
    setDeletingOrderId(order.id);
    setError("");
    try {
      const data = await api.get(`/service-orders/${order.id}?mine=1`);
      const detailOrder = (data?.item || data || order) as ServiceOrder;
      if (!window.confirm(buildDeleteConfirmationMessage(detailOrder))) return;
      await api.delete(`/service-orders/${order.id}?mine=1`);
      setOrders((current) => current.filter((item) => String(item.id) !== String(order.id)));
      setPreviewOrder((current) => (current && String(current.id) === String(order.id) ? null : current));
      toast.success("工单已删除");
      await loadHome();
    } catch (err) {
      setError(err instanceof Error ? err.message : "工单删除失败");
    } finally {
      setDeletingOrderId(null);
    }
  }

  async function cancelServiceOrder(order: ServiceOrder) {
    if (!canCancelServiceOrder(order) || deletingOrderId) return;
    const displayId = reportOrderDisplayId(order);
    if (!window.confirm(`确认作废 ${displayId}？作废后记录会保留审计，但不再显示在当前工单列表。`)) return;
    setDeletingOrderId(order.id);
    setError("");
    try {
      await api.post(`/service-orders/${order.id}/cancel?mine=1`, {});
      setOrders((current) => current.map((item) => (
        String(item.id) === String(order.id)
          ? { ...item, status: "cancelled", workflowStatus: "cancelled", displayStatus: "已作废" }
          : item
      )));
      setPreviewOrder((current) => (current && String(current.id) === String(order.id) ? null : current));
      toast.success("工单已作废");
      await loadHome();
    } catch (err) {
      setError(err instanceof Error ? err.message : "工单作废失败");
    } finally {
      setDeletingOrderId(null);
    }
  }

  async function deleteCreateDraft(draftKey: string) {
    const key = String(draftKey || "").trim();
    if (!key || deletingDraft) return;
    if (!window.confirm("确认删除当前草稿？")) return;
    setDeletingDraft(true);
    setError("");
    try {
      await api.delete(`/service-orders/draft/self-report?draftKey=${encodeURIComponent(key)}`);
      setCreateDrafts((current) => current.filter((draft) => draft.draftKey !== key));
      if (currentCreateDraftKey === key) setCurrentCreateDraftKey("");
      toast.success("草稿已删除");
    } catch (err) {
      setError(err instanceof Error ? err.message : "草稿删除失败");
    } finally {
      setDeletingDraft(false);
    }
  }

  function localFilesForPurpose(purpose: AttachmentPurpose) {
    if (purpose === "inspection_document") return inspectionFiles;
    if (purpose === "support_config") return supportConfigFiles;
    if (purpose === "site_photo") return sitePhotoFiles;
    if (purpose === "office_document") return officeDocumentFiles;
    return screenshotLogFiles;
  }

  function setLocalFilesForPurpose(purpose: AttachmentPurpose, files: File[]) {
    if (purpose === "inspection_document") {
      setInspectionFiles(files);
      return;
    }
    if (purpose === "support_config") {
      setSupportConfigFiles(files);
      return;
    }
    if (purpose === "site_photo") {
      setSitePhotoFiles(files);
      return;
    }
    if (purpose === "office_document") {
      setOfficeDocumentFiles(files);
      return;
    }
    setScreenshotLogFiles(files);
  }

  async function selectAttachmentFiles(purpose: AttachmentPurpose, files: File[], append = false) {
    const processedFiles = await compressAttachmentImages(files);
    const nextFiles = append ? mergeAttachmentFiles(localFilesForPurpose(purpose), processedFiles) : processedFiles;
    const fileError = validateFiles(nextFiles);
    if (fileError) {
      setError(fileError);
      return;
    }
    setError("");
    setLocalFilesForPurpose(purpose, nextFiles);
  }

  function dragAttachmentFiles(event: DragEvent<HTMLDivElement>, purpose: AttachmentPurpose) {
    event.preventDefault();
    event.stopPropagation();
    if (Array.from(event.dataTransfer.types || []).includes("Files")) {
      event.dataTransfer.dropEffect = "copy";
      setDraggingAttachmentPurpose(purpose);
    }
  }

  function leaveAttachmentDropZone(event: DragEvent<HTMLDivElement>, purpose: AttachmentPurpose) {
    event.preventDefault();
    event.stopPropagation();
    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
      setDraggingAttachmentPurpose((current) => current === purpose ? null : current);
    }
  }

  function dropAttachmentFiles(event: DragEvent<HTMLDivElement>, purpose: AttachmentPurpose) {
    event.preventDefault();
    event.stopPropagation();
    setDraggingAttachmentPurpose(null);
    const files = Array.from(event.dataTransfer.files || []);
    if (!files.length) return;
    void selectAttachmentFiles(purpose, files, true);
  }

  function existingFilesForPurpose(purpose: AttachmentPurpose) {
    return (currentOrder?.files || []).filter((file) => file.purpose === purpose || (purpose === "support_config" && file.purpose === "general"));
  }

  function attachmentPurposeLabel(purpose: AttachmentPurpose) {
    return ATTACHMENT_PURPOSES[purpose].label;
  }

  function buildPayload(resolvedTargetDeviceIds?: number[]) {
    const payloadModules = normalizeServiceModules(form, form.serviceMode);
    const payloadServiceType = derivePrimaryServiceType(form.serviceMode, payloadModules);
    const payloadTimesheetCategory = isRemote ? deriveRemoteTimesheetCategory(payloadModules) : form.timesheetCategory;
    const installDevices = isInstall ? form.installDevices.filter(installDeviceHasContent) : [];
    const firstInstallDevice = installDevices[0] || emptyInstallDevice();
    const firstInstallDeviceId = firstInstallDevice.inputMode === "existing" && firstInstallDevice.deviceId
      ? Number(firstInstallDevice.deviceId)
      : null;
    const payloadTargetDeviceIds = isInstall
      ? []
      : resolvedTargetDeviceIds
        ? [...new Set(resolvedTargetDeviceIds.map(Number).filter(Boolean))]
        : [...new Set((form.targetDeviceIds.length ? form.targetDeviceIds : form.deviceId ? [form.deviceId] : []).map(Number).filter(Boolean))];
    const primaryTargetDeviceId = payloadTargetDeviceIds[0] || null;
    const officeName = user?.realName || user?.username || "内勤工程师";
    const payloadCustomerName = isOffice ? (form.customerName.trim() || "敦阳科技（内勤）") : form.customerName.trim();
    const payloadContactName = form.contactName.trim() || (isOffice ? officeName : "");
    const payloadContactPhone = form.contactPhone.trim() || (isOffice ? String(user?.phone || user?.mobile || "") : "");
    return {
      draftKey: !id && currentCreateDraftKey ? currentCreateDraftKey : undefined,
      customerId: form.customerId ? Number(form.customerId) : null,
      customerName: payloadCustomerName,
      customerAddress: form.customerAddress.trim(),
      customerLatitude: form.customerLatitude || null,
      customerLongitude: form.customerLongitude || null,
      customerMapProvider: form.customerMapProvider || null,
      customerMapPoiId: form.customerMapPoiId || null,
      customerMapPoiName: form.customerMapPoiName || null,
      customerMapAddress: form.customerMapAddress || null,
      contactName: payloadContactName,
      contactPhone: payloadContactPhone,
      deviceId: isInstall ? firstInstallDeviceId : primaryTargetDeviceId,
      targetDeviceIds: payloadTargetDeviceIds,
      deviceName: isInstall ? "" : form.deviceName.trim(),
      deviceModel: isInstall ? (firstInstallDevice.inputMode === "manual" ? firstInstallDevice.model.trim() : "") : form.deviceModel.trim(),
      devicePn: isInstall ? (firstInstallDevice.inputMode === "manual" ? firstInstallDevice.pn.trim() : "") : form.devicePn.trim(),
      deviceSerialNo: isInstall ? (firstInstallDevice.inputMode === "manual" ? firstInstallDevice.serialNo.trim() : "") : form.deviceSerialNo.trim(),
      deviceRemark: isInstall ? (firstInstallDevice.inputMode === "manual" ? firstInstallDevice.remark.trim() : "") : form.deviceRemark.trim(),
      installDevices: installDevices.map((device) => ({
        id: device.id,
        inputMode: device.inputMode,
        deviceId: device.deviceId ? Number(device.deviceId) : null,
        model: device.model.trim(),
        pn: device.pn.trim(),
        serialNo: device.serialNo.trim(),
        remark: device.remark.trim(),
      })),
      serviceMode: form.serviceMode,
      serviceType: isOnsite ? payloadServiceType : "other",
      serviceModules: payloadModules,
      timesheetCategory: isOnsite ? null : payloadTimesheetCategory.trim(),
      timesheetSalesperson: form.timesheetSalesperson.trim(),
      priority: form.priority,
      issueDescription: form.issueDescription.trim(),
      internalNote: "",
      departureAt: submitDateTime(form.departureAt),
      actualStartAt: submitDateTime(form.actualStartAt),
      actualEndAt: submitDateTime(form.actualEndAt),
      returnAt: submitDateTime(form.returnAt),
      workContent: form.workContent.trim(),
      workEntries: currentUserId ? [{ engineerId: Number(currentUserId), workContent: form.workContent.trim() }] : [],
      result: isOffice ? null : form.result,
      resultDescription: "",
      customerConfirmName: payloadContactName,
      customerSignatureMode: isOnsite ? form.customerSignatureMode : "onsite",
      customerSignature: isOnsite ? form.customerSignature : "",
      customerSignatureFileId: isOnsite && form.customerSignatureFileId ? Number(form.customerSignatureFileId) : null,
      engineerIds: form.engineerIds.map(Number).filter(Boolean),
      parts: activeParts().map((part) => {
        const actionType = part.actionType || partActionFor(form.serviceMode, payloadServiceType, payloadTimesheetCategory);
        const isNewDevice = part.deviceInputMode === "new";
        // 引用同单其他行新设备的行，提交时展开为被引用行的设备信息；后端按序列号去重只建档一次
        const newDeviceSource = isNewDevice && part.newDeviceRefDraftId
          ? form.parts.find((p) => p.draftId === part.newDeviceRefDraftId) || part
          : part;
        return {
          deviceId: isNewDevice ? null : (part.deviceId ? Number(part.deviceId) : (isInstall ? null : primaryTargetDeviceId)),
          installDeviceDraftId: part.installDeviceDraftId || null,
          actionType,
          partName: part.partName.trim(),
          partNo: part.partNo.trim(),
          quantity: part.quantity || "1",
          unit: part.unit.trim() || "个",
          remark: part.remark.trim(),
          ...(isNewDevice ? {
            newDeviceName: (newDeviceSource.newDeviceName || "").trim(),
            newDeviceModel: (newDeviceSource.newDeviceModel || "").trim(),
            newDeviceSerialNo: (newDeviceSource.newDeviceSerialNo || "").trim(),
            newDeviceRemark: (newDeviceSource.newDeviceRemark || "").trim(),
          } : {}),
        };
      }),
    };
  }

  type MissingField = { label: string; section: string };

  function validateBeforeSubmit(): MissingField[] {
    const missing: MissingField[] = [];
    if (!isOffice && !form.customerId && !form.customerName.trim()) missing.push({ label: "客户名称", section: "customer" });
    if (isOnsite && !form.customerAddress.trim()) missing.push({ label: "客户地址", section: "customer" });
    if (!isOffice && !form.contactName.trim() && !form.customerConfirmName.trim()) missing.push({ label: "客户联系人", section: "customer" });
    if (!isOffice && !form.contactPhone.trim()) missing.push({ label: "客户联系电话", section: "customer" });
    if (isOffice && !form.timesheetCategory.trim()) missing.push({ label: "内勤工作事项", section: "module" });
    if (isInstall) {
      // 安装设备为可选（产品裁决：UI 无必填星号、后端允许空数组），仅对填写了的行做逐行校验
      const installTargets = form.installDevices.filter(installDeviceHasContent);
      installTargets.forEach((device, index) => {
        const deviceLabelText = `安装设备 ${index + 1}`;
        if (device.inputMode === "existing") {
          if (!device.deviceId) missing.push({ label: `${deviceLabelText}关联设备`, section: "asset" });
        } else if (!device.model.trim()) {
          missing.push({ label: `${deviceLabelText}型号`, section: "asset" });
        }
      });
    }
    if (showTargetDeviceFields && !hasOfficeMaterialsModule) {
      const maintenanceTargets = form.targetDevices.filter(targetDeviceHasContent);
      maintenanceTargets.forEach((device, index) => {
        const deviceLabelText = `${isRemote ? "远程目标设备" : "目标设备"} ${index + 1}`;
        if (device.inputMode === "existing") {
          if (!device.deviceId) missing.push({ label: `${deviceLabelText}关联设备`, section: "asset" });
        } else {
          if (!device.model.trim()) missing.push({ label: `${deviceLabelText}型号`, section: "asset" });
          if (!device.serialNo.trim()) missing.push({ label: `${deviceLabelText}序列号`, section: "asset" });
        }
      });
    }
    const invalidPart = activeParts().find((part) => {
      const action = part.actionType || partActionFor(form.serviceMode, form.serviceType, form.timesheetCategory);
      const needsDevice = ["replacement", "installation"].includes(action);
      const installTarget = action === "installation" && isInstall
        ? form.installDevices.find((device) => device.id === part.installDeviceDraftId)
        : null;
      const installTargetReady = Boolean(installTarget && (
        installTarget.inputMode === "existing" ? installTarget.deviceId : installTarget.model.trim()
      ));
      // 备件/部件可现场登记新设备（型号+序列号必填），解决客户设备未录入时无法提交的问题（2026-11-06）
      const newDeviceReady = part.deviceInputMode === "new" && (Boolean(part.newDeviceRefDraftId) || (Boolean(part.newDeviceModel?.trim()) && Boolean(part.newDeviceSerialNo?.trim())));
      return (needsDevice && !part.deviceId && !form.deviceId && !installTargetReady && !newDeviceReady) || !part.partName.trim() || Number(part.quantity || 0) <= 0;
    });
    if (invalidPart) missing.push({ label: "备件或硬件部件明细（关联设备、名称、数量）", section: "asset" });
    const incompleteNewDevice = activeParts().find((part) => part.deviceInputMode === "new" && !part.newDeviceRefDraftId && (!part.newDeviceModel?.trim() || !part.newDeviceSerialNo?.trim()));
    if (incompleteNewDevice) missing.push({ label: "登记新设备的型号与序列号", section: "asset" });
    if (selectedServiceModules.includes("replacement")) {
      const hasReplacementPart = activeParts().some((part) => {
        const action = part.actionType || partActionFor(form.serviceMode, form.serviceType, form.timesheetCategory);
        return action === "replacement" && part.partName.trim() && Number(part.quantity || 0) > 0;
      });
      if (!hasReplacementPart) missing.push({ label: "备件更换明细", section: "asset" });
    }
    if (!form.issueDescription.trim()) missing.push({ label: issueFieldLabel, section: "module" });
    if (!form.workContent.trim()) missing.push({ label: workContentLabel, section: "work" });
    if (!isOffice && !form.result) missing.push({ label: "处理结果", section: "signoff" });
    if (!form.actualStartAt) missing.push({ label: isOnsite ? "到达时间" : "开始时间", section: "work" });
    if (!form.actualEndAt) missing.push({ label: "完成时间", section: "work" });
    if (isOnsite && form.customerSignatureMode !== "electronic" && !form.customerSignature && !form.customerSignatureFileId && !currentOrder?.report?.customerSignatureFileId) {
      missing.push({ label: "客户现场签名或电子签署确认函", section: "signoff" });
    }
    return missing;
  }

  function hasDraftContent() {
    const textFields = [
      form.customerId,
      form.customerName,
      form.customerAddress,
      form.contactName,
      form.contactPhone,
      form.deviceId,
      form.deviceName,
      form.deviceModel,
      form.devicePn,
      form.deviceSerialNo,
      form.deviceRemark,
      form.timesheetCategory,
      form.timesheetSalesperson,
      form.issueDescription,
      form.departureAt,
      form.actualStartAt,
      form.actualEndAt,
      form.returnAt,
      form.workContent,
      form.resultDescription,
      form.customerConfirmName,
      form.customerSignature,
      form.customerSignatureFileId,
    ];
    return textFields.some((value) => String(value || "").trim())
      || form.serviceModules.length > 0
      || form.targetDeviceIds.length > 0
      || form.engineerIds.length > 0
      || form.installDevices.some(installDeviceHasContent)
      || form.targetDevices.some(targetDeviceHasContent)
      || form.parts.some(servicePartHasContent);
  }

  async function saveDraft(silent = false) {
    if (!hasDraftContent()) {
      if (!silent) {
        const message = "请先填写内容后再保存草稿";
        setError(message);
        toast.error(message);
      }
      return;
    }
    setSaving(true);
    setError("");
    try {
      const draftData = await api.put("/service-orders/draft/self-report", {
        serviceOrderId: id ? Number(id) : null,
        draftKey: !id && currentCreateDraftKey ? currentCreateDraftKey : undefined,
        payload: form,
        clientUpdatedAt: new Date().toISOString(),
      });
      const savedDraftKey = String(draftData?.item?.draftKey || currentCreateDraftKey || "").trim();
      if (!id && savedDraftKey) setCurrentCreateDraftKey(savedDraftKey);
      const savedAt = new Date().toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
      setDraftSavedAt(savedAt);
      if (!silent) {
        toast.success(`草稿已保存：${savedAt}`);
        setPreviewOrder(null);
        navigate("/service-report", { replace: true });
      }
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "草稿保存失败");
    } finally {
      setSaving(false);
    }
  }

  async function uploadOrderFiles(orderId: string | number) {
    const entries = ([
      ["support_config", supportConfigFiles],
      ["site_photo", sitePhotoFiles],
      ["screenshot_log", screenshotLogFiles],
      ["inspection_document", inspectionFiles],
      ["office_document", officeDocumentFiles],
    ] as Array<[AttachmentPurpose, File[]]>).filter(([, files]) => files.length);
    if (!entries.length) return;
    for (const [, files] of entries) {
      const fileError = validateFiles(files);
      if (fileError) throw new Error(fileError);
    }
    setUploadingFiles(true);
    try {
      for (const [purpose, files] of entries) {
        for (const file of files) {
          const data = new FormData();
          data.append("file", file);
          data.append("ownerType", "service_order");
          data.append("ownerId", String(orderId));
          data.append("purpose", purpose);
          data.append("mine", "1");
          await api.postForm("/files", data);
        }
      }
      setSupportConfigFiles([]);
      setSitePhotoFiles([]);
      setScreenshotLogFiles([]);
      setInspectionFiles([]);
      setOfficeDocumentFiles([]);
    } finally {
      setUploadingFiles(false);
    }
  }

  async function openPreviewOrder(order: ServiceOrder) {
    setPreviewOrder(order);
    setPreviewError("");
    if (!order.id) return;
    setPreviewLoading(true);
    try {
      const data = await api.get(`/service-orders/${order.id}?mine=1`);
      const detail = data?.item as ServiceOrder | undefined;
      if (detail) {
        setPreviewOrder((current) => (
          current && String(current.id) === String(order.id) ? { ...order, ...detail } : current
        ));
      }
    } catch (err) {
      setPreviewError(err instanceof Error ? err.message : "加载工单详情失败");
    } finally {
      setPreviewLoading(false);
    }
  }

  function closePreviewOrder() {
    setPreviewOrder(null);
    if (searchParams.has("preview")) {
      const next = new URLSearchParams(searchParams);
      next.delete("preview");
      setSearchParams(next, { replace: true });
    }
  }

  // 深链：/service-report?preview=<id> 直接打开工单预览
  const previewFromParamRef = useRef("");
  useEffect(() => {
    const previewId = searchParams.get("preview") || "";
    if (!previewId) {
      previewFromParamRef.current = "";
      return;
    }
    if (previewFromParamRef.current === previewId) return;
    if (previewOrder && String(previewOrder.id) === previewId) return;
    previewFromParamRef.current = previewId;
    void openPreviewOrder({ id: previewId } as ServiceOrder);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchParams]);

  async function submit() {
    const missing = validateBeforeSubmit();
    if (missing.length) {
      setError(`请先补充必填项：${missing.map((item) => item.label).join("、")}`);
      // 平滑滚动到第一个缺填分区，方便直接补录
      document.getElementById(`report-section-${missing[0].section}`)?.scrollIntoView({ behavior: "smooth", block: "start" });
      return;
    }
    setSaving(true);
    setError("");
    try {
      const resolvedTargetDeviceIds = await resolveTargetDevicesForSubmit();
      const payload = buildPayload(resolvedTargetDeviceIds);
      // 若上一次提交已成功建单但后续步骤失败,复用该 id 走更新,杜绝重复建单
      const existingOrderId = id || createdOrderIdRef.current;
      let submittedOrderId = existingOrderId || currentOrder?.id || "";
      let erpSync: { status: string; calNbr?: number; reused?: boolean; error?: string } | null = null;
      if (existingOrderId) {
        await uploadOrderFiles(existingOrderId);
        const updated = await api.put(`/service-orders/${existingOrderId}/self-report`, payload);
        erpSync = updated?.erpSync || null;
      } else {
        const created = await api.post("/service-orders/self-report", payload);
        submittedOrderId = created?.id || "";
        erpSync = created?.erpSync || null;
        // 记住已建工单:此后任何步骤失败,重试都走更新而非再次 POST
        if (submittedOrderId) createdOrderIdRef.current = String(submittedOrderId);
        if (submittedOrderId) await uploadOrderFiles(submittedOrderId);
      }
      const draftDeleteQuery = id
        ? `?serviceOrderId=${id}`
        : currentCreateDraftKey
          ? `?draftKey=${encodeURIComponent(currentCreateDraftKey)}`
          : "";
      if (draftDeleteQuery) {
        await api.delete(`/service-orders/draft/self-report${draftDeleteQuery}`).catch(() => {});
      }
      const shouldCreateSignatureRequest = isOnsite
        && form.customerSignatureMode === "electronic"
        && !form.customerSignature
        && !form.customerSignatureFileId
        && !currentOrder?.report?.customerSignatureFileId;
      if (shouldCreateSignatureRequest && submittedOrderId) {
        setSignatureRequestOrderId(submittedOrderId);
        try {
          await createCustomerSignatureRequest(submittedOrderId, false);
          createdOrderIdRef.current = "";
          toast.success("服务记录已提交，等待客户签署");
        } catch (linkError) {
          setError(linkError instanceof Error ? `服务记录已提交，但签署链接生成失败：${linkError.message}` : "服务记录已提交，但签署链接生成失败");
        }
        return;
      }
      createdOrderIdRef.current = "";
      // ERP 完工回写结果提示（2026-12-23 徐需求：提交后显示同步结果）
      if (erpSync?.status === "success" && erpSync.calNbr) {
        toast.success(`服务记录已提交，已同步 ERP（ERP报修单号 ${erpSync.calNbr}）`);
        setPreviewOrder(null);
        navigate("/service-report", { replace: true });
      } else if (erpSync?.status === "queued") {
        // 链路类故障（连不上 ERP）：提交成功入队待同步，恢复后自动回填 ERP 报修单号，工程师无感
        toast.info("服务记录已提交，待同步 ERP（链路恢复后自动同步，报修单号将自动回填）");
        setPreviewOrder(null);
        navigate("/service-report", { replace: true });
      } else if (erpSync?.status === "failed") {
        // 确定性失败（数据类）：留在本页显示原因，修正后重按提交走更新路径重试
        setError(`服务记录已提交，但 ERP 同步失败：${erpSync.error || "未知原因"}`);
      } else {
        toast.success("服务记录已提交");
        setPreviewOrder(null);
        navigate("/service-report", { replace: true });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "提交失败");
    } finally {
      setSaving(false);
    }
  }

  /** 移动端工单卡片（ResponsiveList renderCard 用），字段/操作与桌面行一致 */
  /** 手机专属卡片（<md）：层析清晰——编号+状态 / 客户+模式 / 内容两行 / 工程师+时间 / 操作 */
  function renderReportOrderCard(order: ServiceOrder) {
    const mode = normalizeMode(order.serviceMode);
    const modeLabel = MODE_OPTIONS.find((item) => item.value === mode)?.label || mode;
    const workflowStatus = order.workflowStatus || order.status || "";
    const statusLabel = orderStatusLabel(order.workflowStatus || order.status, order.displayStatus);
    const canExportRecord = canExportServiceRecord(order);
    const isExportingRecord = exportingOrderId === order.id;
    const canDeleteRecord = canDeleteServiceOrder(order);
    const canCancelRecord = canCancelServiceOrder(order);
    const canRemoveOrCancelRecord = canDeleteRecord || canCancelRecord;
    const isDeletingRecord = deletingOrderId === order.id;
    const destructiveActionLabel = canDeleteRecord ? "删除" : "作废";
    const serviceTime = reportOrderServiceTime(order);
    const startRaw = serviceTime.start && serviceTime.start !== "-" ? serviceTime.start : "";
    const endRaw = serviceTime.end && serviceTime.end !== "-" ? serviceTime.end : "";
    const startDay = startRaw.length >= 10 ? startRaw.slice(5, 10) : "";
    const endDay = endRaw.length >= 10 ? endRaw.slice(5, 10) : "";
    const startClock = startRaw.length >= 16 ? startRaw.slice(11, 16) : startRaw;
    const endClock = endRaw.length >= 16 ? endRaw.slice(11, 16) : endRaw;
    const timeRange = startRaw && endRaw
      ? (startDay && endDay && startDay !== endDay
          ? `${startDay} ${startClock}~${endDay} ${endClock}`
          : `${startDay ? `${startDay} ` : ""}${startClock}~${endClock}`)
      : startRaw || endRaw || "—";
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => openPreviewOrder(order)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            openPreviewOrder(order);
          }
        }}
        className="group cursor-pointer space-y-1 select-none active:bg-muted/40"
      >
        {/* 首行：客户名 + 状态 */}
        <div className="flex items-center justify-between gap-2">
          <span title={order.customerName || "未填写客户"} className="min-w-0 truncate text-sm font-semibold leading-5 text-foreground">{order.customerName || "未填写客户"}</span>
          <span className="shrink-0">{statusIndicator(workflowStatus, statusLabel)}</span>
        </div>
        {/* 次行：模式胶囊 + 单行紧凑内容 */}
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 rounded bg-muted px-1.5 py-0 text-[11px] font-medium leading-[18px] text-muted-foreground">{modeLabel}</span>
          <span title={reportOrderMainContent(order)} className="min-w-0 flex-1 truncate text-[13px] leading-5 text-muted-foreground">{reportOrderMainContent(order)}</span>
        </div>
        {/* 末行：工程师 · 日期时段 + 操作菜单 */}
        <div className="flex items-center justify-between gap-2 pt-0.5 text-xs leading-4 text-muted-foreground">
          <div className="flex min-w-0 items-center gap-1.5 tabular-nums">
            <span className="min-w-0 truncate" title={reportOrderEngineerText(order)}>{reportOrderEngineerText(order)}</span>
            <span className="text-muted-foreground/40">·</span>
            <span className="shrink-0">{timeRange}</span>
          </div>
          {canExportRecord || canRemoveOrCancelRecord ? (
            <span className="-my-1.5 -mr-1 shrink-0" onClick={(event) => event.stopPropagation()}>{renderReportOrderActions(order)}</span>
          ) : null}
        </div>
      </div>
    );
  }

  /** 工单操作菜单（桌面表格与手机卡片共用）：导出 PDF / 分享 PDF / 删除或作废 */
  function renderReportOrderActions(order: ServiceOrder) {
    const canExportRecord = canExportServiceRecord(order);
    const isExportingRecord = exportingOrderId === order.id;
    const canDeleteRecord = canDeleteServiceOrder(order);
    const canCancelRecord = canCancelServiceOrder(order);
    const canRemoveOrCancelRecord = canDeleteRecord || canCancelRecord;
    const isDeletingRecord = deletingOrderId === order.id;
    const destructiveActionLabel = canDeleteRecord ? "删除" : "作废";
    return (
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-95 disabled:opacity-40"
            title="工单操作"
            aria-label="工单操作"
            disabled={isExportingRecord || isDeletingRecord}
          >
            {isExportingRecord || isDeletingRecord ? <span className="btn-loader" aria-hidden="true" /> : <MoreHorizontal className="h-4 w-4" />}
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            onSelect={() => {
              if (!canExportRecord || exportingOrderId) return;
              downloadServiceRecordPdf(order);
            }}
            disabled={!canExportRecord || Boolean(exportingOrderId)}
          >
            <Download className="h-4 w-4" />
            导出 PDF
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={() => {
              if (!canExportRecord || exportingOrderId) return;
              shareServiceRecordPdf(order);
            }}
            disabled={!canExportRecord || Boolean(exportingOrderId)}
          >
            <Share2 className="h-4 w-4" />
            分享 PDF
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            variant="destructive"
            onSelect={() => {
              if (!canRemoveOrCancelRecord || deletingOrderId) return;
              if (canDeleteRecord) {
                deleteServiceOrder(order);
                return;
              }
              cancelServiceOrder(order);
            }}
            disabled={!canRemoveOrCancelRecord || Boolean(deletingOrderId)}
          >
            {canDeleteRecord ? <Trash2 className="h-4 w-4" /> : <X className="h-4 w-4" />}
            {destructiveActionLabel}工单
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    );
  }

  /** C 款精简表格（复刻工单处理）：客户 · 内容/模式 · 工程师/时间 · 状态 · 操作 */
  function renderReportOrderList(orderList: ServiceOrder[], emptyText: string) {
    const displayEmptyText = !loading && filtersActive ? "无匹配当前筛选的结果" : emptyText;
    return (
      <div className="min-h-[220px]">
        {loading ? (
          <div className="flex min-h-[220px] items-center justify-center gap-2 text-sm text-muted-foreground">
            <span className="btn-loader" aria-hidden="true" />
            正在加载工单…
          </div>
        ) : orderList.length ? (
          <div className="oms-effect-panel max-md:overflow-hidden max-md:rounded-xl max-md:border max-md:bg-card">
          <ResponsiveList items={orderList} keyExtractor={(order) => order.id} renderCard={renderReportOrderCard} breakpoint="md" contentClassName="px-3 py-2.5">
            <table className="w-full table-fixed caption-bottom text-sm">
              <colgroup>
                <col className="w-[20%]" />
                <col className="w-[30%]" />
                <col className="w-[18%]" />
                <col className="w-[14%]" />
                <col className="w-[18%]" />
              </colgroup>
              <TableHeader className="text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                <TableRow>
                  <TableHead>客户</TableHead>
                  <TableHead>服务内容 / 模式</TableHead>
                  <TableHead>工程师 / 服务时间</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {orderList.map((order, rowIndex) => {
                  const mode = normalizeMode(order.serviceMode);
                  const modeLabel = MODE_OPTIONS.find((item) => item.value === mode)?.label || mode;
                  const workflowStatus = order.workflowStatus || order.status || "";
                  const statusLabel = orderStatusLabel(order.workflowStatus || order.status, order.displayStatus);
                  const canExportRecord = canExportServiceRecord(order);
                  const isExportingRecord = exportingOrderId === order.id;
                  const canDeleteRecord = canDeleteServiceOrder(order);
                  const canCancelRecord = canCancelServiceOrder(order);
                  const canRemoveOrCancelRecord = canDeleteRecord || canCancelRecord;
                  const isDeletingRecord = deletingOrderId === order.id;
                  const destructiveActionLabel = canDeleteRecord ? "删除" : "作废";
                  const serviceTime = reportOrderServiceTime(order);
                  const engineerName = reportOrderEngineerText(order);
                  const engineerFilterText = reportOrderEngineerText(order, "");
                  return (
                    <TableRow
                      key={order.id}
                      role="button"
                      tabIndex={0}
                      className="list-row-enter cursor-pointer hover:relative hover:z-10"
                      style={{ animationDelay: `${Math.min(rowIndex * 40, 400)}ms` }}
                      onClick={() => openPreviewOrder(order)}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          openPreviewOrder(order);
                        }
                      }}
                    >
                      <TableCell className="min-w-0">
                        <div className="min-w-0">
                          <button
                            type="button"
                            className="block max-w-full truncate text-left text-sm font-semibold transition-colors hover:text-primary hover:underline"
                            title={`按客户筛选：${order.customerName || "未填写客户"}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (order.customerName) setSearchQuery(order.customerName);
                            }}
                          >
                            {order.customerName || "未填写客户"}
                          </button>
                        </div>
                      </TableCell>
                      <TableCell className="min-w-0">
                        <div className="min-w-0">
                          <div className="truncate font-medium" title={reportOrderMainContent(order)}>{reportOrderMainContent(order)}</div>
                          <div className="mt-0.5">{modeIndicator(mode, modeLabel)}</div>
                        </div>
                      </TableCell>
                      <TableCell className="min-w-0">
                        <div className="min-w-0 text-xs">
                          <button
                            type="button"
                            className="block max-w-full truncate text-left transition-colors hover:text-primary hover:underline disabled:cursor-default disabled:text-current disabled:no-underline"
                            title={`按工程师筛选：${engineerFilterText}`}
                            disabled={!engineerFilterText}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (engineerFilterText) setSearchQuery(engineerFilterText);
                            }}
                          >
                            {engineerName}
                          </button>
                          <div className="group relative inline-block max-w-full">
                            <div className="cursor-default truncate text-muted-foreground">{(() => {
                              const sd = (serviceTime.start || "").split(" ")[0] || "-";
                              const ed = (serviceTime.end || "").split(" ")[0];
                              return ed && ed !== sd ? `${sd} ~ ${ed}` : sd;
                            })()}</div>
                            <ServiceTimeHoverCard
                              serviceMode={order.serviceMode}
                              departureAt={order.report?.departureAt}
                              arriveAt={order.report?.actualStartAt}
                              leaveAt={order.report?.actualEndAt}
                              returnAt={order.report?.returnAt}
                            />
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{statusIndicator(workflowStatus, statusLabel)}</TableCell>
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        {renderReportOrderActions(order)}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </table>
          </ResponsiveList>
          </div>
        ) : (
          <div className="flex min-h-[220px] items-center justify-center text-center text-sm text-muted-foreground">{displayEmptyText}</div>
        )}
      </div>
    );
  }

  /** 移动端草稿卡片 */
  /** 草稿卡片（并入'服务记录'tab,与已完成工单卡视觉统一）：客户名+灰'草稿'徽标 / 模式+内容 / 工程师+更新时间 / ⋯菜单 */
  function renderDraftCard(draftItem: CreateDraftItem) {
    const createDraft = draftItem.payload;
    const draftMode = normalizeMode(createDraft.serviceMode);
    const draftModeLabel = MODE_OPTIONS.find((item) => item.value === draftMode)?.label || draftMode;
    const draftRoute = `/service-report/new?mode=${draftMode}&draft=1&draftKey=${encodeURIComponent(draftItem.draftKey)}`;
    const draftEngineerNames = createDraft.engineerIds?.length
      ? engineers
          .filter((engineer) => createDraft.engineerIds.includes(String(engineer.id)))
          .map(optionLabel)
          .filter(Boolean)
      : [];
    const draftEngineerText = draftEngineerNames.length
      ? draftEngineerNames.join("、")
      : user?.realName || user?.username || user?.name || "本人草稿";
    const updatedText = formatDateTime(draftItem.updatedAt || draftItem.createdAt || "");
    const timeShort = (value: string) => (value.length >= 16 ? value.slice(5, 16) : value);
    return (
      <div
        role="button"
        tabIndex={0}
        onClick={() => navigate(draftRoute)}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            navigate(draftRoute);
          }
        }}
        className="group cursor-pointer space-y-1 select-none active:bg-muted/40"
      >
        <div className="flex items-center justify-between gap-2">
          <span title={createDraft.customerName || "未填写客户"} className="min-w-0 truncate text-sm font-semibold leading-5 text-foreground">{createDraft.customerName || "未填写客户"}</span>
          <span className="shrink-0">{indicatorSpan(Pencil, "text-slate-400", "草稿")}</span>
        </div>
        <div className="flex items-center gap-1.5">
          <span className="shrink-0 rounded bg-muted px-1.5 py-0 text-[11px] font-medium leading-[18px] text-muted-foreground">{draftModeLabel}</span>
          <span title={compactDraftLabel(createDraft)} className="min-w-0 flex-1 truncate text-[13px] leading-5 text-muted-foreground">{compactDraftLabel(createDraft)}</span>
        </div>
        <div className="flex items-center justify-between gap-2 pt-0.5 text-xs leading-4 text-muted-foreground">
          <div className="flex min-w-0 items-center gap-1.5 tabular-nums">
            <span className="min-w-0 truncate" title={draftEngineerText}>{draftEngineerText}</span>
            <span className="text-muted-foreground/40">·</span>
            <span className="shrink-0">更新于 {timeShort(updatedText)}</span>
          </div>
          <span className="-my-1.5 -mr-1 shrink-0" onClick={(event) => event.stopPropagation()}>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  className="inline-flex h-8 w-8 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:scale-95 disabled:opacity-40"
                  title="草稿操作"
                  aria-label="草稿操作"
                  disabled={deletingDraft}
                >
                  {deletingDraft ? <span className="btn-loader" aria-hidden="true" /> : <MoreHorizontal className="h-4 w-4" />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onSelect={() => navigate(draftRoute)}>
                  <PenLine className="h-4 w-4" />
                  继续编辑
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  variant="destructive"
                  onSelect={() => deleteCreateDraft(draftItem.draftKey)}
                  disabled={deletingDraft}
                >
                  <Trash2 className="h-4 w-4" />
                  删除草稿
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </span>
        </div>
      </div>
    );
  }

  /** 草稿列表：同款 C 款表格 */
  function renderDraftsList() {
    return (
      <div>
        {filteredCreateDrafts.length ? (
          <div className="max-lg:overflow-hidden max-lg:rounded-xl max-lg:border max-lg:border-rose-200/80 max-lg:bg-card">
          <ResponsiveList items={filteredCreateDrafts} keyExtractor={(item) => item.draftKey} renderCard={renderDraftCard} contentClassName="px-3 py-2.5">
            <table className="w-full table-fixed caption-bottom text-sm">
              <colgroup>
                <col className="w-[20%]" />
                <col className="w-[30%]" />
                <col className="w-[18%]" />
                <col className="w-[14%]" />
                <col className="w-[18%]" />
              </colgroup>
              <TableHeader className="text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                <TableRow>
                  <TableHead>客户 / 更新时间</TableHead>
                  <TableHead>服务内容 / 模式</TableHead>
                  <TableHead>工程师 / 服务时间</TableHead>
                  <TableHead>状态</TableHead>
                  <TableHead>操作</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredCreateDrafts.map((draftItem, rowIndex) => {
                  const createDraft = draftItem.payload;
                  const draftMode = normalizeMode(createDraft.serviceMode);
                  const draftModeLabel = MODE_OPTIONS.find((item) => item.value === draftMode)?.label || draftMode;
                  const explicitDraftModules = Array.isArray(createDraft.serviceModules)
                    ? createDraft.serviceModules.filter(isServiceModuleId)
                    : null;
                  const draftHasSelectedModules = draftMode === "office"
                    || (explicitDraftModules ? explicitDraftModules.length > 0 : normalizeServiceModules(createDraft, draftMode).length > 0);
                  const draftItemLabels = draftHasSelectedModules ? serviceItemLabels(createDraft) : ["未选择模块"];
                  const draftRoute = `/service-report/new?mode=${draftMode}&draft=1&draftKey=${encodeURIComponent(draftItem.draftKey)}`;
                  const draftEngineerNames = createDraft.engineerIds?.length
                    ? engineers
                        .filter((engineer) => createDraft.engineerIds.includes(String(engineer.id)))
                        .map(optionLabel)
                        .filter(Boolean)
                    : [];
                  const draftEngineerText = draftEngineerNames.length
                    ? draftEngineerNames.join("、")
                    : user?.realName || user?.username || user?.name || "本人草稿";
                  const draftStart = formatDateTime(createDraft.actualStartAt || createDraft.departureAt);
                  const draftEnd = formatDateTime(createDraft.actualEndAt || createDraft.returnAt);
                  return (
                    <TableRow
                      key={draftItem.draftKey}
                      role="button"
                      tabIndex={0}
                      className="list-row-enter cursor-pointer hover:relative hover:z-10"
                      style={{ animationDelay: `${Math.min(rowIndex * 40, 400)}ms` }}
                      onClick={() => navigate(draftRoute)}
                      onKeyDown={(event) => {
                        if (event.target !== event.currentTarget) return;
                        if (event.key === "Enter" || event.key === " ") {
                          event.preventDefault();
                          navigate(draftRoute);
                        }
                      }}
                    >
                      <TableCell className="min-w-0">
                        <div className="min-w-0">
                          <button
                            type="button"
                            className="block max-w-full truncate text-left text-sm font-semibold transition-colors hover:text-primary hover:underline"
                            title={`按客户筛选：${createDraft.customerName || "未填写客户"}`}
                            onClick={(event) => {
                              event.stopPropagation();
                              if (createDraft.customerName) setSearchQuery(createDraft.customerName);
                            }}
                          >
                            {createDraft.customerName || "未填写客户"}
                          </button>
                          <div className="truncate text-xs text-muted-foreground">
                            更新于 {formatDateTime(draftItem.updatedAt || draftItem.createdAt)}
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="min-w-0">
                        <div className="min-w-0">
                          <div className="truncate font-medium" title={compactDraftLabel(createDraft)}>{compactDraftLabel(createDraft)}</div>
                          <div className="mt-0.5 flex min-w-0 items-center gap-1.5">
                            {modeIndicator(draftMode, draftModeLabel)}
                            <span title={draftItemLabels.join("、")} className="truncate text-xs text-muted-foreground">{draftItemLabels.join("、")}</span>
                          </div>
                        </div>
                      </TableCell>
                      <TableCell className="min-w-0">
                        <div className="min-w-0 text-xs">
                          <div title={draftEngineerText} className="truncate">{draftEngineerText}</div>
                          <div className="group relative inline-block max-w-full">
                            <div className="cursor-default truncate text-muted-foreground">{(() => {
                              const sd = (draftStart || "").split(" ")[0] || "-";
                              const ed = (draftEnd || "").split(" ")[0];
                              return ed && ed !== sd ? `${sd} ~ ${ed}` : sd;
                            })()}</div>
                            <ServiceTimeHoverCard
                              serviceMode={createDraft.serviceMode}
                              departureAt={createDraft.departureAt}
                              arriveAt={createDraft.actualStartAt}
                              leaveAt={createDraft.actualEndAt}
                              returnAt={createDraft.returnAt}
                            />
                          </div>
                        </div>
                      </TableCell>
                      <TableCell>{indicatorSpan(Pencil, "text-slate-400", "草稿")}</TableCell>
                      <TableCell onClick={(event) => event.stopPropagation()}>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              className="inline-flex h-6 w-6 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground disabled:opacity-40"
                              title="草稿操作"
                              aria-label="草稿操作"
                              disabled={deletingDraft}
                            >
                              {deletingDraft ? <span className="btn-loader" aria-hidden="true" /> : <MoreHorizontal className="h-4 w-4" />}
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent align="end">
                            <DropdownMenuItem onSelect={() => navigate(draftRoute)}>
                              <PenLine className="h-4 w-4" />
                              继续编辑
                            </DropdownMenuItem>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => deleteCreateDraft(draftItem.draftKey)}
                              disabled={deletingDraft}
                            >
                              <Trash2 className="h-4 w-4" />
                              删除草稿
                            </DropdownMenuItem>
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </table>
          </ResponsiveList>
          </div>
        ) : (
          <div className="flex min-h-[120px] items-center justify-center text-center text-sm text-muted-foreground">
            {filtersActive ? "无匹配当前筛选的结果" : "暂无草稿"}
          </div>
        )}
      </div>
    );
  }

  if (!isFormRoute) {
    return (
      <>
        <div className="mx-auto flex w-full max-w-7xl flex-col gap-2 px-3 py-2.5 sm:gap-5 sm:p-6">
          <div className="flex flex-row items-center justify-between gap-2 md:items-end">
            <div className="min-w-0">
              <div className="hidden text-sm text-muted-foreground sm:block">管理工作台 / 工单填写</div>
              <h1 className="truncate text-lg font-semibold tracking-normal text-foreground sm:mt-1 sm:text-2xl">工单填写</h1>
            </div>
            <Button
              size="icon"
              variant="outline"
              className="h-8 w-8 shrink-0 rounded-lg sm:hidden"
              onClick={loadHome}
              disabled={loading}
              aria-label="刷新工单"
            >
              {loading ? <span className="btn-loader" aria-hidden="true" /> : <RotateCcw className="h-3.5 w-3.5" />}
            </Button>
            <Button className="hidden h-10 shrink-0 px-3 sm:inline-flex" variant="outline" onClick={loadHome} disabled={loading}>
              {loading ? <span className="btn-loader" aria-hidden="true" /> : <RotateCcw className="h-4 w-4" />}
              刷新
            </Button>
          </div>

          <ErrorToast message={error} />
          <InlineError message={error} />

          {/* 手机端改为紧凑横向新建胶囊（省去方块留白）；桌面端保持原三宫格大卡片 */}
          <div className="grid grid-cols-3 gap-2 md:gap-2.5">
            {MODE_OPTIONS.map((mode) => {
              const Icon = mode.icon;
              return (
                <button
                  key={mode.value}
                  type="button"
                  data-effect-card="interactive"
                  onClick={() => navigate(`/service-report/new?mode=${mode.value}`)}
                  className="flex h-9 flex-row items-center justify-center gap-1.5 rounded-xl border bg-card px-2 text-center shadow-xs transition-colors hover:border-primary hover:bg-primary/5 active:scale-[0.98] sm:h-auto sm:min-h-[112px] sm:flex-col sm:items-start sm:justify-start sm:gap-3 sm:rounded-lg sm:p-4 sm:text-left sm:shadow-sm md:flex-row"
                >
                  <span className="flex h-5 w-5 shrink-0 items-center justify-center rounded bg-primary/10 text-primary sm:h-10 sm:w-10 sm:rounded-md">
                    <Icon className="h-3.5 w-3.5 sm:h-5 sm:w-5" />
                  </span>
                  <span className="min-w-0">
                    <span title={`新建${mode.label}服务记录`} className="block truncate text-[13px] font-semibold text-foreground sm:hidden">+{mode.label}</span>
                    <span className="hidden truncate text-base font-semibold text-foreground sm:block" title={`新建${mode.label}服务记录`}>新建{mode.label}服务记录</span>
                    <span className="mt-1 hidden text-sm leading-5 text-muted-foreground sm:block">{mode.description}</span>
                  </span>
                </button>
              );
            })}
          </div>

          {/* 手机端单行搜索 + 日期胶囊（省去三行外框卡片）；桌面端保留原筛选卡片 */}
          <div className="flex items-center gap-2 sm:hidden">
            <div className="relative min-w-0 flex-1">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="h-9 rounded-xl border-border bg-card pl-8 pr-7 text-sm shadow-xs"
                placeholder="搜索客户 / 单号 / 内容 / 工程师"
                aria-label="全文搜索工单与草稿"
                value={searchQuery}
                onChange={(event) => setSearchQuery(event.target.value)}
              />
              {searchQuery ? (
                <button
                  type="button"
                  aria-label="清空搜索"
                  onClick={() => setSearchQuery("")}
                  className="absolute right-1.5 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              ) : null}
            </div>
            <div className="shrink-0">
              <DateRangePicker
                compact
                start={startDate}
                end={endDate}
                onChange={(nextStart, nextEnd) => { setStartDate(nextStart); setEndDate(nextEnd); }}
                placeholder="服务日期范围"
                ariaLabel="服务日期范围"
              />
            </div>
          </div>

          <Card className="hidden sm:flex">
            <CardContent className="p-3 sm:p-4">
              <div className="flex flex-wrap items-end gap-2 sm:gap-3">
                <div className="relative min-w-0 flex-1 basis-[260px]">
                  <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                  <Input
                    className="pl-9"
                    placeholder="搜索客户 / 工单编号 / 服务内容 / 工程师"
                    aria-label="全文搜索工单与草稿"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                  />
                </div>
                <div className="min-w-0 w-full sm:w-[240px]">
                  <DateRangePicker
                    start={startDate}
                    end={endDate}
                    onChange={(nextStart, nextEnd) => { setStartDate(nextStart); setEndDate(nextEnd); }}
                    placeholder="服务日期范围"
                    ariaLabel="服务日期范围"
                  />
                </div>
                <Button
                  className="h-9 shrink-0 whitespace-nowrap px-2.5 sm:px-3"
                  variant="outline"
                  onClick={() => { setSearchQuery(""); setStartDate(""); setEndDate(""); }}
                >
                  <RotateCcw className="mr-1.5 h-4 w-4" />
                  重置
                </Button>
              </div>
            </CardContent>
          </Card>

          {/* 顶部平滑滑动下划线 Tab：桌面与手机共用 */}
          <ReportSlidingTabs
            activeTab={reportTab}
            recordsCount={createDrafts.length + filledOrders.length}
            dispatchCount={dispatchOrders.length}
            onSelect={setReportTab}
          />

          {/* 列表主体：按当前 tab 渲染（桌面与手机共用同一数据源与无限下拉） */}
          <div className="min-h-[220px]">
            {loading ? (
              <div className="flex min-h-[220px] items-center justify-center gap-2 text-sm text-muted-foreground">
                <span className="btn-loader" aria-hidden="true" />
                正在加载工单…
              </div>
            ) : reportTab === "dispatch" ? (
              renderReportOrderList(dispatchOrders, "暂无派单待处理工单")
            ) : (
              <div className="space-y-2.5 sm:space-y-4">
                {filteredCreateDrafts.length ? (
                  <section>
                    <h3 className="flex items-center gap-1.5 px-1 pb-1 pt-0.5 text-xs font-semibold text-rose-600 sm:pb-1.5 sm:pt-1">
                      <Pencil className="h-3.5 w-3.5" />
                      草稿 · 未提交 ({filteredCreateDrafts.length})
                    </h3>
                    {renderDraftsList()}
                  </section>
                ) : null}
                {filledOrders.length ? (
                  <section>
                    <h3 className={`${filteredCreateDrafts.length ? "flex" : "hidden sm:flex"} items-center gap-1.5 px-1 pb-1 pt-0.5 text-xs font-semibold text-muted-foreground sm:pb-1.5 sm:pt-1`}>
                      <ClipboardCheck className="h-3.5 w-3.5" />
                      已完成 ({filledOrders.length})
                    </h3>
                    {renderReportOrderList(filledOrders, "")}
                  </section>
                ) : null}
                {!filteredCreateDrafts.length && !filledOrders.length ? (
                  <div className="flex min-h-[160px] items-center justify-center text-sm text-muted-foreground">
                    {filtersActive ? "无匹配当前筛选的结果" : "暂无服务记录"}
                  </div>
                ) : null}
              </div>
            )}
          </div>

        </div>

        <DetailDrawer open={Boolean(previewOrder)} onOpenChange={(open) => {
          if (!open) {
            closePreviewOrder();
            setPreviewError("");
            setPreviewLoading(false);
            clearAttachmentPreview();
          }
        }}>
          <DetailDrawerContent size="lg">
            <DetailDrawerHeader>
              <div className="flex flex-wrap items-center gap-2">
                <DetailDrawerTitle className="font-mono tracking-tight">
                  {previewOrder ? reportOrderDisplayId(previewOrder) : "服务记录预览"}
                </DetailDrawerTitle>
                {previewOrder ? statusIndicator(previewOrder.workflowStatus || previewOrder.status || "", orderStatusLabel(previewOrder.workflowStatus || previewOrder.status, previewOrder.displayStatus)) : null}
              </div>
              {previewOrder ? (() => {
                const mode = normalizeMode(previewOrder.serviceMode);
                const modeLabel = MODE_OPTIONS.find((item) => item.value === mode)?.label || mode;
                const serviceLabels = serviceItemLabels(previewOrder);
                return (
                  <>
                    <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                      {modeIndicator(mode, modeLabel)}
                      {serviceLabels.length ? serviceLabels.map((label) => {
                        const conf = serviceItemIndicator(label, previewOrder.serviceType);
                        return <span key={label}>{indicatorSpan(conf.icon, conf.color, label)}</span>;
                      }) : null}
                    </div>
                    <DetailDrawerDescription className="line-clamp-2">
                      {`${displayText(previewOrder.customerName, "未填写客户")} · ${reportOrderPreviewSummary(previewOrder)}`}
                    </DetailDrawerDescription>
                  </>
                );
              })() : null}
            </DetailDrawerHeader>

            <DetailDrawerSplit>
              {previewOrder ? (() => {
                const mode = normalizeMode(previewOrder.serviceMode);
                const serviceTime = reportOrderServiceTime(previewOrder);
                const serviceTimeText = serviceTime.start === "-" && serviceTime.end === "-" ? "" : `${serviceTime.start} 至 ${serviceTime.end}`;
                // 2026-11-12 佬反馈：备件更换登记的新设备会同时进目标设备（反向联动）和安装设备（来源标记），
                // 概要里同一台设备重复展示——非安装工单下，安装设备区过滤掉已在目标设备里的设备
                const installedDeviceAll = previewOrder.installedDevices || [];
                const targetDeviceRows = previewOrder.targetDevices?.length
                  ? previewOrder.targetDevices
                  : previewOrder.deviceName || previewOrder.deviceModel || previewOrder.deviceSerialNo
                    ? [{
                        id: previewOrder.deviceId,
                        name: previewOrder.deviceName,
                        model: previewOrder.deviceModel,
                        pn: previewOrder.devicePn,
                        serialNo: previewOrder.deviceSerialNo,
                        remark: previewOrder.deviceRemark,
                      }]
                    : [];
                const targetDeviceIdSet = new Set(targetDeviceRows.map((device) => Number(device?.id)).filter(Boolean));
                const installedDeviceRows = previewOrder.serviceType === "install"
                  ? installedDeviceAll
                  : installedDeviceAll.filter((device) => !device?.id || !targetDeviceIdSet.has(Number(device.id)));
                const partRows = (previewOrder.parts || []).filter((part) => (
                  [part.deviceName, part.partName || part.part_name, part.partNo || part.part_no, part.quantity, part.unit, part.remark]
                    .some((value) => String(value || "").trim())
                ));
                const fileRows = previewOrder.files || [];
                const photoFiles = fileRows.filter((file) => file.purpose === "site_photo");
                const documentFiles = fileRows.filter((file) => file.purpose === "inspection_document");
                const otherFiles = fileRows.filter((file) => !["site_photo", "inspection_document"].includes(String(file.purpose || "")));
                const workContent = previewOrder.report?.workContent
                  || (previewOrder.report?.workEntries || [])
                    .map((entry) => entry.workContent || entry.work_content || "")
                    .filter(Boolean)
                    .join("\n\n");
                const displayWorkContent = mode === "office"
                  ? workContent
                  : samePreviewText(previewOrder.issueDescription, workContent) ? "" : workContent;
                const resultLabel = previewOrder.report?.result ? optionText(RESULT_OPTIONS, previewOrder.report.result) : "";
                const previewIsOnsite = mode === "onsite";
                const previewIsOffice = mode === "office";
                const signatureLabel = previewIsOnsite
                  ? previewOrder.customerSignatureRequest?.signedAt || previewOrder.customerSignatureRequest?.status === "signed"
                    ? "电子签署已完成"
                    : previewOrder.report?.customerSignature
                      ? "已完成现场签名"
                      : previewOrder.report?.customerSignatureFileId
                        ? "已使用历史签名"
                      : previewOrder.customerSignatureRequest
                        ? previewOrder.customerSignatureRequest.status === "sent"
                            ? "电子签署已发送"
                            : previewOrder.customerSignatureRequest.status === "created"
                              ? "电子签署待发送"
                            : previewOrder.customerSignatureRequest.status || "电子签署处理中"
                        : ""
                  : "";
                const phoneHref = buildTelHref(previewOrder.contactPhone);
                const mapHref = buildAmapSearchUrl(previewOrder.customerAddress, previewOrder.customerName);
                const timelineNodes = (previewIsOnsite
                  ? [
                      { key: "departure", label: "出发", text: formatDateTime(previewOrder.report?.departureAt) },
                      { key: "start", label: "到达", text: formatDateTime(previewOrder.report?.actualStartAt) },
                      { key: "end", label: "完成", text: formatDateTime(previewOrder.report?.actualEndAt) },
                      { key: "return", label: "返回", text: formatDateTime(previewOrder.report?.returnAt) },
                    ]
                  : [
                      { key: "start", label: "开始", text: formatDateTime(previewOrder.report?.actualStartAt) },
                      { key: "end", label: "完成", text: formatDateTime(previewOrder.report?.actualEndAt) },
                    ]
                ).filter((node) => !isEmptyDetailValue(node.text));
                const onsiteDuration = formatDurationSummary(previewOrder.report?.actualStartAt, previewOrder.report?.actualEndAt);
                const totalDuration = previewIsOnsite ? formatDurationSummary(previewOrder.report?.departureAt, previewOrder.report?.returnAt) : "";
                const hasResultConfirm = Boolean(
                  resultLabel || (previewIsOnsite && (previewOrder.report?.customerConfirmName || previewOrder.report?.customerName || signatureLabel || previewOrder.customerSignatureRequest?.recipientEmail)),
                );
                return (
                  <>
                    {/* 左主内容栏：时间轴、服务与处理内容、设备备件、照片附件 */}
                    <DetailDrawerMain>
                      {(previewLoading || previewError) ? (
                        <div className="space-y-2 px-4 py-3 md:px-6">
                          {previewLoading ? (
                            <div className="space-y-2">
                              <Skeleton className="h-4 w-1/3" />
                              <Skeleton className="h-4 w-2/3" />
                            </div>
                          ) : null}
                          {previewError ? <InlineError message={previewError} /> : null}
                        </div>
                      ) : null}

                      {timelineNodes.length > 0 ? (
                        <DetailDrawerSection
                          title={previewIsOnsite ? "往返与作业时间线" : "作业时间线"}
                          extra={
                            (onsiteDuration || totalDuration) ? (
                              <span className="inline-flex flex-wrap items-center gap-1.5">
                                {onsiteDuration ? <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">作业 {onsiteDuration}</span> : null}
                                {previewIsOnsite && totalDuration && totalDuration !== onsiteDuration ? <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">全程 {totalDuration}</span> : null}
                              </span>
                            ) : undefined
                          }
                        >
                          <ol className={`relative space-y-2.5 pl-5 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px before:bg-border sm:grid sm:grid-cols-2 ${timelineNodes.length > 2 ? "lg:grid-cols-4" : ""} sm:gap-2 sm:space-y-0 sm:rounded-xl sm:border sm:border-border/70 sm:bg-table-header/60 sm:p-2.5 sm:pl-2.5 sm:before:hidden`}>
                            {timelineNodes.map((node, index) => (
                              <li key={node.key} className="relative flex items-baseline justify-between gap-2 sm:flex-col sm:gap-1 sm:rounded-lg sm:border sm:border-border/60 sm:bg-popover sm:px-2.5 sm:py-2">
                                <span
                                  aria-hidden="true"
                                  className={`absolute top-1.5 -left-5 h-3.5 w-3.5 rounded-full border-2 border-background sm:hidden ${index === timelineNodes.length - 1 ? "bg-primary" : "bg-primary/60"}`}
                                />
                                <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                                  <span className={`hidden h-1.5 w-1.5 rounded-full sm:inline-block ${index === timelineNodes.length - 1 ? "bg-primary" : "bg-primary/60"}`} />
                                  {node.label}
                                </span>
                                <span className="text-xs font-semibold tabular-nums leading-snug text-foreground">{node.text}</span>
                              </li>
                            ))}
                          </ol>
                        </DetailDrawerSection>
                      ) : null}

                      <DetailDrawerSection title={previewIsOffice ? "工作内容" : "服务与处理内容"}>
                        <div className="space-y-4">
                          <div>
                            <div className="mb-1.5 text-xs font-medium text-muted-foreground">{reportIssuePreviewLabel(previewOrder)}</div>
                            <div className="rounded-lg border border-border/60 border-l-2 border-l-primary/50 bg-table-header/40 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                              <MarkdownContent content={previewOrder.issueDescription || reportOrderMainContent(previewOrder)} />
                            </div>
                          </div>
                          {displayWorkContent ? (
                            <div>
                              <div className="mb-1.5 text-xs font-medium text-muted-foreground">{reportWorkContentPreviewLabel(previewOrder)}</div>
                              <div className="rounded-lg border border-border/60 bg-table-header/30 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                                <MarkdownContent content={displayWorkContent} />
                              </div>
                            </div>
                          ) : null}
                          {previewOrder.report?.resultDescription ? (
                            <div>
                              <div className="mb-1.5 text-xs font-medium text-muted-foreground">结果说明</div>
                              <div className="rounded-lg border border-border/60 bg-table-header/30 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                                <MarkdownContent content={previewOrder.report.resultDescription} />
                              </div>
                            </div>
                          ) : null}
                        </div>
                      </DetailDrawerSection>

                      {(targetDeviceRows.length > 0 || installedDeviceRows.length > 0 || partRows.length > 0) ? (
                        <DetailDrawerSection title="设备与备件">
                          <div className="space-y-4">
                            {targetDeviceRows.length > 0 ? (
                              <div>
                                <div className="mb-2 text-xs font-medium text-muted-foreground">目标设备（{targetDeviceRows.length}）</div>
                                <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                                  {targetDeviceRows.map((device, deviceIndex) => (
                                    <div key={`${device.id || "target"}-${deviceIndex}`} className="px-3 py-2.5">
                                      <div className="mb-1.5 flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-medium text-foreground">{displayText(device.name || device.model || device.serialNo, `目标设备 ${deviceIndex + 1}`)}</span>
                                        {deviceIndex === 0 ? <Badge variant="outline">主设备</Badge> : null}
                                      </div>
                                      <DetailDrawerGrid cols={2}>
                                        <DetailDrawerField label="设备型号" value={device.model} />
                                        <DetailDrawerField label="序列号 / SN" value={device.serialNo} tabular />
                                        <DetailDrawerField label="备注" value={device.remark} fullWidth />
                                      </DetailDrawerGrid>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : null}

                            {installedDeviceRows.length > 0 ? (
                              <div>
                                <div className="mb-2 text-xs font-medium text-muted-foreground">安装设备（{installedDeviceRows.length}）</div>
                                <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                                  {installedDeviceRows.map((device, deviceIndex) => (
                                    <div key={`${device.id || "installed"}-${deviceIndex}`} className="px-3 py-2.5">
                                      <div className="mb-1.5 flex flex-wrap items-center gap-2">
                                        <span className="text-sm font-medium text-foreground">{displayText(device.name || device.model, `安装设备 ${deviceIndex + 1}`)}</span>
                                        <Badge variant="success">新增设备</Badge>
                                      </div>
                                      <DetailDrawerGrid cols={2}>
                                        <DetailDrawerField label="型号 / 版本" value={device.model} />
                                        <DetailDrawerField label="序列号 / SN" value={device.serialNo} tabular />
                                        <DetailDrawerField label="备注" value={device.remark} fullWidth />
                                      </DetailDrawerGrid>
                                    </div>
                                  ))}
                                </div>
                              </div>
                            ) : null}

                            {partRows.length > 0 ? (
                              <div>
                                <div className="mb-2 text-xs font-medium text-muted-foreground">备件与硬件部件（{partRows.length}）</div>
                                <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                                  {partRows.map((part, partIndex) => {
                                    const actionType = part.actionType || part.action_type || "general";
                                    const quantityText = [part.quantity, part.unit].filter(Boolean).join(" ");
                                    return (
                                      <div key={`${part.deviceId || "part"}-${partIndex}`} className="px-3 py-2.5">
                                        <div className="mb-1.5 flex flex-wrap items-center gap-2">
                                          <span className="text-sm font-medium text-foreground">{displayText(part.partName || part.part_name, `明细 ${partIndex + 1}`)}</span>
                                          <Badge variant={actionType === "installation" ? "success" : actionType === "replacement" ? "warning" : "outline"}>
                                            {optionText(PART_ACTION_OPTIONS, actionType)}
                                          </Badge>
                                        </div>
                                        <DetailDrawerGrid cols={2}>
                                          <DetailDrawerField label="关联设备" value={part.deviceName} />
                                          <DetailDrawerField label="编号 / 型号" value={part.partNo || part.part_no} tabular />
                                          <DetailDrawerField label="数量" value={quantityText} tabular />
                                          <DetailDrawerField label="备注" value={part.remark} fullWidth />
                                        </DetailDrawerGrid>
                                      </div>
                                    );
                                  })}
                                </div>
                              </div>
                            ) : null}
                          </div>
                        </DetailDrawerSection>
                      ) : null}

                      {fileRows.length > 0 ? (
                        <DetailDrawerSection title={`照片与附件（${fileRows.length}）`}>
                          <div className="space-y-4">
                            {[
                              { title: "现场照片", files: photoFiles, kind: "image" as const },
                              { title: "巡检文档", files: documentFiles, kind: "document" as const },
                              { title: "附件", files: otherFiles, kind: "document" as const },
                            ].filter((group) => group.files.length).map((group) => (
                              <div key={group.title}>
                                <div className="mb-2 flex items-center justify-between text-xs text-muted-foreground">
                                  <span>{group.title}</span>
                                  <span>{group.files.length} 个</span>
                                </div>
                                <div className="grid gap-2 sm:grid-cols-2">
                                  {group.files.map((file) => (
                                    <button
                                      key={file.id}
                                      type="button"
                                      className="group flex min-h-[44px] min-w-0 items-center gap-3 rounded-lg border border-border/70 bg-muted/20 p-2.5 text-left transition-colors hover:border-primary/50 hover:bg-primary/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
                                      onClick={() => openAttachmentPreview(file, group.kind === "image" ? group.files : [file])}
                                      title={`预览 ${file.originalName || `附件 #${file.id}`}`}
                                    >
                                      <span className="flex h-11 w-11 shrink-0 items-center justify-center overflow-hidden rounded-md bg-background text-xs font-bold text-primary shadow-sm">
                                        {group.kind === "image" && attachmentThumbnailUrls[String(file.id)] ? (
                                          <img src={attachmentThumbnailUrls[String(file.id)]} alt="" className="h-full w-full object-cover" />
                                        ) : group.kind === "image" ? <Camera className="h-4 w-4" /> : <FileText className="h-4 w-4" />}
                                      </span>
                                      <span className="min-w-0">
                                        <span className="block truncate text-sm font-medium text-primary group-hover:underline">
                                          {file.originalName || `附件 #${file.id}`}
                                        </span>
                                        <span className="mt-0.5 block truncate text-xs text-muted-foreground">
                                          {group.title} · {formatFileSize(file.size)}
                                        </span>
                                      </span>
                                    </button>
                                  ))}
                                </div>
                              </div>
                            ))}
                          </div>
                        </DetailDrawerSection>
                      ) : null}
                    </DetailDrawerMain>

                    {/* 右侧属性栏：基本信息、处理结果与签署、记录时间 */}
                    <DetailDrawerAside>
                      <DetailDrawerSection title="基本信息" className="md:px-5">
                        <DetailDrawerGrid cols={2}>
                          <DetailDrawerField label="客户名称" value={previewOrder.customerName} fullWidth />
                          <DetailDrawerField label="工程师" value={reportOrderEngineerText(previewOrder)} />
                          {previewOrder.erpCalNbr ? <DetailDrawerField label="ERP报修单号" value={previewOrder.erpCalNbr} tabular /> : null}
                          <DetailDrawerField label="客户联系人" value={previewOrder.contactName} />
                          {!isEmptyDetailValue(previewOrder.contactPhone) ? (
                            <DetailDrawerField
                              label="联系电话"
                              fullWidth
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
                          <DetailDrawerField label="服务事项" value={serviceItemsLabel(previewOrder)} fullWidth />
                          <DetailDrawerField label="优先级" value={optionText(PRIORITY_OPTIONS, previewOrder.priority)} />
                          <DetailDrawerField label="对应业务" value={previewOrder.timesheetSalesperson} />
                          {!isEmptyDetailValue(previewOrder.customerAddress) ? (
                            <DetailDrawerField
                              label="客户地址"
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

                      {hasResultConfirm ? (
                        <DetailDrawerSection title={previewIsOnsite ? "处理结果与确认" : "处理结果"} className="md:px-5">
                          <DetailDrawerGrid cols={2}>
                            <DetailDrawerField label="处理结果" value={resultLabel} />
                            {previewIsOnsite ? <DetailDrawerField label="客户签名" value={signatureLabel} /> : null}
                            {previewIsOnsite ? <DetailDrawerField label="客户确认人" value={previewOrder.report?.customerConfirmName || previewOrder.report?.customerName} fullWidth /> : null}
                            {previewIsOnsite ? <DetailDrawerField label="签署邮箱" value={previewOrder.customerSignatureRequest?.recipientEmail} fullWidth /> : null}
                          </DetailDrawerGrid>
                        </DetailDrawerSection>
                      ) : null}

                      <DetailDrawerSection title="记录时间" className="md:px-5">
                        <DetailDrawerGrid cols={2}>
                          <DetailDrawerField label={previewIsOffice ? "工作时间" : "服务时间"} value={serviceTimeText} tabular fullWidth />
                          <DetailDrawerField label="创建时间" value={formatDateTime(previewOrder.createdAt)} tabular />
                          <DetailDrawerField label="结案时间" value={formatDateTime(previewOrder.submittedAt)} tabular />
                          <DetailDrawerField label="更新时间" value={formatDateTime(previewOrder.updatedAt)} tabular />
                        </DetailDrawerGrid>
                      </DetailDrawerSection>
                    </DetailDrawerAside>
                  </>
                );
              })() : null}
            </DetailDrawerSplit>

            <DetailDrawerFooter>
              <Button variant="outline" onClick={closePreviewOrder}>关闭</Button>
              <Button
                onClick={() => {
                  if (!previewOrder?.id) return;
                  const orderId = previewOrder.id;
                  closePreviewOrder();
                  navigate(`/service-report/${orderId}`);
                }}
                disabled={!previewOrder?.id}
              >
                <PenLine className="mr-1.5 h-4 w-4" />
                修改
              </Button>
            </DetailDrawerFooter>
          </DetailDrawerContent>
        </DetailDrawer>

        <Dialog open={Boolean(attachmentPreviewFile)} onOpenChange={(open) => { if (!open) clearAttachmentPreview(); }}>
          <DialogContent className="flex max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] max-w-[calc(100vw-1rem)] flex-col overflow-hidden p-0 sm:max-w-[980px]">
            <DialogHeader className="border-b px-5 pb-4 pt-5 pr-12 sm:px-6 sm:pt-6">
              <DialogTitle title={attachmentPreviewFile?.originalName || "附件预览"} className="truncate">{attachmentPreviewFile?.originalName || "附件预览"}</DialogTitle>
              <DialogDescription>
                {attachmentPreviewFile
                  ? `${attachmentPreviewFile.mimeType || "附件"} · ${formatFileSize(attachmentPreviewFile.size)}`
                  : ""}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 flex-1 overflow-auto bg-muted/20 p-4 sm:p-6">
              {attachmentPreviewLoading ? (
                <div className="flex min-h-[360px] items-center justify-center gap-2 text-sm text-muted-foreground">
                  <span className="btn-loader" aria-hidden="true" />
                  正在加载附件…
                </div>
              ) : attachmentPreviewError ? (
                <div className="flex min-h-[260px] items-center justify-center text-center text-sm text-destructive">
                  {attachmentPreviewError}
                </div>
              ) : attachmentPreviewUrl && attachmentPreviewFile && attachmentPreviewKind(attachmentPreviewFile) === "image" ? (
                // theme-allow: 附件图片预览深色灯箱
                <div className="relative flex min-h-[360px] items-center justify-center rounded-lg bg-slate-950 p-3">
                  {attachmentPreviewFiles.length > 1 ? <Button variant="outline" size="icon" className="absolute left-4 top-1/2 z-10 -translate-y-1/2 rounded-full bg-background/90" onClick={() => switchAttachmentPreview(-1)} aria-label="上一张图片"><ChevronLeft className="h-4 w-4" /></Button> : null}
                  <img src={attachmentPreviewUrl} alt={attachmentPreviewFile?.originalName || "附件"} className="max-h-[68dvh] max-w-full object-contain" />
                  {attachmentPreviewFiles.length > 1 ? <Button variant="outline" size="icon" className="absolute right-4 top-1/2 z-10 -translate-y-1/2 rounded-full bg-background/90" onClick={() => switchAttachmentPreview(1)} aria-label="下一张图片"><ChevronRight className="h-4 w-4" /></Button> : null}
                </div>
              ) : attachmentPreviewPdfData && attachmentPreviewFile && attachmentPreviewKind(attachmentPreviewFile) === "pdf" ? (
                <PdfPreview
                  data={attachmentPreviewPdfData}
                  title={attachmentPreviewFile.originalName || "PDF 附件预览"}
                />
              ) : attachmentPreviewOffice && attachmentPreviewFile ? (
                <OfficePreviewContent
                  blob={attachmentPreviewOffice.blob}
                  fileName={attachmentPreviewFile.originalName || `附件 #${attachmentPreviewFile.id}`}
                  type={attachmentPreviewOffice.kind}
                />
              ) : attachmentPreviewText && attachmentPreviewFile && attachmentPreviewKind(attachmentPreviewFile) === "markdown" ? (
                <MarkdownPreviewContent text={attachmentPreviewText} />
              ) : attachmentPreviewText ? (
                // theme-allow: 文本/日志预览深色终端底
                <pre className="min-h-[360px] whitespace-pre-wrap rounded-lg bg-slate-950 p-4 text-left text-xs leading-6 text-slate-200">
                  {attachmentPreviewText}
                </pre>
              ) : (
                <div className="flex min-h-[260px] items-center justify-center text-sm text-muted-foreground">
                  暂无可显示的附件内容
                </div>
              )}
            </div>
            <DialogFooter className="flex-row justify-end gap-2 border-t bg-popover px-5 py-4 sm:px-6">
              <Button variant="outline" onClick={clearAttachmentPreview}>取消预览</Button>
              {attachmentPreviewFile ? (
                <Button
                  variant="outline"
                  onClick={() => downloadInspectionDocument(attachmentPreviewFile)}
                  disabled={downloadingFileId === attachmentPreviewFile.id}
                >
                  {downloadingFileId === attachmentPreviewFile.id ? <span className="btn-loader" aria-hidden="true" /> : <Download className="h-4 w-4" />}
                  下载文件
                </Button>
              ) : null}
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    );
  }

  return (
    <>
    <div className={`mx-auto flex w-full max-w-[1040px] flex-col gap-2.5 px-3 pb-4 pt-0 sm:gap-4 sm:p-6 ${FORM_SKIN}`}>
      <div className={`sticky top-0 z-20 -mx-3 flex flex-col gap-1.5 border-b bg-background/95 px-3 py-2 backdrop-blur transition-transform duration-200 md:flex-row md:items-center md:justify-between sm:mx-0 sm:translate-y-0 sm:gap-3 sm:rounded-lg sm:border sm:px-4 sm:py-3 ${formHeaderVisible ? "translate-y-0" : "-translate-y-full"}`}>
        <div className="flex min-w-0 items-center gap-2 sm:gap-3">
          <Button variant="outline" size="icon" className="size-8 shrink-0 sm:size-9" onClick={() => navigate("/service-report")} aria-label="返回工单填写列表">
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <div className="min-w-0 flex-1">
            <div className="hidden text-sm text-muted-foreground sm:block">管理工作台 / 工单填写</div>
            <div className="flex min-w-0 items-center gap-1.5">
              <h1 className="truncate text-[15px] font-semibold tracking-normal text-foreground sm:mt-1 sm:text-xl">
                {id ? `填写服务记录 · ${currentOrder?.orderNo || `工单 #${id}`}` : `新建${MODE_OPTIONS.find((mode) => mode.value === form.serviceMode)?.label || ""}服务记录`}
              </h1>
              {draftSavedAt && !editDraftLoaded ? (
                <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] tabular-nums text-muted-foreground sm:hidden">
                  已存 {draftSavedAt.slice(-5)}
                </span>
              ) : null}
            </div>
          </div>
          <Button
            size="sm"
            variant="outline"
            className="h-8 shrink-0 px-2.5 sm:hidden"
            onClick={() => saveDraft(false)}
            disabled={saving || formLoading}
          >
            {saving ? <span className="btn-loader" aria-hidden="true" /> : <Save className="h-3.5 w-3.5" />}
            保存
          </Button>
        </div>
        <div className={`w-full flex-wrap items-center gap-2 md:w-auto md:justify-end ${editDraftLoaded ? "flex" : "hidden sm:flex"}`}>
          {draftSavedAt || editDraftLoaded ? (
            <div className="flex h-8 w-full min-w-0 items-center gap-2 rounded-md border bg-muted/30 px-2.5 text-xs text-muted-foreground sm:h-10 sm:w-auto sm:px-3 sm:text-sm">
              {draftSavedAt ? <span className="whitespace-nowrap">草稿 {draftSavedAt}</span> : null}
              {draftSavedAt && editDraftLoaded ? <span className="h-4 w-px shrink-0 bg-border" /> : null}
              {editDraftLoaded ? (
                <>
                  <span className="whitespace-nowrap">已载入草稿</span>
                  <button
                    type="button"
                    className="shrink-0 font-medium text-foreground underline-offset-4 transition-colors hover:text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    onClick={() => setEditDraftLoaded(false)}
                  >
                    取消
                  </button>
                </>
              ) : null}
            </div>
          ) : null}
          <div className="hidden items-center gap-2 sm:flex">
            <Button className="h-10" variant="outline" onClick={() => saveDraft(false)} disabled={saving || formLoading}>
              {saving ? <span className="btn-loader" aria-hidden="true" /> : <Save className="h-4 w-4" />}
              保存草稿
            </Button>
            <Button className="h-10" onClick={submit} disabled={saving || formLoading || uploadingFiles}>
              {saving || uploadingFiles ? <span className="btn-loader" aria-hidden="true" /> : <Send className="h-4 w-4" />}
              提交记录
            </Button>
          </div>
        </div>
      </div>

      {/* 移动/平板：右侧目录指示点（D 方案）——平时半透明弱化避让右侧清空按钮，触摸/激活时清晰展示 */}
      {createPortal(
        <div className="fixed right-1 top-1/2 z-30 flex -translate-y-1/2 flex-col items-center gap-2 rounded-full bg-background/60 px-1 py-2 opacity-60 backdrop-blur-xs transition-opacity hover:opacity-100 active:opacity-100 lg:hidden"
          role="tablist"
          aria-label="表单分区跳转"
        >
          {[
            { key: "customer", label: "客户" },
            { key: "module", label: "服务" },
            { key: "work", label: "记录" },
            { key: "attachment", label: "附件" },
            { key: "submit", label: "保存提交" },
          ].map((item) => {
            // 签名区与保存提交同属'最后一步',任一可见都点亮提交点
            const active = item.key === "submit"
              ? activeFormSection === "submit" || activeFormSection === "signoff"
              : activeFormSection === item.key;
            return (
              <button
                key={item.key}
                type="button"
                title={item.label}
                aria-label={`跳到${item.label}分区`}
                className={`-m-1.5 rounded-full p-1.5 transition-colors ${
                  active ? "text-primary" : "text-border hover:text-primary/60 active:text-primary/70"
                }`}
                onClick={() => document.getElementById(item.key === "submit" ? "report-submit-actions" : `report-section-${item.key}`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
>
                <span
                  className={`block rounded-full transition-all duration-200 ${
                    active ? "h-2.5 w-6 bg-primary" : "h-2 w-2 bg-current"
                  }`}
                />
              </button>
            );
          })}
        </div>,
        document.body,
      )}

      <ErrorToast message={error} />
      <InlineError message={error} />

      {formLoading ? (
        <div className="space-y-3 rounded-lg border bg-card p-6">
          <Skeleton className="h-6 w-40" />
          <div className="grid gap-4 md:grid-cols-2">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
            <Skeleton className="h-4 w-3/4" />
            <Skeleton className="h-4 w-1/2" />
          </div>
          <Skeleton className="h-24 w-full" />
          <div className="grid gap-4 md:grid-cols-3">
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-full" />
            <Skeleton className="h-4 w-2/3" />
          </div>
        </div>
      ) : (
        <>
        <div className="space-y-3 sm:space-y-4">
          <ReportSection sectionId="customer" title="客户信息" icon={User} step={1} tag="客户、地址与联系人">
            <div className="p-3 sm:p-4">
              <div className="sm:rounded-lg sm:border sm:bg-background sm:p-3">
                <div className="grid grid-cols-1 gap-3 sm:gap-4 md:grid-cols-2 lg:grid-cols-12">
                  <div className={isOnsite ? "lg:col-span-5" : "md:col-span-2 lg:col-span-12"}>
                    <Field label="客户名称" required={!isOffice}>
                      <div className="relative">
                        <div className="relative">
                          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                          <Input
                            inputMode="search"
                            className="pl-9"
                            value={form.customerName}
                            placeholder={isOffice ? "内勤记录可留空；如有关联客户也可填写" : "请输入客户名称，可自动匹配系统客户"}
                            autoComplete="off"
                            onFocus={() => setCustomerOptionsOpen(true)}
                            onBlur={() => window.setTimeout(() => setCustomerOptionsOpen(false), 140)}
                            onChange={(event) => changeCustomerName(event.target.value)}
                          />
                        </div>
                        <CustomerIndexSuggestions
                          idPrefix="customer-inline-letter"
                          open={customerOptionsOpen}
                          searching={customerSearching}
                          recentCustomers={matchingRecentCustomers}
                          groups={customerGroups}
                          selectedCustomerId={form.customerId}
                          onSelect={applyCustomer}
                        />
                      </div>
                    </Field>
                  </div>

                  {isOnsite ? (
                    <div className="lg:col-span-7">
                      <Field label="客户地址" required>
                        <div className="flex items-center gap-2">
                          <Input
                            className="min-w-0 flex-1"
                            value={form.customerAddress}
                            placeholder="选择客户后自动带入，可手动修正"
                            onChange={(event) => changeCustomerAddress(event.target.value)}
                          />
                          <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className="h-9 shrink-0 px-2.5 sm:px-3"
                            onClick={searchCustomerGeo}
                            disabled={geoLoading || (!form.customerName.trim() && !form.customerAddress.trim())}
                          >
                            {geoLoading ? <span className="btn-loader" aria-hidden="true" /> : <MapPin className="h-4 w-4" />}
                            <span className="sm:hidden">定位</span>
                            <span className="hidden sm:inline">地图补全</span>
                          </Button>
                        </div>
                      </Field>
                    </div>
                  ) : null}

                  {!isOffice ? (
                    <div className="relative grid grid-cols-[minmax(0,1fr)_minmax(0,1.25fr)] gap-2.5 md:contents">
                      <div className="min-w-0 md:relative lg:col-span-3">
                        <Field label="客户联系人" required>
                          <Input
                            value={form.contactName}
                            placeholder={contactOptions.length ? "选择或输入" : "联系人姓名"}
                            onFocus={() => setContactOptionsOpen(Boolean(contactOptions.length))}
                            onBlur={() => window.setTimeout(() => setContactOptionsOpen(false), 140)}
                            onChange={(event) => patchForm({
                              contactName: event.target.value,
                              customerConfirmName: event.target.value,
                              customerSignature: "",
                              customerSignatureFileId: "",
                            })}
                          />
                        </Field>
                        {contactOptionsOpen ? (
                          <div
                            className="absolute left-0 right-0 z-50 mt-1 max-h-60 overflow-auto overscroll-contain rounded-md border bg-popover text-sm shadow-md md:w-full"
                            onPointerDown={(event) => event.preventDefault()}
                            onMouseDown={(event) => event.preventDefault()}
                          >
                            {contactOptions.map((contact) => (
                              <button
                                key={contact.id || contactKey(contact)}
                                type="button"
                                className="flex w-full items-center justify-between gap-3 px-3 py-2 text-left hover:bg-accent"
                                onClick={() => selectContact(contact)}
                              >
                                <span className="font-medium">{contact.name || contact.contactName}</span>
                                <span className="text-xs text-muted-foreground">{contact.phone || contact.contactPhone || "未维护电话"}</span>
                              </button>
                            ))}
                            {!contactOptions.length ? <div className="px-3 py-2 text-muted-foreground">暂无客户联系人，可手动补充</div> : null}
                          </div>
                        ) : null}
                      </div>
                      <div className="min-w-0 lg:col-span-3">
                        <Field label="联系电话" required>
                          <Input type="tel" inputMode="tel" placeholder="手机或座机" value={form.contactPhone} onChange={(event) => patchForm({ contactPhone: event.target.value })} />
                        </Field>
                      </div>
                    </div>
                  ) : null}

                  <div className={`space-y-1.5 sm:space-y-2 md:col-span-2 ${isOffice ? "lg:col-span-12" : "lg:col-span-6"}`}>
                    <Label className="block text-sm font-medium text-foreground">协作工程师</Label>
                    <div className="overflow-hidden rounded-lg border bg-muted/20">
                      <button
                        type="button"
                        className="flex h-9 w-full items-center justify-between gap-2 px-3 text-left sm:h-[42px] sm:gap-3"
                        onClick={() => setEngineerPanelOpen((open) => !open)}
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <Users className="h-4 w-4 shrink-0 text-muted-foreground" />
                          <span className="shrink-0 text-xs text-muted-foreground sm:text-sm">已选人员</span>
                          <Badge title={engineerSummary} variant="outline" className="min-w-0 shrink truncate">{engineerSummary}</Badge>
                        </span>
                        <ChevronDown className={`h-4 w-4 shrink-0 text-muted-foreground transition-transform ${engineerPanelOpen ? "rotate-180" : ""}`} />
                      </button>
                      {engineerPanelOpen ? (
                        <div className="grid max-h-56 grid-cols-2 gap-1.5 overflow-y-auto border-t p-2.5 sm:gap-2 sm:p-3 xl:grid-cols-3">
                          {engineers.map((engineer) => {
                            const engineerId = String(engineer.id);
                            const checked = form.engineerIds.includes(engineerId) || engineerId === currentUserId;
                            return (
                              <label
                                key={engineerId}
                                className={`flex min-h-9 cursor-pointer items-center gap-2 rounded-lg border px-2.5 py-1.5 text-xs transition-colors sm:min-h-[42px] sm:px-3 sm:py-2 sm:text-sm ${
                                  checked ? "border-primary/60 bg-primary/5 text-primary" : "border-border bg-background hover:border-primary/40"
                                }`}
                              >
                                <Checkbox
                                  checked={checked}
                                  disabled={engineerId === currentUserId}
                                  onCheckedChange={(value) => {
                                    const enabled = value === true;
                                    patchForm({
                                      engineerIds: enabled
                                        ? Array.from(new Set([...form.engineerIds, engineerId]))
                                        : form.engineerIds.filter((item) => item !== engineerId),
                                    });
                                  }}
                                />
                                <span title={optionLabel(engineer)} className="truncate">{optionLabel(engineer)}</span>
                              </label>
                            );
                          })}
                        </div>
                      ) : null}
                    </div>
                  </div>
                </div>


                {isOnsite && geoCandidates.length ? (
                  <div className="mt-3 grid gap-2 md:grid-cols-2">
                    {geoCandidates.map((candidate) => (
                      <button
                        key={`${candidate.source || "geo"}-${candidate.id || candidate.name}-${candidate.address || candidate.mapAddress}`}
                        type="button"
                        className="flex min-h-16 items-start gap-2 rounded-lg border bg-muted/10 px-3 py-2.5 text-left transition-colors hover:border-primary/40 hover:bg-accent/40"
                        onClick={() => applyGeoCandidate(candidate)}
                      >
                        <MapPin className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                        <span className="min-w-0 flex-1">
                          <span className="flex items-center gap-2">
                            <span title={candidate.name || "地图位置"} className="truncate text-sm font-semibold text-foreground">{candidate.name || "地图位置"}</span>
                            <Badge variant={candidate.source === "customer" ? "secondary" : "outline"}>
                              {candidate.source === "customer" ? "系统客户" : "地图候选"}
                            </Badge>
                          </span>
                          <span title={geoCandidateMeta(candidate)} className="mt-1 block line-clamp-2 text-xs text-muted-foreground">{geoCandidateMeta(candidate)}</span>
                        </span>
                      </button>
                    ))}
                  </div>
                ) : null}
              </div>
            </div>
          </ReportSection>

              <ReportSection sectionId="module" title={isOffice ? "内勤工作事项" : "服务模块"} icon={Clock} step={2} tag="可选；按需选择对应字段">
              <div className="space-y-3 p-3 sm:space-y-4 sm:p-4">
                {/* 手机端改为紧凑横向勾选胶囊（省去高方块留白）；桌面端保持原卡片高度与描述标签 */}
                <div className="grid grid-cols-2 gap-2 sm:gap-3 xl:grid-cols-5">
                    {moduleOptions.map((option) => {
                      const Icon = option.icon;
                      const selected = selectedServiceModules.includes(option.value);
                      return (
                        <button
                          key={option.value}
                          type="button"
                          className={`group flex min-h-0 flex-row items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors sm:min-h-[128px] sm:flex-col sm:items-stretch sm:justify-between sm:gap-0 sm:p-3 ${
                            selected ? "border-primary bg-primary/5 text-primary shadow-xs sm:shadow-sm" : "border-border bg-background hover:border-primary/40 hover:bg-accent/40"
                          }`}
                          onClick={() => toggleServiceModule(option.value)}
                        >
                          <span className="flex shrink-0 items-center sm:w-full sm:items-start sm:justify-between sm:gap-3">
                            <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md sm:h-9 sm:w-9 sm:rounded-lg ${selected ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground group-hover:text-foreground"}`}>
                              <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            </span>
                            <span className={`hidden h-5 w-5 shrink-0 items-center justify-center rounded-full border sm:flex ${selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/30 text-transparent"}`}>
                              <CheckCircle className="h-3.5 w-3.5" />
                            </span>
                          </span>
                          <span className="min-w-0 flex-1 sm:mt-3 sm:flex-initial">
                            <span className="block truncate text-[13px] font-semibold sm:whitespace-normal sm:text-sm">{option.label}</span>
                            <span className="mt-1 hidden text-xs leading-5 text-muted-foreground sm:block">{option.description}</span>
                            {option.descriptionItems?.length ? (
                              <span className="mt-2 hidden flex-wrap gap-1 sm:flex">
                                {option.descriptionItems.map((item) => (
                                  <span
                                    key={item}
                                    className={`rounded-md px-1.5 py-0.5 text-[11px] font-medium ${
                                      selected ? "bg-primary/10 text-primary" : "bg-muted text-muted-foreground"
                                    }`}
                                  >
                                    {item}
                                  </span>
                                ))}
                              </span>
                            ) : null}
                          </span>
                          <span className={`flex h-4 w-4 shrink-0 items-center justify-center rounded-full border sm:hidden ${selected ? "border-primary bg-primary text-primary-foreground" : "border-muted-foreground/30 text-transparent"}`}>
                            <CheckCircle className="h-3 w-3" />
                          </span>
                        </button>
                      );
                    })}
                </div>

                <div className="grid gap-3 sm:gap-4">
                  <Field label={issueFieldLabel} required>
                    <Input
                      value={form.issueDescription}
                      placeholder={isOffice ? "简要填写本次内勤工作事项" : "简要填写本次服务需求"}
                      onChange={(event) => patchForm({ issueDescription: event.target.value })}
                    />
                  </Field>
                </div>
              </div>
              </ReportSection>

	              <ReportSection sectionId="work" title={isOffice ? "工作内容" : "处理记录"} icon={PenLine} step={workSectionStep} tag={isOffice ? "工作时间与内容" : "服务时间与处理内容"}>
              <div className="grid grid-cols-1 gap-3 p-3 sm:gap-4 sm:p-4 md:grid-cols-2">
                {isOnsite ? (
                  <Field
                    label="出发时间"
                    action={form.departureAt ? <FieldClearButton label="出发时间" onClear={() => patchForm({ departureAt: "" })} /> : null}
                  >
                    <DateTimeFieldControl
                      label="出发时间"
                      value={form.departureAt}
                      onChange={(departureAt) => patchForm({ departureAt })}
                    />
                  </Field>
                ) : null}
                <Field
                  label={isOnsite ? "到达时间" : "开始时间"}
                  required
                  action={form.actualStartAt ? <FieldClearButton label={isOnsite ? "到达时间" : "开始时间"} onClear={() => patchForm({ actualStartAt: "" })} /> : null}
                >
                  <DateTimeFieldControl
                    label={isOnsite ? "到达时间" : "开始时间"}
                    value={form.actualStartAt}
                    onChange={(actualStartAt) => patchForm({ actualStartAt })}
                  />
                </Field>
                <Field
                  label="完成时间"
                  required
                  action={form.actualEndAt ? <FieldClearButton label="完成时间" onClear={() => patchForm({ actualEndAt: "" })} /> : null}
                >
                  <DateTimeFieldControl
                    label="完成时间"
                    value={form.actualEndAt}
                    onChange={(actualEndAt) => patchForm({ actualEndAt })}
                  />
                </Field>
                {isOnsite ? (
                  <Field
                    label="返回时间"
                    action={form.returnAt ? <FieldClearButton label="返回时间" onClear={() => patchForm({ returnAt: "" })} /> : null}
                  >
                    <DateTimeFieldControl
                      label="返回时间"
                      value={form.returnAt}
                      onChange={(returnAt) => patchForm({ returnAt })}
                    />
                  </Field>
                ) : null}
                <div className="min-w-0 md:col-span-2">
                  <Field label={workContentLabel} required>
                    <MarkdownTextarea value={form.workContent} onChange={(workContent) => patchForm({ workContent })} rows={6} />
                  </Field>
                </div>
              </div>
              </ReportSection>

            {showAssetSection ? (
              <ReportSection
                sectionId="asset"
                title={isInstall ? "安装设备与硬件部件" : isRemote ? "远程目标设备（可选）" : hasOfficeMaterialsModule ? "关联设备" : showTargetDeviceFields ? "目标设备与备件信息（可选）" : "设备与备件信息"}
                icon={Wrench}
                step={assetSectionStep}
                tag={showTargetDeviceFields && !isInstall ? "按需记录处理对象" : "根据已选模块填写"}
                action={detailCounters.length ? detailCounters.map((item) => <Badge key={item} variant="outline">{item}</Badge>) : null}
              >
                <div className="space-y-3 p-3 sm:space-y-4 sm:p-4">
                  <div className="hidden">
                    资产、设备与部件明细
                  </div>
                  {showTargetDeviceFields ? (
                    <div className="space-y-2.5 rounded-lg border p-2.5 sm:space-y-3 sm:p-3">
                      <div className="flex items-center justify-between gap-2 sm:items-start sm:gap-3">
                        <div className="min-w-0">
                          <div className="text-sm font-medium">{isRemote ? "远程目标设备（可选）" : hasOfficeMaterialsModule ? "关联设备（可选）" : "目标设备（可选）"}</div>
                          <div className="hidden text-xs text-muted-foreground sm:block">{hasOfficeMaterialsModule ? "可选择该客户已有的相关设备，也可以暂不关联。" : "无需关联设备也可以提交；如需记录处理对象，可选择客户已有设备或输入新设备。"}</div>
                        </div>
                        <Button type="button" variant="outline" size="sm" className="h-8 shrink-0 px-2.5" onClick={addTargetDeviceRow}>
                          <Plus className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                          新增设备
                        </Button>
                      </div>
                      <div className="space-y-3">
                        {targetDeviceRows.map((targetDevice, deviceIndex) => {
                          const selectedDevice = targetDevice.deviceId
                            ? selectedCustomerDevices.find((device) => String(device.id) === targetDevice.deviceId) || null
                            : null;
                          const options = targetDeviceOptions(targetDevice);
                          const showModelSuggestions = installModelSuggestionDeviceId === targetDevice.id;
                          const modelSuggestions = showModelSuggestions ? installModelSuggestions : [];
                          const modelLoading = showModelSuggestions ? installModelLoading : false;
                          return (
                            <div key={targetDevice.id} className="space-y-3 rounded-lg border bg-muted/10 p-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                  <span className="text-sm font-medium">{targetDeviceTitle(targetDevice, deviceIndex)}</span>
                                  {targetDevice.inputMode === "existing" ? <Badge variant="secondary">已有设备</Badge> : null}
                                </div>
                                {targetDeviceRows.length > 1 ? (
                                  <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    className="h-8"
                                    onClick={() => removeTargetDeviceRow(targetDevice.id)}
                                  >
                                    <X className="h-4 w-4" />
                                    删除设备
                                  </Button>
                                ) : null}
                              </div>

                              <div className={`grid gap-3 ${targetDevice.inputMode === "existing" ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
                                <div className="relative space-y-2">
                                  <Label className="block text-sm font-medium text-foreground">{isRemote ? "远程目标设备 / 设备型号" : hasOfficeMaterialsModule ? "关联设备 / 设备型号" : "目标设备 / 设备型号"}</Label>
                                  <div className="flex items-center gap-1">
                                    <Input
                                      value={targetDeviceValue(targetDevice)}
                                      placeholder="输入设备型号，或选择客户已有设备"
                                      autoComplete="off"
                                      onFocus={() => {
                                        setTargetDeviceOpenId(targetDevice.id);
                                        if (targetDevice.inputMode !== "existing" && targetDevice.model.trim().length >= 2) {
                                          scheduleInstallModelSearch(targetDevice.id, targetDevice.model);
                                        }
                                      }}
                                      onBlur={() => window.setTimeout(() => {
                                        setTargetDeviceOpenId((current) => current === targetDevice.id ? null : current);
                                      }, 160)}
                                      onChange={(event) => changeTargetDevice(targetDevice.id, event.target.value)}
                                    />
                                    {targetDevice.inputMode === "existing" ? (
                                      <Button
                                        type="button"
                                        variant="ghost"
                                        size="icon"
                                        className="h-9 w-9 shrink-0 text-muted-foreground hover:text-destructive"
                                        title="清除已选设备，改为手动输入"
                                        onClick={() => clearTargetDeviceChoice(targetDevice.id)}
                                      >
                                        <X className="h-4 w-4" />
                                      </Button>
                                    ) : null}
                                  </div>
                                  {targetDeviceOpenId === targetDevice.id ? (
                                    <div
                                      className="absolute z-50 mt-1 max-h-72 w-full overflow-auto overscroll-contain rounded-md border bg-popover text-sm shadow-md"
                                      onPointerDown={(event) => event.preventDefault()}
                                      onMouseDown={(event) => event.preventDefault()}
                                    >
                                      {loadingCustomerDevices ? (
                                        <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
                                          <span className="btn-loader" aria-hidden="true" />
                                          正在加载客户设备…
                                        </div>
                                      ) : null}
                                      {!form.customerId ? (
                                        <div className="px-3 py-2 text-muted-foreground">请先选择客户；未选择下拉项时会按新设备保存。</div>
                                      ) : null}
                                      {options.length ? (
                                        <div className="border-b p-1">
                                          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">客户已有设备</div>
                                          {options.map((device) => (
                                            <button
                                              key={device.id}
                                              type="button"
                                              className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
                                              onClick={() => chooseTargetDevice(targetDevice.id, String(device.id))}
                                            >
                                              <span className="font-medium">{deviceSelectLabel(device)}</span>
                                              <span className="text-xs text-muted-foreground">{deviceMeta(device) || "客户已有设备"}</span>
                                            </button>
                                          ))}
                                        </div>
                                      ) : null}
                                      {modelLoading || modelSuggestions.length ? (
                                        <div className="p-1">
                                          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">型号库建议</div>
                                          {modelLoading ? (
                                            <div className="flex items-center gap-2 px-2 py-2 text-muted-foreground">
                                              <span className="btn-loader" aria-hidden="true" />
                                              搜索型号中…
                                            </div>
                                          ) : null}
                                          {modelSuggestions.map((suggestion, suggestionIndex) => (
                                            <button
                                              key={`${suggestion.canonicalModel}-${suggestion.partNumber}-${suggestionIndex}`}
                                              type="button"
                                              className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
                                              onClick={() => applyTargetModelSuggestion(targetDevice.id, suggestion)}
                                            >
                                              <span className="font-medium">{suggestion.canonicalModel}</span>
                                              <span className="text-xs text-muted-foreground">
                                                {[suggestion.brand, suggestion.partNumber, suggestion.category].filter(Boolean).join(" · ") || "标准型号"}
                                              </span>
                                            </button>
                                          ))}
                                        </div>
                                      ) : null}
                                      {form.customerId && !loadingCustomerDevices && !options.length && !modelLoading && !modelSuggestions.length ? (
                                        <div className="px-3 py-2 text-muted-foreground">没有匹配的客户设备，继续输入会按新设备保存。</div>
                                      ) : null}
                                    </div>
                                  ) : null}
                                </div>

                                {targetDevice.inputMode === "existing" ? (
                                  <>
                                    <Field label="设备型号">
                                      <Input readOnly value={selectedDevice?.model || targetDevice.model || ""} />
                                    </Field>
                                    <Field label="序列号 / SN">
                                      <Input readOnly value={selectedDevice?.serialNo || targetDevice.serialNo || ""} />
                                    </Field>
                                  </>
                                ) : (
                                  <>
                                    <Field label="序列号 / SN">
                                      <Input value={targetDevice.serialNo} onChange={(event) => updateTargetDevice(targetDevice.id, { serialNo: event.target.value })} />
                                    </Field>
                                    <div className="md:col-span-2">
                                      <Field label="备注">
                                        <Textarea
                                          rows={3}
                                          value={targetDevice.remark}
                                          placeholder="可填写设备具体配置、维护对象说明、IP、版本或位置"
                                          onChange={(event) => updateTargetDevice(targetDevice.id, { remark: event.target.value })}
                                        />
                                      </Field>
                                    </div>
                                  </>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

	                  {isInstall ? (
	                    <div className="space-y-4 rounded-lg border p-3">
	                      <div className="flex flex-wrap items-start justify-between gap-3">
	                        <div>
	                          <div className="text-sm font-medium">安装设备</div>
	                          <div className="text-xs text-muted-foreground">输入新型号会按新设备或非维保设备保存；选择下拉中的客户设备会把新配件挂到该设备详情。</div>
	                        </div>
	                        <Button type="button" variant="outline" size="sm" onClick={addInstallDevice}>
	                          <Plus className="h-4 w-4" />
	                          增加安装设备
	                        </Button>
	                      </div>

	                      <div className="space-y-3">
		                        {installDeviceRows.map((installDevice, deviceIndex) => {
		                          const selectedDevice = installDevice.deviceId
		                            ? selectedCustomerDevices.find((device) => String(device.id) === installDevice.deviceId) || null
		                            : null;
		                          const targetOptions = installTargetOptions(installDevice);
	                          const showModelSuggestions = installModelSuggestionDeviceId === installDevice.id;
	                          const modelSuggestions = showModelSuggestions ? installModelSuggestions : [];
	                          const modelLoading = showModelSuggestions ? installModelLoading : false;
		                          const devicePartEntries = installationPartEntries.filter(({ part }) => (
		                            part.installDeviceDraftId ? part.installDeviceDraftId === installDevice.id : deviceIndex === 0
		                          ));
		                          return (
	                            <div key={installDevice.id} className="space-y-3 rounded-lg border bg-muted/10 p-3">
		                              <div className="flex flex-wrap items-center justify-between gap-2">
		                                <div className="flex min-w-0 items-center gap-2">
		                                  <span className="text-sm font-medium">{installDeviceTitle(installDevice, deviceIndex)}</span>
		                                  {installDevice.inputMode === "existing" ? <Badge variant="secondary">已有设备</Badge> : null}
		                                </div>
	                                {installDeviceRows.length > 1 ? (
	                                  <Button
	                                    type="button"
	                                    variant="ghost"
	                                    size="sm"
	                                    className="h-8"
	                                    onClick={() => removeInstallDevice(installDevice.id)}
	                                  >
	                                    <X className="h-4 w-4" />
	                                    删除设备
	                                  </Button>
	                                ) : null}
	                              </div>

		                              <div className={`grid gap-3 ${installDevice.inputMode === "existing" ? "md:grid-cols-3" : "md:grid-cols-2"}`}>
	                                <div className="relative space-y-2">
	                                  <Label className="block text-sm font-medium text-foreground">安装目标设备 / 设备型号</Label>
	                                  <div className="flex items-center gap-1">
		                                  <Input
		                                    value={installTargetValue(installDevice)}
		                                    placeholder="输入设备型号，或选择客户已有设备"
		                                    autoComplete="off"
		                                    onFocus={() => {
		                                      setInstallTargetOpenId(installDevice.id);
		                                      if (installDevice.inputMode !== "existing" && installDevice.model.trim().length >= 2) {
		                                        scheduleInstallModelSearch(installDevice.id, installDevice.model);
		                                      }
		                                    }}
		                                    onBlur={() => window.setTimeout(() => {
		                                      setInstallTargetOpenId((current) => current === installDevice.id ? null : current);
		                                    }, 160)}
	                                    onChange={(event) => changeInstallTarget(installDevice.id, event.target.value)}
	                                  />
	                                  {installDevice.inputMode === "existing" ? (
	                                    <Button
	                                      type="button"
	                                      variant="ghost"
	                                      size="icon"
	                                      className="h-9 w-9 shrink-0 text-muted-foreground hover:text-destructive"
	                                      title="清除已选设备，改为手动输入"
	                                      onClick={() => clearInstallDeviceChoice(installDevice.id)}
	                                    >
	                                      <X className="h-4 w-4" />
	                                    </Button>
	                                  ) : null}
	                                  </div>
	                                  {installTargetOpenId === installDevice.id ? (
	                                    <div
	                                      className="absolute z-50 mt-1 max-h-72 w-full overflow-auto overscroll-contain rounded-md border bg-popover text-sm shadow-md"
	                                      onPointerDown={(event) => event.preventDefault()}
	                                      onMouseDown={(event) => event.preventDefault()}
	                                    >
	                                      {loadingCustomerDevices ? (
	                                        <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
	                                          <span className="btn-loader" aria-hidden="true" />
	                                          正在加载客户设备…
	                                        </div>
	                                      ) : null}
		                                      {!form.customerId ? (
		                                        <div className="px-3 py-2 text-muted-foreground">请先选择客户；未选择下拉项时会按新设备或非维保设备保存。</div>
		                                      ) : null}
		                                      {targetOptions.length ? (
		                                        <div className="border-b p-1">
		                                          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">客户已有设备</div>
		                                          {targetOptions.map((device) => (
		                                            <button
		                                              key={device.id}
		                                              type="button"
		                                              className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
		                                              onClick={() => chooseInstallDevice(installDevice.id, String(device.id))}
		                                            >
		                                              <span className="font-medium">{deviceSelectLabel(device)}</span>
		                                              <span className="text-xs text-muted-foreground">{deviceMeta(device) || "客户已有设备"}</span>
		                                            </button>
		                                          ))}
		                                        </div>
		                                      ) : null}
		                                      {modelLoading || modelSuggestions.length ? (
		                                        <div className="p-1">
		                                          <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">型号库建议</div>
		                                          {modelLoading ? (
		                                            <div className="flex items-center gap-2 px-2 py-2 text-muted-foreground">
		                                              <span className="btn-loader" aria-hidden="true" />
		                                              搜索型号中…
		                                            </div>
		                                          ) : null}
		                                          {modelSuggestions.map((suggestion, suggestionIndex) => (
		                                            <button
		                                              key={`${suggestion.canonicalModel}-${suggestion.partNumber}-${suggestionIndex}`}
		                                              type="button"
		                                              className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
		                                              onClick={() => applyInstallModelSuggestion(installDevice.id, suggestion)}
		                                            >
		                                              <span className="font-medium">{suggestion.canonicalModel}</span>
		                                              <span className="text-xs text-muted-foreground">
		                                                {[suggestion.brand, suggestion.partNumber, suggestion.category].filter(Boolean).join(" · ") || "标准型号"}
		                                              </span>
		                                            </button>
		                                          ))}
		                                        </div>
		                                      ) : null}
		                                      {form.customerId && !loadingCustomerDevices && !targetOptions.length && !modelLoading && !modelSuggestions.length ? (
		                                        <div className="px-3 py-2 text-muted-foreground">没有匹配的客户设备，继续输入会按新设备或非维保设备保存。</div>
		                                      ) : null}
		                                    </div>
		                                  ) : null}
		                                </div>

		                                {installDevice.inputMode === "existing" ? (
		                                  <>
		                                    <Field label="设备型号">
		                                      <Input readOnly value={selectedDevice?.model || installDevice.model || ""} />
		                                    </Field>
		                                    <Field label="序列号 / SN">
		                                      <Input readOnly value={selectedDevice?.serialNo || installDevice.serialNo || ""} />
		                                    </Field>
		                                  </>
		                                ) : (
	                                  <Field label="序列号 / SN">
	                                    <Input value={installDevice.serialNo} onChange={(event) => updateInstallDevice(installDevice.id, { serialNo: event.target.value })} />
	                                  </Field>
	                                )}

	                                {installDevice.inputMode === "manual" ? (
	                                  <div className="md:col-span-2">
	                                    <Field label="备注">
	                                      <Textarea
	                                        rows={3}
	                                        value={installDevice.remark}
	                                        placeholder="可填写设备具体配置，或说明非维保设备情况"
	                                        onChange={(event) => updateInstallDevice(installDevice.id, { remark: event.target.value })}
	                                      />
	                                    </Field>
	                                  </div>
	                                ) : null}
	                              </div>

	                              <div className="space-y-3 rounded-md border bg-background p-3">
	                                <div className="flex flex-wrap items-center justify-between gap-2">
	                                  <div>
	                                    <div className="text-sm font-medium">新配件</div>
	                                    <div className="text-xs text-muted-foreground">如果本次是给这台设备加装配件，在这里记录配件明细。</div>
	                                  </div>
	                                  <Button type="button" variant="outline" size="sm" onClick={() => addInstallationPart(installDevice.id)}>
	                                    <Plus className="h-4 w-4" />
	                                    新增配件
	                                  </Button>
	                                </div>
	                                {devicePartEntries.length ? (
	                                  <div className="space-y-3">
	                                    {devicePartEntries.map(({ part, index }, entryIndex) => (
	                                      <div key={`install-part-${index}`} className="rounded-md border bg-muted/10 p-3">
	                                        <div className="mb-3 flex items-center justify-between gap-2">
	                                          <span className="text-sm font-medium">新配件 {entryIndex + 1}</span>
	                                          <Button type="button" variant="ghost" size="icon" onClick={() => removePart(index)} aria-label="删除新配件">
	                                            <X className="h-4 w-4" />
	                                          </Button>
                              
	                                        </div>
	                                        <div className="grid gap-2.5 sm:gap-3 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_96px]">
	                                          <Field label="名称" required>
	                                            <Input value={part.partName} onChange={(event) => updatePart(index, { partName: event.target.value })} />
	                                          </Field>
	                                          <div className="grid grid-cols-[minmax(0,1fr)_84px] gap-2.5 md:contents">
	                                            <Field label="编号（或型号）">
	                                              {renderModelCatalogSuggestionInput({
	                                                inputId: `install-part-${index}-part-no`,
	                                                value: part.partNo,
	                                                valueMode: "partNo",
	                                                placeholder: "编号 / PN",
	                                                onChange: (partNo) => updatePart(index, { partNo }),
	                                              })}
	                                            </Field>
	                                            <Field label="数量" required>
	                                              <Input inputMode="numeric" value={part.quantity} onChange={(event) => updatePart(index, { quantity: event.target.value })} />
	                                            </Field>
	                                          </div>
	                                          <div className="md:col-span-3">
	                                            <Field label="备注">
	                                              <Textarea
	                                                rows={2}
	                                                value={part.remark}
	                                                placeholder="可填写安装位置、插槽"
	                                                onChange={(event) => updatePart(index, { remark: event.target.value })}
	                                              />
	                                            </Field>
	                                          </div>
	                                        </div>
	                                      </div>
	                                    ))}
	                                  </div>
	                                ) : (
	                                  <div className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">暂无新配件记录</div>
	                                )}
	                              </div>
	                            </div>
	                          );
	                        })}
	                      </div>
	                    </div>
	                  ) : null}

                  {showPartsModule ? (
                    <div className="space-y-3 rounded-lg border p-3">
	                      <div className="flex flex-wrap items-center justify-between gap-2">
	                        <div>
		                          <div className="text-sm font-medium">{partsModuleTitle}</div>
		                          <div className="text-xs text-muted-foreground">{partsModuleDescription}</div>
	                        </div>
	                        <div className="flex flex-wrap gap-2">
	                          {hasReplacementModule ? (
	                            <Button type="button" variant="outline" size="sm" onClick={() => addPartAction("replacement")}>
	                              <Plus className="h-4 w-4" />
	                              新增备件
	                            </Button>
	                          ) : null}
	                          {/* 「新增硬件部件」按钮已移除（2026-11-06 佬裁决）：硬件部件安装归安装模块，备件模块不再混入 */}
	                        </div>
	                      </div>
                      {visiblePartEntries.length ? (
                        <div className="overflow-visible rounded-md border">
                          <div className="hidden border-b bg-muted/30 px-3 py-2 text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground md:grid md:grid-cols-[minmax(150px,1fr)_minmax(0,1fr)_minmax(0,1fr)_90px_40px] md:gap-3">
                            <div>关联设备</div>
                            <div>备件或硬件部件名称</div>
                            <div>料号 / PN</div>
                            <div>数量</div>
                            <div />
                          </div>
                          {visiblePartEntries.map(({ part, index }) => {
                            const selectedPartDevice = part.deviceId
                              ? selectedCustomerDevices.find((device) => String(device.id) === String(part.deviceId)) || null
                              : null;
                            const filteredPartDevices = selectedCustomerDevices.filter((device) => !partDeviceFilter.trim() || deviceMatchesKeyword(device, partDeviceFilter));
                            const partNewDeviceRefs = form.parts.filter((other) => other.draftId && other.draftId !== part.draftId && other.deviceInputMode === "new" && !other.newDeviceRefDraftId && Boolean(other.newDeviceModel?.trim()));
                            const partDeviceInputValue = partDeviceOpenIndex === index
                              ? partDeviceFilter
                              : part.deviceInputMode === "new"
                                ? part.newDeviceRefDraftId ? "＋ 本单已登记的新设备" : "＋ 登记新设备"
                                : selectedPartDevice ? deviceSelectLabel(selectedPartDevice) : "";
                            return (
                            <div key={index} className="grid gap-3 border-b p-3 last:border-b-0 md:grid-cols-[minmax(150px,1fr)_minmax(0,1fr)_minmax(0,1fr)_90px_40px] md:items-center">
                              <DenseField label="关联设备">
                                <div className="flex items-center gap-1">
                                  <div className="relative flex-1">
                                    <Input
                                      value={partDeviceInputValue}
                                      placeholder={!form.customerId ? "请先选择客户" : "输入关键词过滤，或点击选择设备"}
                                      autoComplete="off"
                                      disabled={loadingCustomerDevices}
                                      onFocus={() => { setPartDeviceOpenIndex(index); setPartDeviceFilter(""); }}
                                      onBlur={() => window.setTimeout(() => {
                                        setPartDeviceOpenIndex((current) => current === index ? null : current);
                                      }, 160)}
                                      onChange={(event) => { setPartDeviceOpenIndex(index); setPartDeviceFilter(event.target.value); }}
                                    />
                                    {partDeviceOpenIndex === index ? (
                                      <div
                                        className="absolute z-50 mt-1 max-h-72 w-full overflow-auto overscroll-contain rounded-md border bg-popover text-sm shadow-md"
                                        onPointerDown={(event) => event.preventDefault()}
                                        onMouseDown={(event) => event.preventDefault()}
                                      >
                                        {loadingCustomerDevices ? (
                                          <div className="flex items-center gap-2 px-3 py-2 text-muted-foreground">
                                            <span className="btn-loader" aria-hidden="true" />
                                            正在加载客户设备…
                                          </div>
                                        ) : null}
                                        {!form.customerId ? (
                                          <div className="px-3 py-2 text-muted-foreground">请先选择客户；设备未录入时可选「登记新设备」。</div>
                                        ) : null}
                                        {filteredPartDevices.length ? (
                                          <div className="border-b p-1">
                                            <div className="px-2 py-1 text-xs font-semibold text-muted-foreground">客户已有设备</div>
                                            {filteredPartDevices.map((device) => (
                                              <button
                                                key={device.id}
                                                type="button"
                                                className="flex w-full flex-col gap-0.5 rounded-md px-2 py-2 text-left hover:bg-accent"
                                                onClick={() => {
                                                  updatePart(index, { deviceInputMode: "existing", newDeviceRefDraftId: "" });
                                                  choosePartDevice(index, String(device.id));
                                                  setPartDeviceOpenIndex(null);
                                                  setPartDeviceFilter("");
                                                }}
                                              >
                                                <span className="font-medium">{deviceSelectLabel(device)}</span>
                                                <span className="text-xs text-muted-foreground">{deviceMeta(device) || "客户已有设备"}</span>
                                              </button>
                                            ))}
                                          </div>
                                        ) : null}
                                        <div className="p-1">
                                          <button
                                            type="button"
                                            className="flex w-full rounded-md px-2 py-2 text-left font-medium text-primary hover:bg-accent"
                                            onClick={() => {
                                              updatePart(index, { deviceInputMode: "new", deviceId: "", newDeviceRefDraftId: "" });
                                              setPartDeviceOpenIndex(null);
                                              setPartDeviceFilter("");
                                            }}
                                          >
                                            ＋ 登记新设备（设备未录入时）
                                          </button>
                                          {partNewDeviceRefs.map((other) => (
                                            <button
                                              key={other.draftId}
                                              type="button"
                                              className="flex w-full rounded-md px-2 py-2 text-left text-primary hover:bg-accent"
                                              onClick={() => {
                                                updatePart(index, { deviceInputMode: "new", newDeviceRefDraftId: other.draftId || "", deviceId: "", newDeviceModel: "", newDeviceSerialNo: "", newDeviceName: "", newDeviceRemark: "" });
                                                setPartDeviceOpenIndex(null);
                                                setPartDeviceFilter("");
                                              }}
                                            >
                                              ＋ 同「{other.newDeviceModel}{other.newDeviceSerialNo ? ` / ${other.newDeviceSerialNo}` : ""}」（本单已登记的新设备）
                                            </button>
                                          ))}
                                        </div>
                                        {form.customerId && !loadingCustomerDevices && !filteredPartDevices.length ? (
                                          <div className="border-t px-3 py-2 text-muted-foreground">没有匹配的客户设备，可换关键词或选「登记新设备」。</div>
                                        ) : null}
                                      </div>
                                    ) : null}
                                  </div>
                                  {part.deviceId || part.deviceInputMode === "new" ? (
                                    <Button
                                      type="button"
                                      variant="ghost"
                                      size="icon"
                                      className="h-8 w-8 shrink-0 text-muted-foreground hover:text-destructive"
                                      title="清除关联设备"
                                      onClick={() => updatePart(index, { deviceId: "", deviceInputMode: "existing" })}
                                    >
                                      <X className="h-4 w-4" />
                                    </Button>
                                  ) : null}
                                </div>
                              </DenseField>
                              
	                              
                              <DenseField label="备件或硬件部件名称">
                                <Input value={part.partName} placeholder="如：硬盘、内存条、电源模块" onChange={(event) => updatePart(index, { partName: event.target.value })} />
                              </DenseField>
	                              <div className="grid grid-cols-[minmax(0,1fr)_76px_36px] items-end gap-2 md:contents">
	                                <DenseField label="料号 / PN" className="min-w-0">
	                                  {renderModelCatalogSuggestionInput({
	                                    inputId: `service-part-${index}-part-no`,
	                                    value: part.partNo,
	                                    valueMode: "partNo",
	                                    placeholder: "料号 / PN",
	                                    onChange: (partNo) => updatePart(index, { partNo }),
	                                  })}
	                                </DenseField>
	                                <DenseField label="数量" className="min-w-0">
	                                  <Input inputMode="numeric" value={part.quantity} onChange={(event) => updatePart(index, { quantity: event.target.value })} />
	                                </DenseField>
	                                <Button type="button" variant="ghost" size="icon" className="h-9 w-9 text-muted-foreground hover:text-destructive md:self-center" onClick={() => removePart(index)} aria-label="删除部件明细">
	                                  <Trash2 className="h-4 w-4" />
	                                </Button>
	                              </div>
                              {part.deviceInputMode === "new" && part.newDeviceRefDraftId ? (
                                <div className="rounded-md border border-dashed border-primary/40 bg-primary/5 p-3 text-sm text-muted-foreground md:col-span-full">
                                  与本单已登记的新设备同一台：{(() => {
                                    const source = form.parts.find((p) => p.draftId === part.newDeviceRefDraftId);
                                    return source ? `${source.newDeviceModel || "未填型号"}${source.newDeviceSerialNo ? ` / ${source.newDeviceSerialNo}` : ""}` : "（引用失效，请重新选择）";
                                  })()}
                                </div>
                              ) : null}
                              {part.deviceInputMode === "new" && !part.newDeviceRefDraftId ? (
                                <div className="grid gap-3 rounded-md border border-dashed border-primary/40 bg-primary/5 p-3 md:col-span-full md:grid-cols-3">
                                  <Field label="新设备型号" required>
                                    {renderModelCatalogSuggestionInput({
                                      inputId: `part-${index}-new-device-model`,
                                      value: part.newDeviceModel || "",
                                      valueMode: "model",
                                      placeholder: "必填；输入可从型号库补全",
                                      onChange: (newDeviceModel) => updatePart(index, { newDeviceModel }),
                                    })}
                                  </Field>
                                  <Field label="序列号" required>
                                    <Input value={part.newDeviceSerialNo || ""} placeholder="必填" onChange={(event) => updatePart(index, { newDeviceSerialNo: event.target.value })} />
                                  </Field>
                                  <Field label="设备名称 / 位置备注">
                                    <Input value={part.newDeviceName || ""} placeholder="选填" onChange={(event) => updatePart(index, { newDeviceName: event.target.value })} />
                                  </Field>
                                  <p className="text-xs text-muted-foreground md:col-span-3">提交后自动为该客户建设备档案（维保类型「待确认」），并关联到这条备件记录。</p>
                                </div>
                              ) : null}
                            </div>
                            );
                          })}
                        </div>
                      ) : (
	                        <div className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">暂无备件或硬件部件记录</div>
                      )}
                    </div>
                  ) : null}
                </div>
              </ReportSection>
            ) : null}

            {shouldShowAttachments ? (
            <ReportSection
              sectionId="attachment"
              title="附件与支持信息"
              icon={Upload}
              step={attachmentSectionStep}
              tag={isOnsite ? "配置文件、现场照片、截图与日志" : isOffice ? "工作文档与相关附件" : "配置文件、截图与日志"}
            >
              <div className="grid grid-cols-1 gap-2.5 p-3 sm:gap-4 sm:p-4 lg:grid-cols-2">
                {visibleAttachmentPurposes.map((purpose) => {
                  const meta = ATTACHMENT_PURPOSES[purpose];
                  const Icon = meta.icon;
                  const existingFiles = existingFilesForPurpose(purpose);
                  const localFiles = localFilesForPurpose(purpose);
                  const hasAnyFiles = existingFiles.length + localFiles.length > 0;
                  const required = false;
                  const dragging = draggingAttachmentPurpose === purpose;
                  return (
                    <div
                      key={purpose}
                      className={`rounded-lg border bg-background p-2.5 transition-colors sm:p-3 ${
                        dragging ? "border-primary bg-primary/5 ring-2 ring-primary/15" : "border-border"
                      }`}
                      onDragEnter={(event) => dragAttachmentFiles(event, purpose)}
                      onDragOver={(event) => dragAttachmentFiles(event, purpose)}
                      onDragLeave={(event) => leaveAttachmentDropZone(event, purpose)}
                      onDrop={(event) => dropAttachmentFiles(event, purpose)}
                    >
                      <div className={`flex items-center justify-between gap-2.5 sm:gap-3 ${hasAnyFiles ? "mb-2.5 sm:mb-3" : "md:mb-3"}`}>
                        <div className="flex min-w-0 items-center gap-2">
                          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary">
                            <Icon className="h-4 w-4" />
                          </span>
                          <div className="min-w-0">
                            <div className="truncate text-sm font-semibold text-foreground">
                              {meta.label}{required ? <span className="ml-0.5 text-destructive">*</span> : null}
                            </div>
                            <div className="text-xs text-muted-foreground">
                              {hasAnyFiles ? `${existingFiles.length + localFiles.length} 个文件` : "未上传"}
                            </div>
                          </div>
                        </div>
                        <Label className="shrink-0">
                          <span className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-xs font-medium hover:bg-accent sm:h-[42px] sm:px-3 sm:text-sm">
                            <Upload className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
                            上传文件
                          </span>
                          <Input
                            type="file"
                            multiple
                            accept={INSPECTION_DOCUMENT_ACCEPT}
                            className="hidden"
                            onChange={(event) => {
                              void selectAttachmentFiles(purpose, Array.from(event.target.files || []), true);
                              event.currentTarget.value = "";
                            }}
                          />
                        </Label>
                      </div>

                      <div className={hasAnyFiles ? "space-y-2" : "hidden space-y-2 md:block"}>
                        <div
                          className={`hidden min-h-20 flex-col items-center justify-center rounded-lg border border-dashed px-4 py-4 text-center text-xs transition-colors md:flex ${
                            dragging ? "border-primary bg-primary/10 text-primary" : "border-border bg-muted/20 text-muted-foreground"
                          }`}
                        >
                          <Upload className="mb-2 h-5 w-5" />
                          <span className="font-medium">{dragging ? "松开鼠标上传到此分类" : "拖拽文件到这里上传"}</span>
                          <span className="mt-1">支持 PDF、Office、图片、日志文本与 ZIP，图片会自动压缩，单个文件不超过 20MB</span>
                        </div>
                        {existingFiles.map((file) => (
                          <div key={file.id} className="flex items-center justify-between gap-3 rounded-md border px-3 py-2 text-sm">
                            <button
                              type="button"
                              className="min-w-0 flex-1 text-left hover:text-primary"
                              disabled={downloadingFileId === file.id}
                              onClick={() => downloadInspectionDocument(file)}
                            >
                              <span className="block truncate font-medium" title={file.originalName || `文件 #${file.id}`}>{file.originalName || `文件 #${file.id}`}</span>
                              <span className="text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
                            </button>
                            <Button type="button" variant="outline" size="sm" disabled={downloadingFileId === file.id} onClick={() => downloadInspectionDocument(file)}>
                              {downloadingFileId === file.id ? <span className="btn-loader" aria-hidden="true" /> : <Download className="h-4 w-4" />}
                              下载
                            </Button>
                          </div>
                        ))}
                        {localFiles.map((file, fileIndex) => (
                          <div key={`${purpose}-${file.name}-${file.size}`} className="flex items-center justify-between gap-2 rounded-md border px-3 py-2 text-sm">
                            <span className="min-w-0 flex-1">
                              <span title={file.name} className="block truncate font-medium">{file.name}</span>
                              <span className="text-xs text-muted-foreground">{formatFileSize(file.size)}</span>
                            </span>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Badge variant="warning">待提交</Badge>
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className="size-7 text-muted-foreground hover:text-destructive"
                                aria-label={`移除待上传文件 ${file.name}`}
                                onClick={() => setLocalFilesForPurpose(purpose, localFiles.filter((_, idx) => idx !== fileIndex))}
                              >
                                <X className="h-4 w-4" />
                              </Button>
                            </div>
                          </div>
                        ))}
                        {!existingFiles.length && !localFiles.length ? (
                          <div className="rounded-md border border-dashed py-4 text-center text-xs text-muted-foreground">
                            暂无{attachmentPurposeLabel(purpose)}
                          </div>
                        ) : null}
                      </div>
                    </div>
                  );
                })}
              </div>
            </ReportSection>
            ) : null}

            {!isOffice ? (
              <ReportSection
                sectionId="signoff"
                title={isOnsite ? "处理结果与确认" : "处理结果"}
                icon={CheckCircle}
                step={signoffSectionStep}
                tag={isOnsite ? "客户确认与签名" : "选择本次处理结论"}
              >
                <div className="grid grid-cols-1 gap-3 p-3 sm:gap-4 sm:p-4 md:grid-cols-2">
	                  <Field label="处理结果" required>
                    <Select value={form.result || "resolved"} onValueChange={(value) => patchForm({ result: value })}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {RESULT_OPTIONS.map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                  </Field>
                  {isOnsite ? (
                    <>
                      <div className="space-y-2.5 sm:space-y-3 md:col-span-2">
                        <div className="grid grid-cols-2 gap-2">
                          <button
                            type="button"
                            className={`flex min-h-11 items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors sm:min-h-16 sm:gap-3 sm:px-3 ${form.customerSignatureMode === "onsite" ? "border-primary bg-primary/10 text-primary" : "bg-background hover:border-primary/40"}`}
                            onClick={() => patchForm({ customerSignatureMode: "onsite" })}
                          >
                            <PenLine className="h-4 w-4 shrink-0" />
                            <span className="min-w-0">
	                              <span className="block truncate text-[13px] font-semibold sm:text-sm">现场手写签名</span>
	                              <span className="hidden text-xs text-muted-foreground sm:block">客户在工程师设备上完成手写确认</span>
                            </span>
                          </button>
                          <button
                            type="button"
                            className={`flex min-h-11 items-center gap-2 rounded-lg border px-2.5 py-2 text-left transition-colors sm:min-h-16 sm:gap-3 sm:px-3 ${form.customerSignatureMode === "electronic" ? "border-primary bg-primary/10 text-primary" : "bg-background hover:border-primary/40"}`}
                            onClick={() => patchForm({ customerSignatureMode: "electronic", customerSignature: "", customerSignatureFileId: "" })}
                          >
                            <Share2 className="h-4 w-4 shrink-0" />
                            <span className="min-w-0">
	                              <span className="block truncate text-[13px] font-semibold sm:text-sm">电子签署确认函</span>
	                              <span className="hidden text-xs text-muted-foreground sm:block">提交后生成签署链接及二维码，可通过系统分享或邮件发送</span>
                            </span>
                          </button>
                        </div>
                        {electronicSignatureSelected ? (
                          <div className="rounded-lg border border-primary/20 bg-primary/5 px-3 py-2 text-xs text-muted-foreground sm:text-sm">
	                            适用于客户不在现场或无法现场签名的情况。提交后服务记录将进入待客户签署状态，并显示签署链接分享面板。
                          </div>
                        ) : (
                          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 px-2.5 text-xs sm:hidden"
                              onClick={() => setSignatureFullscreenOpen(true)}
                            >
                              <PenLine className="h-3.5 w-3.5" />
                              横屏全屏签
                            </Button>
                            <Button type="button" size="sm" variant="outline" className="h-8 px-2.5 text-xs sm:h-9 sm:px-3 sm:text-sm" onClick={useLatestCustomerSignature} disabled={loadingLatestSignature}>
                              {loadingLatestSignature ? <span className="btn-loader" aria-hidden="true" /> : <History className="h-3.5 w-3.5 sm:h-4 sm:w-4" />}
	                              使用最近签名
                            </Button>
                            <Button
                              type="button"
                              size="sm"
                              variant="outline"
                              className="h-8 px-2.5 text-xs sm:h-9 sm:px-3 sm:text-sm"
                              onClick={() => patchForm({ customerSignature: "", customerSignatureFileId: "" })}
                              disabled={!form.customerSignature && !form.customerSignatureFileId}
                            >
                              <Trash2 className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
	                              清除
                            </Button>
                            {form.customerSignatureFileId ? (
                              <Badge variant="success">
                                <CheckCircle className="h-3 w-3" />
	                                已用历史签名
                              </Badge>
                            ) : null}
                          </div>
                        )}
                      </div>
                      {!electronicSignatureSelected ? (
                        <div className="md:col-span-2">
	                        <Field label="客户现场签名" required>
                          <SignaturePad value={form.customerSignature} onChange={(value) => patchForm({ customerSignature: value, customerSignatureFileId: "" })} rotated={false} />
                        </Field>
                      </div>
                      ) : null}
                    </>
                  ) : null}
                </div>
              </ReportSection>
            ) : null}
            {/* 保存/提交栏：文档流底部（不悬浮,避免遮挡与定位问题） */}
            <div id="report-submit-actions" className="-mx-3 border-t bg-background/95 sm:mx-0 sm:rounded-lg sm:border">
              <div className="flex gap-2 px-3 pb-[calc(0.75rem+env(safe-area-inset-bottom,0px))] pt-3 sm:pb-3 lg:justify-end">
                <Button className="h-10 flex-1 lg:flex-none" variant="outline" onClick={() => saveDraft(false)} disabled={saving || formLoading}>
                  <Save className="h-4 w-4" />
                  <span className="sm:hidden">保存</span>
                  <span className="hidden sm:inline">保存草稿</span>
                </Button>
                <Button
                  className="h-10 flex-1 lg:flex-none"
                  onClick={submit}
                  disabled={saving || formLoading || uploadingFiles}
                  aria-label={electronicSignatureSelected && !form.customerSignature && !form.customerSignatureFileId ? "提交并生成签署链接" : "提交服务记录"}
                >
                  {saving || uploadingFiles ? <span className="btn-loader" aria-hidden="true" /> : <PenLine className="h-4 w-4" />}
                  <span className="sm:hidden">提交</span>
                  <span className="hidden sm:inline">{electronicSignatureSelected && !form.customerSignature && !form.customerSignatureFileId ? "提交并生成签署链接" : "提交服务记录"}</span>
                </Button>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
    <FullscreenSignatureDialog
      open={signatureFullscreenOpen}
      value={form.customerSignature}
      onOpenChange={setSignatureFullscreenOpen}
      onChange={(value) => patchForm({ customerSignature: value, customerSignatureFileId: "" })}
    />
    <Dialog open={signatureShareOpen} onOpenChange={setSignatureShareOpen}>
      <DialogContent className="max-h-[92vh] supports-[height:100dvh]:max-h-[92dvh] overflow-y-auto sm:max-w-[720px]">
        <DialogHeader>
	          <DialogTitle>发送电子签署确认函</DialogTitle>
          <DialogDescription>
	            客户可通过链接或二维码打开确认函，查看服务内容后完成手写签署。
          </DialogDescription>
        </DialogHeader>
        <div className="grid gap-4">
          <div className="rounded-lg border bg-muted/30 p-3">
            <div className="mb-1 text-xs font-medium text-muted-foreground">签署链接</div>
	            <div className="break-all text-sm font-medium text-foreground">{signatureRequestUrl || "正在生成链接…"}</div>
          </div>
          <div className="grid gap-4 md:grid-cols-[220px_minmax(0,1fr)]">
            <div className="grid h-[220px] w-[220px] place-items-center justify-self-center rounded-lg border bg-background">
              {signatureQrCodeUrl ? (
	                <img className="h-[204px] w-[204px]" src={signatureQrCodeUrl} alt="电子签署二维码" />
              ) : (
                <div className="flex flex-col items-center gap-2 text-sm text-muted-foreground">
                  <QrCode className="h-6 w-6" />
	                  正在生成二维码…
                </div>
              )}
            </div>
            <div className="grid content-start gap-3">
              <Field label="客户邮箱（可选）">
                <Input
                  type="email"
                  value={signatureRecipientEmail}
                  placeholder="customer@example.com"
                  onChange={(event) => setSignatureRecipientEmail(event.target.value)}
                />
              </Field>
              <Button type="button" onClick={sendSignatureRequestMail} disabled={signatureRequestLoading}>
                {signatureRequestLoading ? <span className="btn-loader" aria-hidden="true" /> : <Send className="h-4 w-4" />}
                发送邮件
              </Button>
              <Button type="button" variant="outline" onClick={nativeShareSignatureRequest} disabled={!signatureRequestUrl}>
                <Share2 className="h-4 w-4" />
                系统分享
              </Button>
              <Button type="button" variant="outline" onClick={copySignatureRequestLink} disabled={!signatureRequestUrl}>
                <Copy className="h-4 w-4" />
                复制链接
              </Button>
            </div>
          </div>
          {signatureShareNotice ? (
            <div className="rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-700">
              {signatureShareNotice}
            </div>
          ) : null}
          {signatureShareError ? <InlineError message={signatureShareError} /> : null}
        </div>
        <div className="flex justify-end gap-2">
          <Button type="button" variant="outline" onClick={() => navigate("/service-report", { replace: true })}>
	            返回工单列表
          </Button>
          <Button type="button" onClick={() => setSignatureShareOpen(false)}>
	            留在当前页面
          </Button>
        </div>
      </DialogContent>
    </Dialog>
    </>
  );
}
