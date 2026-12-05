import { Fragment, useEffect, useMemo, useRef, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { useSearchParams } from "react-router-dom";
import { Briefcase, CalendarClock, CalendarDays, CalendarOff, Check, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, ChevronUp, Clock3, Download, ExternalLink, Eye, Hourglass, Loader2, Paperclip, Pencil, Plus, RefreshCw, RotateCcw, Save, Search, Send, Settings2, ShieldCheck, Trash2, Users, Wallet, X, BellRing } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { ErrorToast } from "@/components/ErrorToast";
import { PageContainer, PageHeader } from "@/components/PageHeader";
import { PdfPreview } from "@/components/PdfPreview";
import { ServiceOrderDetailDialog } from "@/components/ServiceOrderDetailDialog";
import { AttendanceDuty } from "@/pages/AttendanceDuty";
import { AttendanceApplyDrawer } from "@/pages/AttendanceApplyDrawer";
import { useAuth } from "@/contexts/AuthContext";
import { mergeServiceOrderApprovalDetail, type ServiceOrderDetailFile, type ServiceOrderDetailItem } from "@/lib/service-order-detail";
import { api } from "@/services/api";
import { formatCount, formatDate } from "@/lib/format";
import { EmptyState } from "@/components/EmptyState";
import { HelpTooltip } from "@/components/HelpTooltip";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { ReasonConfirmDialog } from "@/components/ReasonConfirmDialog";
import { ResponsiveCard, ResponsiveList } from "@/components/ResponsiveList";
import { RequestList, requestTypeLabel } from "@/components/attendance/RequestList";
import { BalanceLedgerTooltip } from "@/components/attendance/BalanceLedgerTooltip";
import { TeamCalendar } from "@/components/attendance/TeamCalendar";
import { HolidayPanel } from "@/components/attendance/HolidayPanel";
import { SettingsHolidays, type HolidayDraft, type HolidaySyncPreview } from "@/components/attendance/SettingsHolidays";
import { SettingsLeaveTypes } from "@/components/attendance/SettingsLeaveTypes";
import { ReportExportDialog } from "@/components/attendance/ReportExportDialog";
import { BatchBalanceDialog, EmployeeManageDialog } from "@/components/attendance/EmployeeDialogs";
import { AnnualLeaveSettlementCard } from "@/components/attendance/AnnualLeaveSettlementCard";

// 法定节假日说明文案已迁 SettingsHolidays；审批链规则说明保留在本页（设置-审批流程视图使用）
const APPROVAL_RULE_HELP = "审批链按固定模型自动推导，无需逐级配置：普通员工 = 直属主管 → 行政主管；工程/销售主管 = 行政主管 → 运营负责人；行政主管本人 = 运营负责人；请假满 3 天自动追加运营负责人终审。直属主管映射为「行政主管」时等同无直属主管步骤（自动去重）。管理员与行政主管拥有全部假勤权限，可审批任意环节。";

const ANNUAL_LEAVE_HELP = "特休（特别休假，即年假）按天计，1 天＝8 小时；年初按档位表自动发放、跨档自动补差；年末先作废往年未用完余额，当年剩余按折算率（陆籍/台籍·常规 50%，台籍·特批 60%）向下取整 0.5 天结转次年（特殊规则员工以档案配置为准）。";
import {
  LEAVE_TYPE_LABELS,
  OVERTIME_DAY_TYPE_LABELS,
  SERVICE_MODE_LABELS,
  SERVICE_TYPE_LABELS,
  addHoursValue,
  annualBalanceDays,
  annualLeaveRange,
  type LeaveQuotaInfo,
  type LeaveTypeItem,
  ANNUAL_LEAVE_SCHEME_LABELS,
  applyAnnualLeaveRange,
  createBlankForm,
  dateIndex,
  dateValue,
  days,
  formatCarryoverSummary,
  carryoverModeBadge,
  ANNUAL_LEDGER_ACTION_LABELS,
  formatDateTime,
  hours,
  nowLocalValue,
  overtimePayLabel,
  overtimeRows,
  parseLocalDateTime,
  previewOvertimeHours,
  toDateTimeLocal,
  workingLeaveSummary,
  type AnnualLeavePeriod,
  type AttendanceRequest,
  type EmployeeProfile,
  type LegalHolidayItem,
  type OvertimeSegment,
  type OvertimeServiceOrder,
  type RequestType,
  type ServiceOrderSummary,
  NATIONALITY_LABELS,
  REQUEST_TYPE_LABELS,
  annualUsageDays,
  monthDateRange,
  roleLabel,
  serviceOrderTypeLabel,
} from "@/pages/attendance-shared";

type AttendanceTab = "approve" | "calendar" | "records" | "employees" | "settings" | "duty";

// ===== 员工卡片完整假勤信息（jian 验收反馈：单个员工的信息不依赖页面底部汇总卡） =====

/** 年末结转明细：模式徽章 + 当前余额/往年作废/当年折算基数/预计结转次年，关键数字不截断 */
function EmployeeCarryoverDetail({ employee }: { employee: EmployeeProfile }) {
  const preview = employee.annualLeaveCarryoverPreview;
  if (employee.attendanceEnabled === false) {
    return <span className="text-muted-foreground">不参与假勤，不进行年末结转</span>;
  }
  if (!preview) return <span className="text-muted-foreground">-</span>;
  const badge = carryoverModeBadge(preview);
  if (preview.mode === "no_entitlement") {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {badge ? <Badge variant={badge.variant}>{badge.text}</Badge> : null}
        <span className="text-xs text-muted-foreground">自动发放与年末折算均跳过</span>
      </span>
    );
  }
  if (preview.mode === "zero") {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        {badge ? <Badge variant={badge.variant}>{badge.text}</Badge> : null}
        <span className="tabular-nums">当前 {days(preview.balanceDays)} 天 → 年末归零</span>
      </span>
    );
  }
  const expired = Number(preview.priorExpiredDays || 0);
  return (
    <span className="flex flex-col gap-1">
      <span className="flex flex-wrap items-center gap-1.5">
        {badge ? <Badge variant={badge.variant}>{badge.text}</Badge> : null}
        {expired > 0 ? (
          <span className="tabular-nums text-amber-600">往年作废 -{days(expired)} 天</span>
        ) : null}
      </span>
      <span className="tabular-nums">
        当前 {days(preview.balanceDays)} 天
        {expired > 0 ? ` · 当年折算基数 ${days(preview.remainingDays ?? preview.balanceDays)} 天 × ${preview.rate}` : ` × ${preview.rate}`}
        {" → "}
        <span className="font-semibold">预计结转 {days(preview.resultDays)} 天</span>
      </span>
    </span>
  );
}

/** 次年跨档：有跨档才显示（生效日 + 现档→新档 + 自动增加天数） */
function EmployeeNextYearUpgradeLine({ employee }: { employee: EmployeeProfile }) {
  const upgrade = employee.annualLeaveNextYearUpgrade;
  if (!upgrade) return null;
  return (
    <span className="flex flex-wrap items-center gap-1.5 tabular-nums">
      <span className="text-muted-foreground">{upgrade.effectiveDate} 起</span>
      <span>满 {upgrade.currentTierYears} 年 · {days(upgrade.currentDays)} 天 → 满 {upgrade.nextTierYears} 年 · {days(upgrade.nextDays)} 天</span>
      {upgrade.skippedNoEntitlement ? (
        <Badge variant="outline">无特休权益 · 跳过</Badge>
      ) : (
        <span className="font-semibold text-emerald-600">自动 +{days(upgrade.deltaDays)} 天</span>
      )}
    </span>
  );
}

/** 次年总计（jian 验收反馈）：次年 1 月 1 日总特休 = 预计结转 + 次年按档位全额发放；无权益整行跳过 */
function EmployeeNextYearTotalLine({ employee }: { employee: EmployeeProfile }) {
  if (employee.attendanceEnabled === false) {
    return <span className="text-muted-foreground">不参与假勤，无次年特休</span>;
  }
  const total = employee.annualLeaveNextYearTotal;
  if (!total) return <span className="text-muted-foreground">-</span>;
  if (total.skipped === "no_entitlement") {
    return (
      <span className="flex flex-wrap items-center gap-1.5">
        <Badge variant="outline" title={employee.annualLeaveEntitledNote || undefined}>无特休权益 · 跳过</Badge>
        <span className="text-xs text-muted-foreground">次年不结转也不发放</span>
      </span>
    );
  }
  return (
    <span className="tabular-nums">
      次年 1 月 1 日总特休 <span className="font-semibold">{days(total.totalDays)} 天</span>
      <span className="text-xs text-muted-foreground">（结转 {days(total.carryoverDays)} + 次年发放 {days(total.grantDays)}）</span>
    </span>
  );
}

/** 最近 5 笔特休台账变动（类型 / 变动天数 / 时间），复用 listEmployees 随卡下发的 recentAnnualLeaveLogs */
function EmployeeRecentAnnualLeaveLogs({ employee }: { employee: EmployeeProfile }) {
  const logs = employee.recentAnnualLeaveLogs || [];
  if (!logs.length) return <span className="text-muted-foreground">暂无特休变动记录</span>;
  return (
    <span className="flex flex-col gap-1">
      {logs.map((log) => (
        <span key={log.id} className="flex flex-wrap items-baseline gap-x-2 text-xs">
          <span className="shrink-0">{ANNUAL_LEDGER_ACTION_LABELS[log.action] || log.action}</span>
          <span className={`shrink-0 font-semibold tabular-nums ${log.delta > 0 ? "text-emerald-600" : log.delta < 0 ? "text-red-600" : "text-muted-foreground"}`}>
            {log.delta > 0 ? `+${days(log.delta)}` : days(log.delta)} 天
          </span>
          <span className="text-muted-foreground tabular-nums">{formatDateTime(log.createdAt)}</span>
        </span>
      ))}
    </span>
  );
}

// 待办中心等外部入口通过 ?tab=approve 深链定位考勤页签
const ATTENDANCE_TABS: AttendanceTab[] = ["approve", "calendar", "records", "employees", "settings", "duty"];
function parseTabParam(value: string | null): AttendanceTab {
  return ATTENDANCE_TABS.includes(value as AttendanceTab) ? (value as AttendanceTab) : "approve";
}



interface ProofPreview {
  url: string;
  originalName: string;
  mimeType: string;
  pdfData?: Uint8Array;
}


interface DutyPendingBatch {
  month: string;
  status: string;
  recordCount: number;
  unitsSum: number;
  submittedAt: string | null;
  autoSubmitted: boolean;
  rejectedReason?: string | null;
}

interface DutyDetailRecord {
  id: number;
  duty_date: string;
  duty_end_date?: string | null;
  employee_name: string;
  duty_type: string;
  reason: string;
  units: number;
}

interface MonthlyReportItem {
  employeeId: number | string;
  employeeName?: string;
  annualLeaveDays?: number;
  annualLeaveHours?: number;
  sickLeaveHours?: number;
  personalLeaveHours?: number;
  marriageLeaveHours?: number;
  bereavementLeaveHours?: number;
  overtimeHours?: number;
  overtimeToCompHours?: number;
  overtimeToPayHours?: number;
  legalHolidayOvertimePayHours?: number;
  overtimePayWeightedHours?: number;
  compTimeUsedHours?: number;
  annualLeaveBalanceDays?: number;
  annualLeaveBalanceHours?: number;
  compTimeBalanceHours?: number;
  /** 假别动态聚合（spec 004）：key 为假别 code；病假附当年带薪额度使用情况 */
  leaveTypeHours?: Record<string, number>;
  sickLeaveYtd?: LeaveQuotaInfo | null;
}

interface RoleOption {
  role: string;
  label: string;
}

// 统一原因/确认对话框（ReasonConfirmDialog）的待执行动作描述
interface PendingConfirmAction {
  title: string;
  description?: ReactNode;
  warning?: ReactNode;
  reasonRequired?: boolean;
  reasonLabel?: string;
  reasonPlaceholder?: string;
  confirmLabel: string;
  destructive?: boolean;
  run: (reason: string) => Promise<boolean>;
}

interface ApprovalRoleRuleStep {
  stepOrder: number;
  approverRole: string;
  approverRoleLabel?: string;
}

interface ApprovalRoleRule {
  applicantRole: string;
  applicantRoleLabel?: string;
  steps: ApprovalRoleRuleStep[];
}

interface ApprovalRoleRulePayload {
  roles?: RoleOption[];
  items?: ApprovalRoleRule[];
}




// 与后端 listRequests 的 LIMIT 保持一致：达到即视为截断，提示用日期范围查档
const RECORDS_LIMIT = 300;




function todayMonth() {
  return new Date().toISOString().slice(0, 7);
}


function todayYear() {
  return new Date().getFullYear().toString();
}



// 审批链 v4 自动推导（与后端 workflow.js deriveApprovalRoles 保持一致，用于设置页实时预览）
const APPROVAL_FINAL_ROLE = "administrative_supervisor";
const APPROVAL_ESCALATION_ROLE = "operations_director";
const APPROVAL_ESCALATION_APPLICANT_ROLES = new Set(["engineering_supervisor", "sales_supervisor"]);

function deriveApprovalChainPreview(applicantRole: string, supervisorRole?: string) {
  if (applicantRole === "admin" || applicantRole === APPROVAL_ESCALATION_ROLE) return { chain: [] as string[], longLeaveEscalation: false };
  if (applicantRole === APPROVAL_FINAL_ROLE) return { chain: [APPROVAL_ESCALATION_ROLE], longLeaveEscalation: false };
  const escalated = APPROVAL_ESCALATION_APPLICANT_ROLES.has(applicantRole);
  const chain: string[] = [];
  const skip = new Set([applicantRole, APPROVAL_FINAL_ROLE, APPROVAL_ESCALATION_ROLE, "admin"]);
  if (!escalated && supervisorRole && !skip.has(supervisorRole)) chain.push(supervisorRole);
  chain.push(APPROVAL_FINAL_ROLE);
  if (escalated) chain.push(APPROVAL_ESCALATION_ROLE);
  return { chain, longLeaveEscalation: !escalated };
}







export function Attendance() {
  const { hasPermission, user } = useAuth();
  // 调休资格（产品裁决 2026-08-28）：仅工程师与司机；无资格者不展示调休余额
  const canCompTime = ["engineer", "driver"].includes(String(user?.role || ""));
  const canApply = hasPermission("attendance.apply");
  const canApprove = hasPermission("attendance.approve");
  const canViewAll = hasPermission("attendance.view", "attendance.admin.approve", "attendance.hr.approve", "attendance.vp.approve", "attendance.manage");
  // 申请明细可见性（2026-08-24 裁决）：全员查档限 view-all 角色；有审批权限者可见审批链与自己相关的申请（scope=related）
  const canViewRecords = canViewAll || canApprove;
  const canExportReport = hasPermission("attendance.report.export");
  const canManage = hasPermission("attendance.manage");
  const canAdminApprove = hasPermission("attendance.admin.approve");
  const canViewDuty = hasPermission("attendance.duty.manage", "attendance.duty.admin.approve");
  const canDutyApprove = hasPermission("attendance.duty.admin.approve");
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeTab, setActiveTab] = useState<AttendanceTab>(() => parseTabParam(searchParams.get("tab")));
  const [recordView, setRecordView] = useState<"detail" | "summary">(() => searchParams.get("record") === "summary" ? "summary" : "detail");
  // 考勤设置子视图：审批流程 / 工作日历；角色审批链默认折叠，展开后才可编辑
  const [settingsView, setSettingsView] = useState<"rules" | "holidays" | "leaveTypes">(() => {
    const view = searchParams.get("view");
    return view === "holidays" || view === "leaveTypes" ? view : "rules";
  });
  const [applyOpen, setApplyOpen] = useState(false);
  // 编辑重提（spec 020）：非空时抽屉进入修改模式（预填原单，提交走 update+submit）
  const [editingRequest, setEditingRequest] = useState<AttendanceRequest | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [mine, setMine] = useState<AttendanceRequest[]>([]);
  const [mineStatus, setMineStatus] = useState("all");
  const [supervisorTodo, setSupervisorTodo] = useState<AttendanceRequest[]>([]);
  const [allRequests, setAllRequests] = useState<AttendanceRequest[]>([]);
  const [myProfile, setMyProfile] = useState<EmployeeProfile | null>(null);
  const [employees, setEmployees] = useState<EmployeeProfile[]>([]);
  const [proofPreview, setProofPreview] = useState<ProofPreview | null>(null);
  const [proofImageSize, setProofImageSize] = useState<{ width: number; height: number } | null>(null);
  const [roleOptions, setRoleOptions] = useState<RoleOption[]>([]);
  const [supervisorRules, setSupervisorRules] = useState<Array<{ applicantRole: string; applicantRoleLabel?: string; supervisorRole: string }>>([]);
  const [supervisorRuleDrafts, setSupervisorRuleDrafts] = useState<Record<string, string>>({});
  const [supervisorRulesSaving, setSupervisorRulesSaving] = useState(false);
  // 员工余额表多选：点击行切换、Shift 连选、按住拖动框选（交互与 MR 采购卡一致）
  const [selectedEmployeeIds, setSelectedEmployeeIds] = useState<Set<string>>(new Set());
  // 员工相关弹窗：draft 与保存态内化在 components/attendance/EmployeeDialogs
  const [settlementRefreshKey, setSettlementRefreshKey] = useState(0);
  const [manageEmployee, setManageEmployee] = useState<EmployeeProfile | null>(null);
  // 员工卡片展开详情（jian 验收反馈：桌面行内展开完整假勤信息，与移动卡字段同源）
  const [expandedEmployeeId, setExpandedEmployeeId] = useState<string | null>(null);
  // 「不参与考勤」员工默认隐藏（与年末结转汇总卡口径一致），开关打开才显示（jian 验收反馈）
  const [showDisabledEmployees, setShowDisabledEmployees] = useState(false);
  const visibleEmployees = useMemo(
    () => (showDisabledEmployees ? employees : employees.filter((employee) => employee.attendanceEnabled !== false)),
    [employees, showDisabledEmployees],
  );
  const [batchBalanceOpen, setBatchBalanceOpen] = useState(false);
  const selectedEmployeesList = useMemo(() => employees.filter((employee) => selectedEmployeeIds.has(String(employee.id))), [employees, selectedEmployeeIds]);
  // 值班津贴待终审批次（审批 tab 与值班 tab 双入口，状态实时同步）
  const [dutyPendingBatches, setDutyPendingBatches] = useState<DutyPendingBatch[]>([]);
  const [dutyBatchSaving, setDutyBatchSaving] = useState(false);
  const [dutyDetail, setDutyDetail] = useState<{ month: string; records: DutyDetailRecord[] } | null>(null);
  const [dutyDetailLoading, setDutyDetailLoading] = useState(false);
  const employeeDragRef = useRef<{ active: boolean; mode: "add" | "remove" }>({ active: false, mode: "add" });
  const employeeAnchorRef = useRef<string | null>(null);
  const employeeCardRef = useRef<HTMLDivElement | null>(null);
  // 点击工单号先显示申请快照，再加载完整工单详情；申请时的核心事实仍以快照为准。
  const [previewOrder, setPreviewOrder] = useState<ServiceOrderSummary | null>(null);
  const [previewOrderLoading, setPreviewOrderLoading] = useState(false);
  const [previewOrderError, setPreviewOrderError] = useState("");
  const [previewOrderFileId, setPreviewOrderFileId] = useState<string | number | null>(null);
  const previewOrderRequestRef = useRef(0);
  const [recordStatus, setRecordStatus] = useState("all");
  const [recordType, setRecordType] = useState("all");
  const [recordKeyword, setRecordKeyword] = useState("");
  const [recordStartDate, setRecordStartDate] = useState("");
  const [recordEndDate, setRecordEndDate] = useState("");
  // 高危操作统一确认对话框（驳回/退回/作废/撤回/停用节假日）
  const [pendingAction, setPendingAction] = useState<PendingConfirmAction | null>(null);
  const [pendingActionSaving, setPendingActionSaving] = useState(false);
  const [reportMonth, setReportMonth] = useState(todayMonth());
  const [reportItems, setReportItems] = useState<MonthlyReportItem[]>([]);
  const [reportLeaveTypes, setReportLeaveTypes] = useState<LeaveTypeItem[]>([]);
  const [reportExportOpen, setReportExportOpen] = useState(false);
  const [holidayYear, setHolidayYear] = useState(todayYear());
  const [applicationHolidays, setApplicationHolidays] = useState<LegalHolidayItem[]>([]);
  const [legalHolidays, setLegalHolidays] = useState<LegalHolidayItem[]>([]);
  const [holidayDraft, setHolidayDraft] = useState({ date: dateValue(), name: "", dayType: "legal_holiday" });
  // 审批页节假日展示按所选年份前端过滤（与申请抽屉共用 load 的全量数据，不再重复请求）
  const [publicHolidayYear, setPublicHolidayYear] = useState(todayYear());
  // 同步官方节假日：多源拉取预览（任意年份），确认后写入；来年数据由后端定时任务自动同步
  const [syncYear, setSyncYear] = useState(String(Number(todayYear()) + 1));
  const [syncPreview, setSyncPreview] = useState<{
    items: Array<{ date: string; name: string; dayType: string }>;
    warnings: string[];
    sources: Array<{ label: string; count: number; error?: string | null }>;
  } | null>(null);
  const [syncLoading, setSyncLoading] = useState(false);
  const [syncSaving, setSyncSaving] = useState(false);

  async function load() {
    setLoading(true);
    setError("");
    try {
      const calls: Array<Promise<any>> = [
        api.get("/attendance/me").catch(() => ({ item: null })),
        api.get("/attendance/requests?scope=mine"),
        api.get("/attendance/requests?scope=supervisor"),
        api.get("/attendance/legal-holidays"),
      ];
      if (canViewAll) {
        calls.push(api.get("/attendance/employees"));
        calls.push(api.get("/attendance/supervisor-role-rules"));
      }
      const [meData, mineData, supervisorData, applicationHolidayData, employeeData, roleRuleData] = await Promise.all(calls);
      setMyProfile((meData?.item || null) as EmployeeProfile | null);
      setMine((mineData?.items || []) as AttendanceRequest[]);
      setSupervisorTodo((supervisorData?.items || []) as AttendanceRequest[]);
      setApplicationHolidays((applicationHolidayData?.items || []) as LegalHolidayItem[]);
      if (canViewAll) {
        const supervisorRulesData = (roleRuleData || {}) as { roles?: RoleOption[]; items?: Array<{ applicantRole: string; applicantRoleLabel?: string; supervisorRole: string }> };
        const ruleItems = supervisorRulesData.items || [];
        setEmployees((employeeData?.items || []) as EmployeeProfile[]);
        setSettlementRefreshKey((current) => current + 1);
        setRoleOptions(supervisorRulesData.roles || []);
        setSupervisorRules(ruleItems);
        setSupervisorRuleDrafts(Object.fromEntries(ruleItems.map((item) => [item.applicantRole, item.supervisorRole])));
      }
      // 子表各自带权限/参数守卫，幂等可重复调用
      await Promise.all([loadAllRequests(), loadReportItems(), loadLegalHolidays()]);
    } catch (e) {
      setError(e instanceof Error ? e.message : "加载失败");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canViewAll]);

  // 申请明细独立加载：日期范围变化只重拉本列表，不动整页；
  // 无全员查档权限的审批人退化为 scope=related（仅审批链相关），操作成功后由 load() 顺带调用保持新鲜
  async function loadAllRequests() {
    if (!canViewRecords) return;
    try {
      const params = new URLSearchParams({ scope: canViewAll ? "all" : "related" });
      if (recordStartDate) params.set("startDate", recordStartDate);
      if (recordEndDate) params.set("endDate", recordEndDate);
      const data = await api.get(`/attendance/requests?${params.toString()}`);
      setAllRequests((data?.items || []) as AttendanceRequest[]);
    } catch { /* 静默：主 load 已统一报错，避免双 toast */ }
  }

  useEffect(() => {
    loadAllRequests();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canViewRecords, canViewAll, recordStartDate, recordEndDate]);

  // 月度汇总独立加载：切换月份只重拉本报表，不动整页
  async function loadReportItems() {
    if (!canViewAll) return;
    try {
      const data = await api.get(`/attendance/reports/monthly?month=${reportMonth}`);
      setReportItems((data?.items || []) as MonthlyReportItem[]);
      setReportLeaveTypes(Array.isArray(data?.leaveTypes) ? data.leaveTypes : []);
    } catch { /* 静默：主 load 已统一报错，避免双 toast */ }
  }

  useEffect(() => {
    loadReportItems();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canViewAll, reportMonth]);

  // 考勤设置-工作日历独立加载：年份输满 4 位才发请求（避免逐击键触发整页重载）
  async function loadLegalHolidays() {
    if (!canViewAll || !/^\d{4}$/.test(holidayYear)) return;
    try {
      const data = await api.get(`/attendance/legal-holidays?year=${holidayYear}`);
      setLegalHolidays((data?.items || []) as LegalHolidayItem[]);
    } catch { /* 静默：同上 */ }
  }

  useEffect(() => {
    loadLegalHolidays();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canViewAll, holidayYear]);

  // 员工余额表：松开鼠标结束框选；点击卡片外空白处时清除已选（与 MR 采购卡一致）
  useEffect(() => {
    const stop = () => { employeeDragRef.current.active = false; };
    window.addEventListener("mouseup", stop);
    return () => window.removeEventListener("mouseup", stop);
  }, []);

  useEffect(() => {
    const onDocumentMouseDown = (event: MouseEvent) => {
      if (!selectedEmployeeIds.size) return;
      // 弹窗（portal 渲染在 body 下、不在员工卡片内）或下拉浮层（listbox/popper）内部的点击不清空已选员工
      if (event.target instanceof Element && event.target.closest('[role="dialog"], [role="listbox"], [role="menu"], [data-radix-popper-content-wrapper]')) return;
      if (employeeCardRef.current && !employeeCardRef.current.contains(event.target as Node)) setSelectedEmployeeIds(new Set());
    };
    document.addEventListener("mousedown", onDocumentMouseDown);
    return () => document.removeEventListener("mousedown", onDocumentMouseDown);
  }, [selectedEmployeeIds.size]);



  const pendingMine = useMemo(
    () => mine.filter((item) => ["draft", "pending_delegate", "pending_approval", "pending_supervisor", "pending_hr", "pending_vp", "pending_admin"].includes(item.status || "")).length,
    [mine],
  );
  // 「我的申请」状态筛选：pending 聚合所有 pending_* 步骤，closed 聚合已撤回/已作废
  const filteredMine = useMemo(() => {
    if (mineStatus === "all") return mine;
    if (mineStatus === "pending") return mine.filter((item) => String(item.status || "").startsWith("pending_"));
    // spec 020：撤回/驳回回草稿，归「待提交」分组；closed 仅余历史终态与作废
    if (mineStatus === "draft") return mine.filter((item) => item.status === "draft");
    if (mineStatus === "closed") return mine.filter((item) => ["withdrawn", "voided"].includes(item.status || ""));
    return mine.filter((item) => item.status === mineStatus);
  }, [mine, mineStatus]);
  const supervisorPending = useMemo(
    () => supervisorTodo.filter((item) => ["pending_delegate", "pending_approval", "pending_supervisor", "pending_hr", "pending_vp"].includes(item.status || "")),
    [supervisorTodo],
  );
  const adminPending = useMemo(
    () => (canAdminApprove ? allRequests.filter((item) => item.status === "pending_admin") : []),
    [allRequests, canAdminApprove],
  );
  const approvalTodos = useMemo(() => {
    const seen = new Set(supervisorPending.map((item) => String(item.id)));
    return [...supervisorPending, ...adminPending.filter((item) => !seen.has(String(item.id)))];
  }, [supervisorPending, adminPending]);
  // 代理确认待办：被指定为代理人的工程师/司机没有 attendance.approve 权限，但必须能看到并处理（2026-09-03 修复：待办中心能跳到但考勤页不渲染）
  const delegateTodos = useMemo(() => supervisorPending.filter((item) => item.status === "pending_delegate"), [supervisorPending]);
  const isApprover = (canApprove && (!canApply || canAdminApprove || supervisorPending.length > 0)) || delegateTodos.length > 0;

  const tabs = useMemo(() => {
    const items: Array<{ key: AttendanceTab; label: string; count?: number }> = [
      { key: "approve", label: canApply ? "申请与审批" : "审批待办", count: approvalTodos.length },
    ];
    if (canViewRecords) {
      items.push({ key: "records", label: canViewAll ? "记录与报表" : "申请明细" });
    }
    items.push({ key: "calendar", label: "团队日历" });
    if (canManage) items.push({ key: "employees", label: "员工与余额" });
    if (canManage) items.push({ key: "settings", label: "假勤设置" });
    if (canViewDuty) items.push({ key: "duty", label: "值班津贴" });
    return items;
  }, [canApply, canViewAll, canViewRecords, canManage, canViewDuty, approvalTodos.length]);

  useEffect(() => {
    if (!tabs.some((tab) => tab.key === activeTab)) setActiveTab("approve");
  }, [tabs, activeTab]);

  // 页签与子视图写入 URL，刷新后保持当前位置（?tab= 同时供待办中心等外部深链使用）
  useEffect(() => {
    const next = new URLSearchParams(searchParams);
    if (activeTab === "approve") next.delete("tab"); else next.set("tab", activeTab);
    if (activeTab === "settings" && settingsView !== "rules") next.set("view", settingsView); else next.delete("view");
    if (activeTab === "records" && recordView !== "detail") next.set("record", recordView); else next.delete("record");
    if (activeTab !== "duty") next.delete("duty");
    if (next.toString() !== searchParams.toString()) setSearchParams(next, { replace: true });
  }, [activeTab, settingsView, recordView, searchParams, setSearchParams]);




  async function action(path: string, success: string, body?: any): Promise<boolean> {
    try {
      await api.post(path, body);
      toast.success(success);
      await load();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
      return false;
    }
  }

  async function confirmPendingAction(reason: string) {
    if (!pendingAction) return;
    setPendingActionSaving(true);
    try {
      const ok = await pendingAction.run(reason);
      if (ok) setPendingAction(null);
    } finally {
      setPendingActionSaving(false);
    }
  }

  function reject(item: AttendanceRequest) {
    setPendingAction({
      title: "驳回申请",
      description: <>{item.employeeName || "-"} · {requestTypeLabel(item.requestType)}</>,
      confirmLabel: "确认驳回",
      destructive: true,
      reasonRequired: true,
      reasonLabel: "驳回原因",
      reasonPlaceholder: "请填写驳回原因（将通知申请人）",
      run: (reason) => action(`/attendance/requests/${item.id}/reject`, "已驳回", { reason }),
    });
  }

  // 审批页值班津贴待终审：拉取待行政终审的月度批次；操作成功后刷新列表保持双入口同步
  const loadDutyPendingBatches = async () => {
    try {
      const data = await api.get("/attendance/duty/batches?status=pending_admin");
      setDutyPendingBatches((data?.items || []) as DutyPendingBatch[]);
    } catch { /* 值班未配置时静默 */ }
  };
  useEffect(() => {
    if (activeTab === "approve" && canDutyApprove) loadDutyPendingBatches();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, canDutyApprove]);

  async function dutyAction(month: string, name: "approve" | "reject", reason = ""): Promise<boolean> {
    setDutyBatchSaving(true);
    try {
      await api.post(`/attendance/duty/monthly/${month}/${name}`, reason ? { reason } : undefined);
      toast.success(name === "approve" ? `${month} 值班津贴已终审` : `${month} 已退回工程主管`);
      await loadDutyPendingBatches();
      return true;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "操作失败");
      return false;
    } finally {
      setDutyBatchSaving(false);
    }
  }

  // 行内一键操作（通过/终审）防重复点击：请求进行中禁用该行按钮并转圈
  const [rowActionId, setRowActionId] = useState("");
  async function approveRow(item: AttendanceRequest, path: string, success: string) {
    setRowActionId(String(item.id));
    try {
      await action(`/attendance/requests/${item.id}/${path}`, success);
    } finally {
      setRowActionId("");
    }
  }

  function rejectDutyBatch(month: string) {
    setPendingAction({
      title: "退回值班津贴批次",
      description: `${month} 批次将退回工程主管重新确认`,
      confirmLabel: "确认退回",
      destructive: true,
      reasonRequired: true,
      reasonLabel: "退回原因",
      reasonPlaceholder: "请填写退回原因",
      run: async (reason) => {
        const ok = await dutyAction(month, "reject", reason);
        if (ok) setDutyDetail(null);
        return ok;
      },
    });
  }

  function withdrawRequest(item: AttendanceRequest) {
    setPendingAction({
      title: "撤回申请",
      description: <>{requestTypeLabel(item.requestType)} · 撤回后回到草稿，可修改后重新提交；当前环节的代理人/审批人会收到撤回通知。</>,
      confirmLabel: "确认撤回",
      run: () => action(`/attendance/requests/${item.id}/withdraw`, "已撤回"),
    });
  }

  // 加班草稿一键重提（2026-11-12：加班撤回/驳回回草稿后不支持编辑，给直接重提入口）
  function resubmitDraft(item: AttendanceRequest) {
    setPendingAction({
      title: "重新提交",
      description: <>加班申请按原时段重新进入审批链。</>,
      confirmLabel: "重新提交",
      run: () => action(`/attendance/requests/${item.id}/submit`, "已重新提交"),
    });
  }

  // 草稿丢弃：draft 撤回为终态（不可再编辑），与审批中撤回（回草稿可重提）区分
  function discardDraft(item: AttendanceRequest) {
    setPendingAction({
      title: "丢弃草稿",
      description: <>{requestTypeLabel(item.requestType)} · 丢弃后不可再编辑提交；如需申请请重新新建。</>,
      confirmLabel: "确认丢弃",
      destructive: true,
      run: () => action(`/attendance/requests/${item.id}/withdraw`, "已丢弃"),
    });
  }

  // 代理人确认（2026-11-12 规范）：确认前明确提醒——确认后代理人在该时段将无法申请休假/调休
  function confirmDelegate(item: AttendanceRequest) {
    const range = `${String(item.startAt || "").replace("T", " ").slice(0, 16)} ~ ${String(item.endAt || "").replace("T", " ").slice(0, 16)}`;
    setPendingAction({
      title: "确认代理",
      description: (
        <>
          确认代理 {item.employeeName || "-"} 的{requestTypeLabel(item.requestType)}（{range}）。
          <br />
          确认后，您在该时段将无法申请休假/调休。
        </>
      ),
      confirmLabel: "确认代理",
      run: () => action(`/attendance/requests/${item.id}/approve-delegate`, "代理人已通过"),
    });
  }

  // 催一下（spec 007）：给当前环节审批人发提醒邮件，同一申请 24h 内只能催一次（后端同样节流）
  function remindRequest(item: AttendanceRequest) {
    setPendingAction({
      title: "催一下",
      description: <>{requestTypeLabel(item.requestType)} · 将给当前环节的审批人发送提醒邮件；同一申请 24 小时内只能催一次。</>,
      confirmLabel: "发送提醒",
      run: () => action(`/attendance/requests/${item.id}/remind`, "已提醒当前审批人"),
    });
  }

  // 24h 内催过则置灰
  function remindedRecently(item: AttendanceRequest) {
    if (!item.lastRemindedAt) return false;
    const time = new Date(String(item.lastRemindedAt).replace(" ", "T")).getTime();
    return Number.isFinite(time) && Date.now() - time < 24 * 3600000;
  }

  function voidRequest(item: AttendanceRequest) {
    setPendingAction({
      title: "作废申请",
      description: <>{item.employeeName || "-"} · {requestTypeLabel(item.requestType)}</>,
      warning: "作废将回滚该申请已结算的余额（特休/调休自动返还），操作不可撤销，原因将留档备查。",
      confirmLabel: "确认作废",
      destructive: true,
      reasonRequired: true,
      reasonLabel: "作废原因",
      reasonPlaceholder: "请填写作废原因（留档备查）",
      run: (reason) => action(`/attendance/requests/${item.id}/void`, "已作废", { reason }),
    });
  }

  async function loadDutyDetail(month: string) {
    setDutyDetailLoading(true);
    try {
      const data = await api.get(`/attendance/duty/monthly?month=${month}`);
      setDutyDetail({ month, records: (data?.records || []) as DutyDetailRecord[] });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "加载值班明细失败");
    } finally {
      setDutyDetailLoading(false);
    }
  }

  function closeProofPreview() {
    setProofImageSize(null);
    setProofPreview((current) => {
      if (current?.url) URL.revokeObjectURL(current.url);
      return null;
    });
  }

  async function previewProof(file: { id: number | string; originalName: string; mimeType?: string }) {
    try {
      const blob = await api.download(`/files/${file.id}`);
      const url = URL.createObjectURL(blob);
      const mimeType = blob.type || file.mimeType || "application/octet-stream";
      // PDF 改走 pdf.js canvas 预览（360 等浏览器会劫持 blob iframe 成下载），需要原始字节
      const pdfData = mimeType === "application/pdf" ? new Uint8Array(await blob.arrayBuffer()) : undefined;
      setProofImageSize(null);
      setProofPreview((current) => {
        if (current?.url) URL.revokeObjectURL(current.url);
        return {
          url,
          originalName: file.originalName || `proof-${file.id}`,
          mimeType,
          pdfData,
        };
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "证明预览失败");
    }
  }

  async function openOrderPreview(snapshot: ServiceOrderSummary) {
    const requestId = ++previewOrderRequestRef.current;
    setPreviewOrder(snapshot);
    setPreviewOrderLoading(true);
    setPreviewOrderError("");
    try {
      const data = await api.get(`/service-orders/${snapshot.id}`);
      if (previewOrderRequestRef.current !== requestId) return;
      const detail = (data?.item || data) as ServiceOrderDetailItem;
      setPreviewOrder(mergeServiceOrderApprovalDetail(snapshot, detail) as ServiceOrderSummary);
    } catch (e) {
      if (previewOrderRequestRef.current !== requestId) return;
      const status = (e as Error & { status?: number }).status;
      if (status !== 403) {
        setPreviewOrderError(`${e instanceof Error ? e.message : "完整工单详情加载失败"}；当前显示申请提交时的工单快照。`);
      }
    } finally {
      if (previewOrderRequestRef.current === requestId) setPreviewOrderLoading(false);
    }
  }

  function closeOrderPreview() {
    previewOrderRequestRef.current += 1;
    setPreviewOrder(null);
    setPreviewOrderLoading(false);
    setPreviewOrderError("");
    setPreviewOrderFileId(null);
  }

  async function downloadPreviewOrderFile(file: ServiceOrderDetailFile) {
    if (!file.id || previewOrderFileId) return;
    setPreviewOrderFileId(file.id);
    try {
      const blob = await api.download(`/files/${file.id}`);
      const { saveAs } = await import("file-saver");
      saveAs(blob, file.originalName || `attachment-${file.id}`);
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "附件下载失败");
    } finally {
      setPreviewOrderFileId(null);
    }
  }




  // 员工余额表多选处理器（点击切换 / Shift 连选 / 拖动框选）；按员工 id 操作，与可见列表（可过滤不参与考勤员工）解耦
  function setEmployeeSelected(id: number | string, mode: "add" | "remove") {
    const key = String(id);
    setSelectedEmployeeIds((current) => {
      const next = new Set(current);
      if (mode === "add") next.add(key); else next.delete(key);
      return next;
    });
  }

  function selectEmployeeRange(fromId: string, toId: string) {
    const ids = visibleEmployees.map((employee) => String(employee.id));
    const from = ids.indexOf(fromId);
    const to = ids.indexOf(toId);
    if (from === -1 || to === -1) return;
    const [start, end] = from <= to ? [from, to] : [to, from];
    setSelectedEmployeeIds((current) => {
      const next = new Set(current);
      for (let i = start; i <= end; i += 1) next.add(ids[i]);
      return next;
    });
  }

  function onEmployeeRowMouseDown(id: number | string, event: ReactMouseEvent<HTMLTableRowElement>) {
    if (event.button !== 0) return;
    if ((event.target as HTMLElement).closest("button, a, input, textarea")) return;
    const key = String(id);
    if (event.shiftKey && employeeAnchorRef.current !== null) {
      selectEmployeeRange(employeeAnchorRef.current, key);
      event.preventDefault();
      return;
    }
    const mode = selectedEmployeeIds.has(key) ? "remove" : "add";
    employeeDragRef.current = { active: true, mode };
    employeeAnchorRef.current = key;
    setEmployeeSelected(id, mode);
    event.preventDefault();
  }

  function onEmployeeRowMouseEnter(id: number | string) {
    if (!employeeDragRef.current.active) return;
    setEmployeeSelected(id, employeeDragRef.current.mode);
  }


  function setSupervisorRuleDraft(applicantRole: string, supervisorRole: string) {
    setSupervisorRuleDrafts((current) => ({ ...current, [applicantRole]: supervisorRole }));
  }

  async function saveSupervisorRoleRules() {
    setSupervisorRulesSaving(true);
    try {
      const items = supervisorRules.map((item) => ({
        applicantRole: item.applicantRole,
        supervisorRole: supervisorRuleDrafts[item.applicantRole] || item.supervisorRole,
      }));
      await api.put("/attendance/supervisor-role-rules", { items });
      toast.success("直属主管映射已保存，审批链按推导规则即时生效");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败");
    } finally {
      setSupervisorRulesSaving(false);
    }
  }

  async function saveLegalHoliday() {
    const date = holidayDraft.date;
    const name = holidayDraft.name.trim();
    if (!date || !name) {
      toast.error("请填写节假日日期和名称");
      return;
    }
    try {
      await api.put(`/attendance/legal-holidays/${encodeURIComponent(date)}`, { name, source: "manual", dayType: holidayDraft.dayType });
      toast.success("法定节假日已保存");
      setHolidayDraft({ date, name: "", dayType: "legal_holiday" });
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "保存失败");
    }
  }

  async function runSyncPreview() {
    if (!/^\d{4}$/.test(syncYear)) {
      toast.error("请输入四位年份");
      return;
    }
    setSyncLoading(true);
    setSyncPreview(null);
    try {
      const data = await api.post("/attendance/legal-holidays/sync-preview", { year: syncYear });
      setSyncPreview({
        items: (data?.items || []) as Array<{ date: string; name: string; dayType: string }>,
        warnings: (data?.warnings || []) as string[],
        sources: (data?.sources || []) as Array<{ label: string; count: number; error?: string | null }>,
      });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "同步预览失败");
    } finally {
      setSyncLoading(false);
    }
  }

  async function confirmSyncWrite() {
    if (!syncPreview?.items.length) return;
    setSyncSaving(true);
    try {
      const data = await api.post("/attendance/legal-holidays/sync-confirm", { year: syncYear });
      toast.success(`${data?.year || syncYear} 年节假日已同步（${data?.count ?? syncPreview.items.length} 天）`);
      setSyncPreview(null);
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "同步写入失败");
    } finally {
      setSyncSaving(false);
    }
  }

  function disableLegalHoliday(item: LegalHolidayItem) {
    setPendingAction({
      title: "停用法定节假日",
      description: `${item.date} ${item.name} 停用后将不再参与请假/加班类型核算。`,
      confirmLabel: "确认停用",
      destructive: true,
      run: async () => {
        try {
          await api.delete(`/attendance/legal-holidays/${encodeURIComponent(item.date)}`);
          toast.success("法定节假日已停用");
          await load();
          return true;
        } catch (e) {
          toast.error(e instanceof Error ? e.message : "停用失败");
          return false;
        }
      },
    });
  }

  async function enableLegalHoliday(item: LegalHolidayItem) {
    try {
      await api.put(`/attendance/legal-holidays/${encodeURIComponent(item.date)}`, { name: item.name, source: item.source || "manual" });
      toast.success("法定节假日已启用");
      await load();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "启用失败");
    }
  }

  const hasRecordFilter = recordStatus !== "all" || recordType !== "all" || recordKeyword.trim() !== "" || recordStartDate !== "" || recordEndDate !== "";
  const filteredAllRequests = useMemo(() => {
    const keyword = recordKeyword.trim().toLowerCase();
    return allRequests.filter((item) => {
      if (recordStatus === "pending") {
        if (!String(item.status || "").startsWith("pending_")) return false;
      } else if (recordStatus !== "all" && item.status !== recordStatus) return false;
      if (recordType !== "all" && item.requestType !== recordType) return false;
      if (keyword && !String(item.employeeName || "").toLowerCase().includes(keyword)) return false;
      return true;
    });
  }, [allRequests, recordStatus, recordType, recordKeyword]);
  const recordApprovedCount = filteredAllRequests.filter((item) => item.status === "approved").length;
  const activeEmployeeCount = employees.filter((item) => item.attendanceEnabled !== false).length;
  const totalCompBalanceHours = employees.reduce((sum, item) => sum + Number(item.compTimeBalanceHours || 0), 0);
  const approvalRuleMappedCount = supervisorRules.filter((rule) => {
    const supervisor = supervisorRuleDrafts[rule.applicantRole] ?? rule.supervisorRole;
    return supervisor && !["admin", "administrative_supervisor", "operations_director"].includes(supervisor);
  }).length;

  const applicationHolidayDates = useMemo(
    () => new Set(applicationHolidays.filter((item) => item.active !== false).map((item) => item.date)),
    [applicationHolidays],
  );

  // 审批页节假日展示：从 load 的全量数据按所选年份前端过滤
  const publicHolidays = useMemo(
    () => applicationHolidays.filter((item) => item.date.startsWith(publicHolidayYear)),
    [applicationHolidays, publicHolidayYear],
  );


  // 关键指标卡（2026-11-12 佬要求视觉加强）：大数字 + 图标色块，不足/待办用警示色
  const statTiles = [
    ...(canApply ? [
      { label: "可用特休", value: `${days(annualBalanceDays(myProfile))} 天`, warn: annualBalanceDays(myProfile) <= 1, icon: CalendarOff, iconBox: "bg-violet-100 text-violet-600", balanceType: "annual_leave" as const },
      ...(canCompTime ? [{ label: "可用调休", value: `${hours(myProfile?.compTimeBalanceHours)} 小时`, warn: false, icon: RotateCcw, iconBox: "bg-teal-100 text-teal-600", balanceType: "comp_time" as const }] : []),
      { label: "我的进行中", value: String(pendingMine), warn: false, icon: Hourglass, iconBox: "bg-amber-100 text-amber-600" },
    ] : []),
    ...(isApprover ? [{ label: "待我审批", value: String(approvalTodos.length), warn: approvalTodos.length > 0, icon: BellRing, iconBox: "bg-rose-100 text-rose-600" }] : []),
  ];
  // 报表假别列动态化（spec 004）：特休独立列，其余按假别表出列；后端老响应无 meta 时回退内置四假别
  const reportLeaveColumns: LeaveTypeItem[] = reportLeaveTypes.length
    ? reportLeaveTypes.filter((item) => item.enabled && item.code !== "annual")
    : (["sick", "personal", "marriage", "bereavement"] as const).map((code) => ({
        id: 0, code, label: LEAVE_TYPE_LABELS[code], enabled: true, sortOrder: 0,
        requiresProof: false, includeNonWorkingDays: false, countsBalance: false,
        referenceDays: "", policyNote: "", paidQuotaDays: null, exceedDeductionPercent: null, systemReserved: false,
      }));
  const reportLeaveHours = (item: MonthlyReportItem, code: string) => {
    if (item.leaveTypeHours) return Number(item.leaveTypeHours[code] || 0);
    if (code === "sick") return Number(item.sickLeaveHours || 0);
    if (code === "personal") return Number(item.personalLeaveHours || 0);
    if (code === "marriage") return Number(item.marriageLeaveHours || 0);
    if (code === "bereavement") return Number(item.bereavementLeaveHours || 0);
    return 0;
  };
  return (
    <PageContainer className="max-md:space-y-3.5 max-md:p-3.5">
      {/* 手机端紧凑单行头部：标题与操作同排，节省首屏高度；桌面端保留原 PageHeader */}
      <header className="flex items-center justify-between gap-3 md:hidden">
        <div className="min-w-0">
          <h1 className="truncate text-xl font-semibold tracking-tight">假勤管理</h1>
          <p className="mt-0.5 truncate text-xs text-muted-foreground">请假、加班、调休与月度汇总</p>
        </div>
        <div className="flex shrink-0 items-center gap-2">
          <Button variant="outline" size="icon" className="h-9 w-9" onClick={load} disabled={loading} aria-label="刷新假勤数据">
            <RefreshCw className={`h-4 w-4 ${loading ? "animate-spin" : ""}`} />
          </Button>
          {canApply ? (
            <Button size="sm" className="h-9 px-3.5" onClick={() => { setEditingRequest(null); setApplyOpen(true); }}>
              <Plus className="mr-1 h-4 w-4" />
              新建申请
            </Button>
          ) : null}
        </div>
      </header>
      <PageHeader
        className="hidden md:flex"
        title="假勤管理"
        subtitle="请假、加班、调休申请与月度汇总"
        actions={(
          <>
            <Button variant="outline" onClick={load} disabled={loading}>
              <RefreshCw className="mr-2 h-4 w-4" />
              刷新
            </Button>
            {canApply ? (
              <Button onClick={() => { setEditingRequest(null); setApplyOpen(true); }}>
                <Plus className="mr-2 h-4 w-4" />
                新建申请
              </Button>
            ) : null}
          </>
        )}
      />

      <ErrorToast message={error} />

      {tabs.length > 1 ? (
        <div className="-mx-3.5 flex items-end gap-1 overflow-x-auto border-b border-border px-3.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:mx-0 sm:px-1" role="tablist" aria-label="假勤视图">
          {tabs.map((tab) => {
            const active = tab.key === activeTab;
            return (
              <button
                key={tab.key}
                type="button"
                role="tab"
                aria-selected={active}
                className={`-mb-px flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 pb-2 pt-2 text-[13px] font-medium transition-colors sm:gap-2 sm:px-4 sm:pb-2.5 sm:pt-3 sm:text-sm ${
                  active
                    ? "border-primary text-primary"
                    : "border-transparent text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                }`}
                onClick={() => setActiveTab(tab.key)}
              >
                <span className="whitespace-nowrap">{tab.label}</span>
                {typeof tab.count === "number" && tab.count > 0 ? (
                  <span className={`rounded-full px-2 py-0.5 text-[11px] font-semibold tabular-nums ${
                    active ? "bg-primary-soft text-primary" : "bg-muted text-muted-foreground"
                  }`}>{tab.count}</span>
                ) : null}
              </button>
            );
          })}
        </div>
      ) : null}

      {activeTab === "approve" ? (
        <div className="space-y-3.5 md:space-y-6">
          {/* 手机端等宽分格指标卡（对齐不参差）；桌面端保持 2026-11-12 定稿横条 */}
          {statTiles.length > 0 ? (
            <div
              className={`grid overflow-hidden rounded-xl border bg-card shadow-xs md:hidden ${
                statTiles.length === 3
                  ? "grid-cols-3 divide-x"
                  : statTiles.length === 2
                    ? "grid-cols-2 divide-x"
                    : statTiles.length === 1
                      ? "grid-cols-1"
                      : "grid-cols-2 divide-x [&>*:nth-child(n+3)]:border-t"
              }`}
            >
              {statTiles.map((stat) => (
                <div key={stat.label} className="flex min-w-0 flex-col justify-between gap-1.5 px-3 py-2.5">
                  <div className="flex min-w-0 items-center gap-1.5 text-[11px] text-muted-foreground">
                    <span className={`flex h-5 w-5 shrink-0 items-center justify-center rounded ${stat.iconBox}`}>
                      <stat.icon className="h-3 w-3" />
                    </span>
                    <span className="truncate">{stat.label}</span>
                  </div>
                  <div className="flex items-baseline gap-1">
                    <b className={`text-base font-semibold tabular-nums leading-tight ${stat.warn ? "text-amber-600" : "text-foreground"}`}>
                      {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : stat.balanceType ? (
                        <BalanceLedgerTooltip balanceType={stat.balanceType}>
                          <span className="underline decoration-dotted underline-offset-4">{formatCount(stat.value)}</span>
                        </BalanceLedgerTooltip>
                      ) : formatCount(stat.value)}
                    </b>
                    {stat.warn && !loading ? <span className="text-[11px] font-medium text-amber-600">不足</span> : null}
                  </div>
                </div>
              ))}
            </div>
          ) : null}
          {/* 原始横条样式 + 每项左侧图标色块（2026-11-12 佬定稿） */}
          <div className="hidden flex-wrap items-center gap-x-8 gap-y-2 rounded-lg border bg-card px-5 py-3 text-sm md:flex">
            {statTiles.map((stat) => (
              <span key={stat.label} className="flex items-center gap-2 text-muted-foreground">
                <span className={`flex h-7 w-7 shrink-0 items-center justify-center rounded-md ${stat.iconBox}`}>
                  <stat.icon className="h-4 w-4" />
                </span>
                {stat.label}
                <b className={`text-base font-semibold ${stat.warn ? "text-amber-600" : "text-foreground"}`}>
                  {loading ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : stat.balanceType ? (
                    <BalanceLedgerTooltip balanceType={stat.balanceType}>
                      <span className="underline decoration-dotted underline-offset-4">{formatCount(stat.value)}</span>
                    </BalanceLedgerTooltip>
                  ) : formatCount(stat.value)}
                </b>
                {stat.warn && !loading ? <span className="text-xs font-medium text-amber-600">不足</span> : null}
              </span>
            ))}
          </div>

          {canDutyApprove ? (
            <Card className="gap-0 overflow-hidden">
              <CardHeader className="flex flex-row items-center justify-between border-b bg-muted/20 py-4 [.border-b]:pb-4">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="size-4 text-primary" />
                  <CardTitle className="text-base">值班津贴待终审</CardTitle>
                  <Badge variant="secondary">{dutyPendingBatches.length} 月</Badge>
                </div>
                <Button variant="ghost" size="sm" className="h-8 text-muted-foreground hover:text-foreground" onClick={loadDutyPendingBatches} disabled={dutyBatchSaving}>
                  <RefreshCw className="size-3.5" />刷新
                </Button>
              </CardHeader>
              <CardContent className="p-3 md:p-0 [&:last-child]:pb-3 md:[&:last-child]:pb-0">
                {dutyPendingBatches.length ? (
                  <ResponsiveList
                    items={dutyPendingBatches}
                    keyExtractor={(batch) => batch.month}
                    renderCard={(batch) => (
                      <ResponsiveCard
                        title={<span className="tabular-nums">{batch.month} 值班津贴</span>}
                        status={batch.autoSubmitted ? <Badge variant="outline">系统自动</Badge> : <Badge variant="secondary">工程主管</Badge>}
                        fields={[
                          { label: "规模", value: `${batch.recordCount} 条记录 · ${batch.unitsSum} 人次` },
                          { label: "提交", value: batch.submittedAt ? new Date(batch.submittedAt).toLocaleString("zh-CN", { hour12: false }) : "-" },
                        ]}
                        actions={(
                          <>
                            <Button size="sm" variant="ghost" className="h-8 px-2.5 text-muted-foreground hover:text-foreground" disabled={dutyBatchSaving} onClick={() => loadDutyDetail(batch.month)}>
                              <Eye className="size-3.5" />查看明细
                            </Button>
                            <Button size="sm" variant="ghost" className="h-8 px-2.5 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-700" disabled={dutyBatchSaving} onClick={() => dutyAction(batch.month, "approve")}>
                              <Check className="size-3.5" />终审通过
                            </Button>
                            <Button size="sm" variant="ghost" className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700" disabled={dutyBatchSaving} onClick={() => rejectDutyBatch(batch.month)}>
                              <X className="size-3.5" />退回
                            </Button>
                          </>
                        )}
                      />
                    )}
                  >
                    <Table>
                      <TableHeader className="text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                        <TableRow>
                          <TableHead className="pl-6">月份</TableHead>
                          <TableHead>记录</TableHead>
                          <TableHead>人次</TableHead>
                          <TableHead>提交时间</TableHead>
                          <TableHead>提交方式</TableHead>
                          <TableHead className="pr-6 text-right">操作</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {dutyPendingBatches.map((batch) => (
                          <TableRow key={batch.month}>
                            <TableCell className="pl-6 font-medium tabular-nums">{batch.month}</TableCell>
                            <TableCell className="tabular-nums">{batch.recordCount} 条</TableCell>
                            <TableCell className="tabular-nums">{batch.unitsSum} 人次</TableCell>
                            <TableCell className="text-muted-foreground tabular-nums">{batch.submittedAt ? new Date(batch.submittedAt).toLocaleString("zh-CN", { hour12: false }) : "-"}</TableCell>
                            <TableCell>{batch.autoSubmitted ? <Badge variant="outline">系统自动</Badge> : <Badge variant="secondary">工程主管</Badge>}</TableCell>
                            <TableCell className="pr-4 text-right">
                              <div className="flex flex-wrap justify-end gap-1">
                                <Button size="sm" variant="ghost" className="h-8 px-2.5 text-muted-foreground hover:text-foreground" disabled={dutyBatchSaving} onClick={() => loadDutyDetail(batch.month)}>
                                  <Eye className="size-3.5" />查看明细
                                </Button>
                                <Button size="sm" variant="ghost" className="h-8 px-2.5 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-700" disabled={dutyBatchSaving} onClick={() => dutyAction(batch.month, "approve")}>
                                  <Check className="size-3.5" />终审通过
                                </Button>
                                <Button size="sm" variant="ghost" className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700" disabled={dutyBatchSaving} onClick={() => rejectDutyBatch(batch.month)}>
                                  <X className="size-3.5" />退回
                                </Button>
                              </div>
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </ResponsiveList>
                ) : (
                  <div className="p-8 text-center text-sm text-muted-foreground">暂无待终审的值班津贴批次</div>
                )}
              </CardContent>
            </Card>
          ) : null}

          {isApprover ? (
            <RequestList
              title="待我审批"
              description="代理确认与当前角色审批待办集中在这里处理"
              items={approvalTodos}
              loading={loading}
              onDownloadProof={previewProof}
              onPreviewOrder={openOrderPreview}
              emptyText="暂无待审批的申请"
              actions={(item) => {
                const config: Record<string, { path: string; success: string }> = {
                  pending_delegate: { path: "approve-delegate", success: "代理人已通过" },
                  pending_approval: { path: "approve", success: "当前审批步骤已通过" },
                  pending_supervisor: { path: "approve-supervisor", success: "主管已通过" },
                  pending_hr: { path: "approve-hr", success: "人事已通过" },
                  pending_vp: { path: "approve-vp", success: "副总已通过" },
                };
                const current = config[item.status || ""];
                const busy = rowActionId === String(item.id);
                if (current) return (
                  <>
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-700" disabled={busy} onClick={() => item.status === "pending_delegate" ? confirmDelegate(item) : approveRow(item, current.path, current.success)}>
                      {busy ? <span className="btn-loader btn-loader-sm mr-1" aria-hidden="true" /> : <Check className="h-3.5 w-3.5" />} 通过
                    </Button>
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700" disabled={busy} onClick={() => reject(item)}>
                      <X className="h-3.5 w-3.5" /> 驳回
                    </Button>
                  </>
                );
                if (item.status === "pending_admin" && canAdminApprove) return (
                  <>
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-emerald-700 hover:bg-emerald-50 hover:text-emerald-700" disabled={busy} onClick={() => approveRow(item, "approve-admin", "行政终审已通过")}>
                      {busy ? <span className="btn-loader btn-loader-sm mr-1" aria-hidden="true" /> : <ShieldCheck className="h-3.5 w-3.5" />} 终审通过
                    </Button>
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700" disabled={busy} onClick={() => reject(item)}>
                      <X className="h-3.5 w-3.5" /> 驳回
                    </Button>
                  </>
                );
                return null;
              }}
            />
          ) : null}

          {canApply ? <RequestList
            title="我的申请"
            description="最终审批前可撤回"
            items={filteredMine}
            loading={loading}
            onDownloadProof={previewProof}
            onPreviewOrder={openOrderPreview}
            showEmployee={false}
            emptyText={mineStatus === "all" ? "暂无申请记录" : "没有该状态的申请"}
            toolbar={(
              <div className="-mx-3.5 flex w-[calc(100%+1.75rem)] items-center gap-1.5 overflow-x-auto px-3.5 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:mx-0 md:w-auto md:flex-wrap md:gap-2 md:overflow-visible md:px-0 md:pb-0">
                {[
                  { key: "all", label: "全部", count: mine.length },
                  { key: "draft", label: "待提交", count: mine.filter((item) => item.status === "draft").length },
                  { key: "pending", label: "审批中", count: mine.filter((item) => String(item.status || "").startsWith("pending_")).length },
                  { key: "approved", label: "已通过", count: mine.filter((item) => item.status === "approved").length },
                  { key: "rejected", label: "已驳回", count: mine.filter((item) => item.status === "rejected").length },
                  { key: "closed", label: "已撤回/作废", count: mine.filter((item) => ["withdrawn", "voided"].includes(item.status || "")).length },
                ].map((chip) => {
                  const active = mineStatus === chip.key;
                  return (
                    <button
                      key={chip.key}
                      type="button"
                      onClick={() => setMineStatus(chip.key)}
                      className={active
                        ? "flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-primary bg-primary/10 px-3 text-xs font-medium text-primary"
                        : "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium text-muted-foreground transition hover:bg-muted/50"}
                    >
                      {chip.label}
                      <span className={`tabular-nums ${active ? "font-semibold" : ""}`}>{chip.count}</span>
                    </button>
                  );
                })}
              </div>
            )}
            actions={(item) => {
              const status = item.status || "";
              const isPending = status.startsWith("pending_");
              // spec 020：撤回/驳回回草稿，草稿/已撤回/已驳回均可原条修改后重新提交（加班由工单带入不支持）
              const isDraft = status === "draft";
              const canEditResubmit = item.requestType !== "overtime" && ["draft", "withdrawn", "rejected"].includes(status);
              const canResubmitOvertime = item.requestType === "overtime" && isDraft;
              const canWithdraw = ["pending_delegate", "pending_approval", "pending_supervisor", "pending_hr", "pending_vp", "pending_admin"].includes(status);
              if (!isPending && !canWithdraw && !canEditResubmit && !canResubmitOvertime && !isDraft) return null;
              const reminded = remindedRecently(item);
              return (
                <>
                  {isPending ? (
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-amber-600 hover:bg-amber-50 hover:text-amber-700" disabled={reminded} title={reminded ? "24 小时内已催过，请稍后再试" : undefined} onClick={() => remindRequest(item)}>
                      <BellRing className="h-3.5 w-3.5" /> 催一下
                    </Button>
                  ) : null}
                  {canEditResubmit ? (
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-primary hover:bg-primary-soft hover:text-primary" onClick={() => { setEditingRequest(item); setApplyOpen(true); }}>
                      <Pencil className="h-3.5 w-3.5" /> {isDraft ? "编辑提交" : "修改重提"}
                    </Button>
                  ) : null}
                  {canResubmitOvertime ? (
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-primary hover:bg-primary-soft hover:text-primary" onClick={() => resubmitDraft(item)}>
                      <Send className="h-3.5 w-3.5" /> 重新提交
                    </Button>
                  ) : null}
                  {isDraft ? (
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => discardDraft(item)}>
                      <Trash2 className="h-3.5 w-3.5" /> 丢弃
                    </Button>
                  ) : null}
                  {canWithdraw ? (
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-muted-foreground hover:text-foreground" onClick={() => withdrawRequest(item)}>
                      <RotateCcw className="h-3.5 w-3.5" /> 撤回
                    </Button>
                  ) : null}
                </>
              );
            }}
          /> : null}

          <HolidayPanel publicHolidays={publicHolidays} publicHolidayYear={publicHolidayYear} setPublicHolidayYear={setPublicHolidayYear} />
        </div>
      ) : null}

      {activeTab === "calendar" ? <TeamCalendar /> : null}

      {activeTab === "records" && canViewRecords ? (
        <div className="space-y-3.5 md:space-y-5">
          {canViewAll ? (
          <div className="flex w-full gap-1 rounded-lg border bg-muted/40 p-1 text-sm md:w-fit">
            <button
              type="button"
              onClick={() => setRecordView("detail")}
              className={`h-8 flex-1 rounded-md px-4 font-medium transition md:flex-none ${recordView === "detail" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >申请明细</button>
            <button
              type="button"
              onClick={() => setRecordView("summary")}
              className={`h-8 flex-1 rounded-md px-4 font-medium transition md:flex-none ${recordView === "summary" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
            >月度汇总</button>
          </div>
          ) : null}
          {recordView === "detail" || !canViewAll ? (<>
            {allRequests.length >= RECORDS_LIMIT ? (
              <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-800">
                已到达单次 {RECORDS_LIMIT} 条上限，仅显示最近记录；查更早记录请用下方起止日期缩小范围。
              </div>
            ) : null}
            <RequestList
              title="申请明细"
              description={canViewAll ? "全员全部类型申请记录，审批通过后可作废" : "审批链与您相关的申请记录"}
              items={filteredAllRequests}
              loading={loading}
              onDownloadProof={previewProof}
              onPreviewOrder={openOrderPreview}
              emptyText={hasRecordFilter ? "没有符合筛选条件的记录" : "暂无记录"}
              toolbar={(
                <div className="flex w-full flex-col gap-2.5 md:flex-row md:flex-wrap md:items-center md:gap-2">
                  <div className="-mx-3.5 flex items-center gap-1.5 overflow-x-auto px-3.5 pb-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden md:contents">
                    {[
                      { key: "all", label: "全部", count: allRequests.length },
                      { key: "pending", label: "审批中", count: allRequests.filter((item) => String(item.status || "").startsWith("pending_")).length },
                      { key: "approved", label: "已通过", count: allRequests.filter((item) => item.status === "approved").length },
                      { key: "rejected", label: "已驳回", count: allRequests.filter((item) => item.status === "rejected").length },
                      { key: "voided", label: "已作废", count: allRequests.filter((item) => item.status === "voided").length },
                    ].map((chip) => {
                      const active = recordStatus === chip.key;
                      return (
                        <button
                          key={chip.key}
                          type="button"
                          onClick={() => setRecordStatus(chip.key)}
                          className={active
                            ? "flex h-8 shrink-0 items-center gap-1.5 rounded-full border border-primary bg-primary/10 px-3 text-xs font-medium text-primary"
                            : "flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium text-muted-foreground transition hover:bg-muted/50"}
                        >
                          {chip.label}
                          <span className={`tabular-nums ${active ? "font-semibold" : ""}`}>{chip.count}</span>
                        </button>
                      );
                    })}
                  </div>
                  <div className="grid grid-cols-[112px_minmax(0,1fr)] gap-2 md:contents">
                    <Select value={recordType} onValueChange={setRecordType}>
                      <SelectTrigger className="w-full shrink-0 md:w-28"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="all">全部类型</SelectItem>
                        {Object.entries(REQUEST_TYPE_LABELS).map(([value, label]) => <SelectItem key={value} value={value}>{label}</SelectItem>)}
                      </SelectContent>
                    </Select>
                    <div className="relative min-w-0 md:w-44">
                      <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
                      <Input className="w-full pl-9" placeholder="搜索员工姓名" value={recordKeyword} onChange={(event) => setRecordKeyword(event.target.value)} />
                    </div>
                  </div>
                  <div className="flex items-center gap-2 md:contents">
                    <div className="min-w-0 flex-1 md:w-[220px] md:flex-none">
                      <DateRangePicker
                        start={recordStartDate}
                        end={recordEndDate}
                        onChange={(s2, e2) => { setRecordStartDate(s2); setRecordEndDate(e2); }}
                        placeholder="开始日期 ~ 结束日期"
                        ariaLabel="假勤记录日期范围"
                      />
                    </div>
                    {hasRecordFilter ? <Button variant="ghost" size="sm" className="shrink-0" onClick={() => { setRecordStatus("all"); setRecordType("all"); setRecordKeyword(""); setRecordStartDate(""); setRecordEndDate(""); }}>重置</Button> : null}
                  </div>
                </div>
              )}
              actions={canAdminApprove ? (item) => item.status === "approved" ? (
                <Button size="sm" variant="ghost" className="h-8 px-2.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700" onClick={() => voidRequest(item)}><X className="h-3.5 w-3.5" /> 作废</Button>
              ) : null : undefined}
            />
          </>) : (
        <Card className="gap-0 overflow-hidden">
          <CardHeader className="border-b bg-muted/20 max-md:px-4 max-md:py-3.5 [.border-b]:max-md:pb-3.5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <CardTitle className="text-base md:text-lg">月度汇总</CardTitle>
                <CardDescription className="text-xs md:text-sm">横向比较员工各类假勤与当前余额，加班费折算等财务明细请用导出</CardDescription>
              </div>
              <div className="flex w-full items-center gap-2 sm:w-auto">
                <Input type="month" className="min-w-0 flex-1 sm:w-40 sm:flex-none" value={reportMonth} onChange={(event) => setReportMonth(event.target.value)} />
                {canExportReport ? (
                  <Button size="sm" className="h-9 shrink-0 md:h-10 md:px-4" onClick={() => setReportExportOpen(true)}>
                    <Download className="mr-1.5 h-4 w-4 md:mr-2" />
                    导出报表
                  </Button>
                ) : null}
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-3.5 md:p-0 [&:last-child]:pb-3.5 md:[&:last-child]:pb-0">
            {/* 手机端月度汇总卡片：仅展示有变动的假勤项与当前余额，免去 11 列横滑 */}
            <div className="space-y-2.5 md:hidden">
              {reportItems.length ? reportItems.map((item) => {
                const annualUsed = annualUsageDays(item);
                const toComp = Number(item.overtimeToCompHours || 0);
                const toPay = Number(item.overtimeToPayHours || 0);
                const compUsed = Number(item.compTimeUsedHours || 0);
                const activeStats: Array<{ label: string; value: string; sub?: string; warn?: boolean }> = [];
                if (annualUsed > 0) activeStats.push({ label: "特休", value: `${days(annualUsed)} 天` });
                for (const col of reportLeaveColumns) {
                  const val = reportLeaveHours(item, col.code);
                  const sickQuota = col.code === "sick" ? item.sickLeaveYtd : null;
                  if (val > 0 || (sickQuota && sickQuota.usedDays > 0)) {
                    activeStats.push({
                      label: col.label,
                      value: `${hours(val)} 小时`,
                      sub: sickQuota ? `额度 ${sickQuota.usedDays}/${sickQuota.quotaDays} 天${sickQuota.exceedDays > 0 ? ` · 超 ${sickQuota.exceedDays} 天` : ""}` : undefined,
                      warn: Boolean(sickQuota && sickQuota.exceedDays > 0),
                    });
                  }
                }
                if (toComp > 0) activeStats.push({ label: "加班·转调休", value: `${hours(toComp)} 小时` });
                if (toPay > 0) activeStats.push({ label: "加班·付费", value: `${hours(toPay)} 小时` });
                if (compUsed > 0) activeStats.push({ label: "调休使用", value: `${hours(compUsed)} 小时` });
                return (
                  <div key={item.employeeId} className="rounded-xl border border-border/80 bg-muted/10 p-3.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="truncate text-sm font-semibold text-foreground">{item.employeeName || "-"}</span>
                      <div className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
                        <span className="rounded-md bg-violet-50 px-2 py-0.5 font-medium text-violet-700 ring-1 ring-inset ring-violet-200/80">
                          特休余 {days(annualBalanceDays(item))}天
                        </span>
                        <span className="rounded-md bg-teal-50 px-2 py-0.5 font-medium text-teal-700 ring-1 ring-inset ring-teal-200/80">
                          调休余 {hours(item.compTimeBalanceHours)}h
                        </span>
                      </div>
                    </div>
                    {activeStats.length ? (
                      <div className="mt-2.5 grid grid-cols-2 gap-1.5">
                        {activeStats.map((stat) => (
                          <div key={stat.label} className="rounded-lg bg-background px-2.5 py-1.5 text-xs ring-1 ring-inset ring-border/60">
                            <div className="flex items-center justify-between gap-1">
                              <span className="text-muted-foreground">{stat.label}</span>
                              <span className="font-semibold tabular-nums text-foreground">{stat.value}</span>
                            </div>
                            {stat.sub ? (
                              <div className={`mt-0.5 text-[11px] tabular-nums ${stat.warn ? "text-amber-600" : "text-muted-foreground"}`}>{stat.sub}</div>
                            ) : null}
                          </div>
                        ))}
                      </div>
                    ) : (
                      <div className="mt-2 text-xs text-muted-foreground">本月无请假、加班或调休记录</div>
                    )}
                  </div>
                );
              }) : (
                <div className="py-8 text-center text-sm text-muted-foreground">暂无数据</div>
              )}
            </div>
            <div className="hidden overflow-x-auto rounded-md border md:block">
              <Table className="min-w-[880px]">
                <TableHeader>
                  <TableRow>
                    <TableHead>员工</TableHead>
                    <TableHead><span className="inline-flex items-center gap-1">特休 <HelpTooltip label={ANNUAL_LEAVE_HELP} /></span></TableHead>
                    {reportLeaveColumns.map((column) => (
                      <TableHead key={column.code}>
                        {column.code === "sick" ? (
                          <span className="inline-flex items-center gap-1">{column.label} <HelpTooltip label={`年度带薪额度 ${column.paidQuotaDays ?? 3} 天，超出部分按政策扣 ${column.exceedDeductionPercent ?? 30}% 计；格子下方小字为当年累计额度使用情况`} /></span>
                        ) : column.label}
                      </TableHead>
                    ))}
                    <TableHead>加班·转调休</TableHead>
                    <TableHead><span className="inline-flex items-center gap-1">加班·付费 <HelpTooltip label="按加班审批结果记录的付费时长；付费加班按日类型标记倍率角标（工作日 1.5 倍、周末 2 倍、法定节假日 3 倍），具体加班费由行政线下核计。" /></span></TableHead>
                    <TableHead>调休使用</TableHead>
                    <TableHead><span className="inline-flex items-center gap-1">特休余额 <HelpTooltip label={ANNUAL_LEAVE_HELP} /></span></TableHead>
                    <TableHead>调休余额</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {reportItems.map((item) => (
                    <TableRow key={item.employeeId}>
                      <TableCell className="font-medium">{item.employeeName}</TableCell>
                      <TableCell>{days(annualUsageDays(item))} 天</TableCell>
                      {reportLeaveColumns.map((column) => (
                        <TableCell key={column.code}>
                          {hours(reportLeaveHours(item, column.code))}
                          {column.code === "sick" && item.sickLeaveYtd ? (
                            <div className={`text-[11px] ${item.sickLeaveYtd.exceedDays > 0 ? "text-amber-600" : "text-muted-foreground"}`}>
                              额度 {item.sickLeaveYtd.usedDays}/{item.sickLeaveYtd.quotaDays} 天{item.sickLeaveYtd.exceedDays > 0 ? ` · 超额 ${item.sickLeaveYtd.exceedDays} 天` : ""}
                            </div>
                          ) : null}
                        </TableCell>
                      ))}
                      <TableCell>{hours(item.overtimeToCompHours)}</TableCell>
                      <TableCell>{hours(item.overtimeToPayHours)}</TableCell>
                      <TableCell>{hours(item.compTimeUsedHours)}</TableCell>
                      <TableCell>{days(annualBalanceDays(item))} 天</TableCell>
                      <TableCell>{hours(item.compTimeBalanceHours)}</TableCell>
                    </TableRow>
                  ))}
                  {reportItems.length === 0 ? (
                    <TableRow><TableCell colSpan={10} className="py-8 text-center text-muted-foreground">暂无数据</TableCell></TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
          </CardContent>
        </Card>
          )}
        </div>
      ) : null}

      {activeTab === "employees" && canManage ? (
        <div className="space-y-4 md:space-y-6">
        <div ref={employeeCardRef}>
        <Card className="gap-0 overflow-hidden">
          <CardHeader className="border-b bg-muted/20 max-md:px-4 max-md:py-3.5 [.border-b]:max-md:pb-3.5">
            <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
              <div>
                <CardTitle className="text-base md:text-lg">余额控制台</CardTitle>
                <CardDescription className="text-xs md:text-sm">集中查看员工档案状态、特休余额与调休余额</CardDescription>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="secondary">假勤员工 {activeEmployeeCount} 人</Badge>
                <Badge variant="secondary">调休余额池 {hours(totalCompBalanceHours)} 小时</Badge>
                <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                  <Switch
                    id="show-disabled-employees"
                    checked={showDisabledEmployees}
                    onCheckedChange={setShowDisabledEmployees}
                    aria-label="显示不参与考勤"
                  />
                  <Label htmlFor="show-disabled-employees" className="cursor-pointer text-xs font-normal">显示不参与考勤</Label>
                </span>
              </div>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {selectedEmployeeIds.size ? (
              <div className="flex flex-wrap items-center gap-2 border-b bg-primary/5 px-3.5 py-2.5 md:gap-3 md:px-5 md:py-3">
                <Badge>已选 {selectedEmployeeIds.size} 人</Badge>
                <span className="hidden text-xs text-muted-foreground lg:inline">点击行切换 · Shift 连选 · 按住拖动框选</span>
                <div className="ml-auto flex flex-wrap gap-2">
                  <Button size="sm" onClick={() => setBatchBalanceOpen(true)}>
                    <Wallet className="mr-1 h-4 w-4" /> 批量初始化余额
                  </Button>
                  <Button size="sm" variant="ghost" onClick={() => setSelectedEmployeeIds(new Set())}>清除选择</Button>
                </div>
              </div>
            ) : null}
            <ResponsiveList
              items={visibleEmployees}
              keyExtractor={(employee) => employee.id}
              breakpoint="lg"
              renderCard={(employee) => (
                <ResponsiveCard
                  title={(
                    <span className="flex min-w-0 items-center gap-2">
                      <Checkbox
                        aria-label={`选择 ${employee.employeeName || employee.username || employee.id}`}
                        checked={selectedEmployeeIds.has(String(employee.id))}
                        onCheckedChange={(checked) => setEmployeeSelected(employee.id, checked ? "add" : "remove")}
                      />
                      <span title={employee.employeeName || "-"} className="truncate">{employee.employeeName || "-"}</span>
                      <span className="shrink-0 text-xs font-normal text-muted-foreground">{roleLabel(employee.role)}</span>
                      {employee.attendanceEnabled === false ? <Badge variant="outline">不参与假勤</Badge> : null}
                      {employee.attendanceEnabled !== false && employee.annualLeaveEntitled === false ? (
                        <Badge variant="outline" title={employee.annualLeaveEntitledNote || undefined}>无特休权益</Badge>
                      ) : null}
                      {employee.attendanceEnabled !== false && employee.annualLeaveEntitled !== false && employee.annualLeaveCarryoverMode === "zero" ? (
                        <Badge variant="warning" title={employee.annualLeaveCarryoverNote || undefined}>年末清零</Badge>
                      ) : null}
                    </span>
                  )}
                  subtitle={employee.username || "-"}
                  fields={[
                    { label: "级别 / 入职", value: `${ANNUAL_LEAVE_SCHEME_LABELS[employee.annualLeaveScheme || ""] || "陆籍"} · ${formatDate(employee.hireDate)}` },
                    { label: "当前档位", value: employee.annualLeaveTierYears === null || employee.annualLeaveTierYears === undefined
                      ? "-"
                      : `满 ${employee.annualLeaveTierYears} 年档 · ${employee.annualLeaveSuggestedDays ?? "-"} 天/年` },
                    // 关键数字不截断（jian 验收反馈）：特休余额与年末结转均允许换行显示全
                    { label: "特休余额", value: `${days(annualBalanceDays(employee))} 天`, wrap: true },
                    { label: "调休余额", value: ["engineer", "driver"].includes(employee.role || "") ? `${hours(employee.compTimeBalanceHours)} 小时` : "-", wrap: true },
                    ...(["engineer", "driver"].includes(employee.role || "") && employee.compTimeExpiryPreview && employee.compTimeExpiryPreview.remainingHours > 0
                      ? [{ label: "次季到期", value: `${hours(employee.compTimeExpiryPreview.remainingHours)} 小时 · ${employee.compTimeExpiryPreview.expiresAt.slice(5)} 清零`, wrap: true }]
                      : []),
                    { label: "年末结转", value: <EmployeeCarryoverDetail employee={employee} />, span: 2 as const, wrap: true },
                    ...(employee.annualLeaveNextYearUpgrade
                      ? [{ label: "次年跨档", value: <EmployeeNextYearUpgradeLine employee={employee} />, span: 2 as const, wrap: true }]
                      : []),
                    { label: "次年总计", value: <EmployeeNextYearTotalLine employee={employee} />, span: 2 as const, wrap: true },
                    { label: "最近特休变动", value: <EmployeeRecentAnnualLeaveLogs employee={employee} />, span: 2 as const, wrap: true },
                  ]}
                  actions={(
                    <Button size="sm" variant="ghost" className="h-8 px-2.5 text-muted-foreground hover:text-foreground" onClick={() => setManageEmployee(employee)}>
                      <Settings2 className="h-3.5 w-3.5" /> 管理
                    </Button>
                  )}
                />
              )}
            >
            <div className="overflow-x-auto">
              <Table className="min-w-[820px]">
                <TableHeader className="bg-muted/20 text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                  <TableRow>
                    <TableHead className="w-10 pl-4">
                      <Checkbox
                        aria-label="全选"
                        checked={visibleEmployees.length > 0 && visibleEmployees.every((employee) => selectedEmployeeIds.has(String(employee.id)))}
                        onCheckedChange={(checked) => setSelectedEmployeeIds(checked ? new Set(visibleEmployees.map((employee) => String(employee.id))) : new Set())}
                      />
                    </TableHead>
                    <TableHead>员工</TableHead>
                    <TableHead>级别 / 入职</TableHead>
                    <TableHead><span className="inline-flex items-center gap-1">特休余额 <HelpTooltip label={ANNUAL_LEAVE_HELP} /></span></TableHead>
                    <TableHead>调休余额</TableHead>
                    <TableHead className="pr-4 text-right">操作</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {visibleEmployees.map((employee) => {
                    const isExpanded = expandedEmployeeId === String(employee.id);
                    return (
                    <Fragment key={employee.id}>
                    <TableRow
                      className={`cursor-pointer select-none ${selectedEmployeeIds.has(String(employee.id)) ? "bg-primary/10 hover:bg-primary/10" : ""} ${employee.attendanceEnabled === false ? "opacity-60" : ""}`}
                      onMouseDown={(event) => onEmployeeRowMouseDown(employee.id, event)}
                      onMouseEnter={() => onEmployeeRowMouseEnter(employee.id)}
                    >
                      <TableCell className="pl-4" onClick={(event) => event.stopPropagation()}>
                        <Checkbox
                          aria-label={`选择 ${employee.employeeName || employee.username || employee.id}`}
                          checked={selectedEmployeeIds.has(String(employee.id))}
                          onCheckedChange={(checked) => setEmployeeSelected(employee.id, checked ? "add" : "remove")}
                        />
                      </TableCell>
                      <TableCell>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-medium">{employee.employeeName || "-"}</span>
                          <span className="text-xs text-muted-foreground">{roleLabel(employee.role)}</span>
                          {employee.attendanceEnabled === false ? <Badge variant="outline">不参与假勤</Badge> : null}
                          {employee.attendanceEnabled !== false && employee.annualLeaveEntitled === false ? (
                            <Badge variant="outline" title={employee.annualLeaveEntitledNote || (employee.annualLeaveEntitledEffectiveDate ? `自 ${employee.annualLeaveEntitledEffectiveDate} 起生效` : undefined)}>
                              无特休权益{employee.annualLeaveEntitledEffectiveDate ? `（${employee.annualLeaveEntitledEffectiveDate}起）` : ""}
                            </Badge>
                          ) : null}
                          {employee.attendanceEnabled !== false && employee.annualLeaveEntitled !== false && employee.annualLeaveCarryoverMode === "zero" ? (
                            <Badge variant="warning" title={employee.annualLeaveCarryoverNote || (employee.annualLeaveCarryoverEffectiveDate ? `自 ${employee.annualLeaveCarryoverEffectiveDate} 起生效` : undefined)}>
                              年末清零{employee.annualLeaveCarryoverEffectiveDate ? `（${employee.annualLeaveCarryoverEffectiveDate}起）` : ""}
                            </Badge>
                          ) : null}
                        </div>
                        <div className="text-xs text-muted-foreground">{employee.username || "-"}</div>
                      </TableCell>
                      <TableCell>
                        <div>{ANNUAL_LEAVE_SCHEME_LABELS[employee.annualLeaveScheme || ""] || "陆籍"}</div>
                        <div className="text-xs tabular-nums text-muted-foreground">{formatDate(employee.hireDate)} 入职</div>
                      </TableCell>
                      <TableCell className="tabular-nums">
                        <span className="text-base font-semibold">{days(annualBalanceDays(employee))}</span><span className="ml-1 text-xs text-muted-foreground">天</span>
                        {employee.annualLeaveTierYears === null || employee.annualLeaveTierYears === undefined ? null : (
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            满 {employee.annualLeaveTierYears} 年档 · {employee.annualLeaveSuggestedDays ?? "-"} 天/年
                          </div>
                        )}
                        {formatCarryoverSummary(employee.annualLeaveCarryoverPreview) ? (
                          <div className="mt-0.5 text-xs text-muted-foreground">
                            {formatCarryoverSummary(employee.annualLeaveCarryoverPreview)}
                          </div>
                        ) : null}
                      </TableCell>
                      <TableCell className="tabular-nums">
                        {["engineer", "driver"].includes(employee.role || "") ? (
                          <>
                            <span className="text-base font-semibold">{hours(employee.compTimeBalanceHours)}</span><span className="ml-1 text-xs text-muted-foreground">小时</span>
                            {employee.compTimeExpiryPreview && employee.compTimeExpiryPreview.remainingHours > 0 ? (
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                {hours(employee.compTimeExpiryPreview.remainingHours)} 小时 · {employee.compTimeExpiryPreview.expiresAt.slice(5)} 清零
                              </div>
                            ) : null}
                          </>
                        ) : (
                          <span className="text-muted-foreground">-</span>
                        )}
                      </TableCell>
                      <TableCell className="pr-4 text-right">
                        <div className="flex flex-wrap justify-end gap-1">
                          <Button
                            size="sm"
                            variant="ghost"
                            className="h-8 px-2.5 text-muted-foreground hover:text-foreground"
                            aria-expanded={isExpanded}
                            onClick={() => setExpandedEmployeeId(isExpanded ? null : String(employee.id))}
                          >
                            {isExpanded ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />} 详情
                          </Button>
                          <Button size="sm" variant="ghost" className="h-8 px-2.5 text-muted-foreground hover:text-foreground" onClick={() => setManageEmployee(employee)}>
                            <Settings2 className="h-3.5 w-3.5" /> 管理
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                    {isExpanded ? (
                      <TableRow className="bg-muted/10 hover:bg-muted/10">
                        <TableCell colSpan={6} className="px-5 py-4">
                          <div className="grid gap-4 md:grid-cols-3">
                            <div className="space-y-1.5 text-sm">
                              <div className="text-xs font-medium text-muted-foreground">基本信息</div>
                              <div>{employee.employeeName || "-"} · {roleLabel(employee.role)}</div>
                              <div className="text-xs tabular-nums text-muted-foreground">
                                {ANNUAL_LEAVE_SCHEME_LABELS[employee.annualLeaveScheme || ""] || "陆籍"} · {formatDate(employee.hireDate)} 入职
                                {employee.annualLeaveTierYears === null || employee.annualLeaveTierYears === undefined
                                  ? ""
                                  : ` · 满 ${employee.annualLeaveTierYears} 年档 · ${employee.annualLeaveSuggestedDays ?? "-"} 天/年`}
                              </div>
                            </div>
                            <div className="space-y-1.5 text-sm">
                              <div className="text-xs font-medium text-muted-foreground">年末结转 / 次年</div>
                              <EmployeeCarryoverDetail employee={employee} />
                              <EmployeeNextYearUpgradeLine employee={employee} />
                              <EmployeeNextYearTotalLine employee={employee} />
                            </div>
                            <div className="space-y-1.5 text-sm">
                              <div className="text-xs font-medium text-muted-foreground">最近特休变动（5 笔）</div>
                              <EmployeeRecentAnnualLeaveLogs employee={employee} />
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    ) : null}
                    </Fragment>
                    );
                  })}
                  {visibleEmployees.length === 0 ? (
                    <TableRow>
                      <TableCell colSpan={6} className="py-8 text-center text-muted-foreground">
                        {loading ? "正在加载…" : employees.length > 0 ? "当前仅存在不参与考勤的员工，打开右上角「显示不参与考勤」查看" : "暂无员工档案"}
                      </TableCell>
                    </TableRow>
                  ) : null}
                </TableBody>
              </Table>
            </div>
            </ResponsiveList>
            {visibleEmployees.length === 0 ? (
              <div className="p-6 text-center text-sm text-muted-foreground lg:hidden">
                {loading ? "正在加载…" : employees.length > 0 ? "当前仅存在不参与考勤的员工，打开顶部「显示不参与考勤」查看" : "暂无员工档案"}
              </div>
            ) : null}
          </CardContent>
        </Card>
        </div>
        <AnnualLeaveSettlementCard refreshKey={settlementRefreshKey} />
        </div>
      ) : null}

      {activeTab === "settings" && canManage ? (
        <div className="space-y-4 md:space-y-6">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold md:text-xl">假勤设置</h2>
              <p className="mt-0.5 text-xs text-muted-foreground md:mt-1 md:text-sm">按影响范围管理审批流程与工作日历</p>
            </div>
            <Badge variant="outline" className="shrink-0"><Settings2 className="mr-1 h-3.5 w-3.5" />配置总览</Badge>
          </div>
          <div className="grid grid-cols-3 gap-2 md:gap-3">
            <AttendanceMetric label="审批流程" value="自动推导" note={`直属主管映射 ${approvalRuleMappedCount} 条生效中`} icon={<ShieldCheck className="h-3.5 w-3.5 md:h-4 md:w-4" />} />
            <AttendanceMetric label="启用节日" value={`${legalHolidays.filter((item) => item.active !== false).length} 个`} note={`${holidayYear} 年工作日历`} icon={<CalendarDays className="h-3.5 w-3.5 md:h-4 md:w-4" />} />
            <AttendanceMetric label="余额换算" value="8 小时" note="标准工作日换算基准" icon={<Wallet className="h-3.5 w-3.5 md:h-4 md:w-4" />} />
          </div>
          {canManage ? (
            <div className="flex w-full gap-1 rounded-lg border bg-muted/40 p-1 text-sm md:w-fit">
              <button
                type="button"
                onClick={() => setSettingsView("rules")}
                className={`h-8 flex-1 rounded-md px-2 font-medium transition md:flex-none md:px-4 ${settingsView === "rules" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
              >审批流程</button>
              <button
                type="button"
                onClick={() => setSettingsView("leaveTypes")}
                className={`h-8 flex-1 rounded-md px-2 font-medium transition md:flex-none md:px-4 ${settingsView === "leaveTypes" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
              >假别管理</button>
              <button
                type="button"
                onClick={() => setSettingsView("holidays")}
                className={`h-8 flex-1 rounded-md px-2 font-medium transition md:flex-none md:px-4 ${settingsView === "holidays" ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground"}`}
              >工作日历</button>
            </div>
          ) : null}
          {canManage && settingsView === "rules" ? (
            <Card>
              <CardHeader>
                <div className="flex flex-col gap-2 md:flex-row md:items-center md:justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-1.5">审批流程（自动推导） <HelpTooltip label={APPROVAL_RULE_HELP} /></CardTitle>
                    <CardDescription>审批链按固定模型自动推导，只需维护下方直属主管映射；请假满 3 天时运营负责人自动追加为终审</CardDescription>
                  </div>
                  <Button size="sm" onClick={saveSupervisorRoleRules} disabled={supervisorRulesSaving}>
                    {supervisorRulesSaving ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Save className="mr-1 h-4 w-4" />} 保存映射
                  </Button>
                </div>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="rounded-lg border bg-muted/20 p-4 text-xs leading-6 text-muted-foreground">
                  <div className="mb-2 text-sm font-medium text-foreground">推导规则</div>
                  <ul className="space-y-1">
                    <li>· 普通员工（工程师 / 销售 / 助理 / 采购等）：直属主管 → 行政主管</li>
                    <li>· 工程主管 / 销售主管：行政主管 → 运营负责人</li>
                    <li>· 行政主管本人：运营负责人</li>
                    <li>· 请假满 3 天：末尾自动追加运营负责人终审</li>
                    <li>· 直属主管映射为「行政主管」时等同无直属主管步骤（自动去重）</li>
                  </ul>
                </div>
                {supervisorRules.filter((rule) => !["admin", "operations_director"].includes(rule.applicantRole)).map((rule) => {
                  const supervisorRole = supervisorRuleDrafts[rule.applicantRole] ?? rule.supervisorRole;
                  const { chain, longLeaveEscalation } = deriveApprovalChainPreview(rule.applicantRole, supervisorRole);
                  return (
                    <div key={rule.applicantRole} className="flex flex-col gap-3 rounded-lg border p-4 lg:flex-row lg:items-center">
                      <Badge variant="secondary" className="w-fit shrink-0">{rule.applicantRoleLabel || roleLabel(rule.applicantRole)}</Badge>
                      <Select value={supervisorRole} onValueChange={(value) => setSupervisorRuleDraft(rule.applicantRole, value)}>
                        <SelectTrigger className="w-full lg:w-48"><SelectValue /></SelectTrigger>
                        <SelectContent>
                          {roleOptions.map((item) => (
                            <SelectItem key={item.role} value={item.role} disabled={item.role === rule.applicantRole}>
                              {item.label || roleLabel(item.role)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                        <span className="font-medium text-foreground">审批链：</span>
                        {chain.map((role, index) => (
                          <span key={role} className="inline-flex items-center gap-1.5">
                            {index > 0 ? <span className="text-muted-foreground/50">→</span> : null}
                            <span className="rounded-full bg-muted px-2 py-0.5">{roleLabel(role)}</span>
                          </span>
                        ))}
                        {longLeaveEscalation ? <span className="text-muted-foreground/70">（请假 ≥3 天追加 运营负责人）</span> : null}
                      </div>
                    </div>
                  );
                })}
                {supervisorRules.length === 0 ? (
                  <div className="py-8 text-center text-sm text-muted-foreground">暂无角色映射</div>
                ) : null}
              </CardContent>
            </Card>
          ) : null}

          {settingsView === "leaveTypes" ? (
            <SettingsLeaveTypes canManage={canManage} onChanged={() => load()} />
          ) : null}

          {settingsView === "holidays" ? (
            <SettingsHolidays
              canManage={canManage}
              holidayYear={holidayYear}
              setHolidayYear={setHolidayYear}
              syncYear={syncYear}
              setSyncYear={setSyncYear}
              syncPreview={syncPreview}
              setSyncPreview={setSyncPreview}
              syncLoading={syncLoading}
              syncSaving={syncSaving}
              runSyncPreview={runSyncPreview}
              confirmSyncWrite={confirmSyncWrite}
              holidayDraft={holidayDraft}
              setHolidayDraft={setHolidayDraft}
              saveLegalHoliday={saveLegalHoliday}
              legalHolidays={legalHolidays}
              disableLegalHoliday={disableLegalHoliday}
              enableLegalHoliday={enableLegalHoliday}
            />
          ) : null}
        </div>
      ) : null}

      {activeTab === "duty" && canViewDuty ? (
        <AttendanceDuty embedded />
      ) : null}

      <AttendanceApplyDrawer
        open={applyOpen}
        onOpenChange={(open) => { setApplyOpen(open); if (!open) setEditingRequest(null); }}
        onSubmitted={load}
        myProfile={myProfile}
        holidayDates={applicationHolidayDates}
        editingRequest={editingRequest}
      />

      <ReasonConfirmDialog
        open={Boolean(pendingAction)}
        title={pendingAction?.title || ""}
        description={pendingAction?.description}
        warning={pendingAction?.warning}
        reasonRequired={pendingAction?.reasonRequired}
        reasonLabel={pendingAction?.reasonLabel}
        reasonPlaceholder={pendingAction?.reasonPlaceholder}
        confirmLabel={pendingAction?.confirmLabel || "确认"}
        destructive={pendingAction?.destructive}
        loading={pendingActionSaving}
        onConfirm={confirmPendingAction}
        onCancel={() => setPendingAction(null)}
      />

      <ServiceOrderDetailDialog
        order={previewOrder}
        loading={previewOrderLoading}
        error={previewOrderError}
        downloadingFileId={previewOrderFileId}
        onDownloadFile={downloadPreviewOrderFile}
        onClose={closeOrderPreview}
        summaryTypeLabel={previewOrder ? serviceOrderTypeLabel(previewOrder) : undefined}
      />

      <Dialog open={Boolean(proofPreview)} onOpenChange={(open) => { if (!open) closeProofPreview(); }}>
        <DialogContent className="flex h-[88vh] supports-[height:100dvh]:h-[88dvh] max-w-[min(96vw,1100px)] flex-col overflow-hidden p-0">
          <DialogHeader className="border-b px-4 py-3 sm:px-5 sm:py-4">
            <DialogTitle>证明附件预览</DialogTitle>
            <DialogDescription title={proofPreview?.originalName || "-"} className="truncate">{proofPreview?.originalName || "-"}</DialogDescription>
          </DialogHeader>
          {proofPreview ? (
            <div className="min-h-0 flex-1 bg-muted/30 p-4">
              {proofPreview.mimeType.startsWith("image/") ? (
                <div className="flex h-full min-h-0 flex-col overflow-hidden rounded-lg border bg-background">
                  <div className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/20 px-3 py-2">
                    <div className="text-xs text-muted-foreground">
                      适应窗口
                      {proofImageSize ? ` · ${proofImageSize.width} × ${proofImageSize.height}` : ""}
                    </div>
                    <Button asChild variant="outline" size="sm">
                      <a href={proofPreview.url} target="_blank" rel="noopener noreferrer">
                        <ExternalLink className="h-4 w-4" />在新窗口查看原图
                      </a>
                    </Button>
                  </div>
                  <div className="flex min-h-0 flex-1 items-center justify-center overflow-hidden p-3">
                    <a
                      href={proofPreview.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex h-full w-full items-center justify-center"
                      title="在新窗口查看原图"
                    >
                      <img
                        src={proofPreview.url}
                        alt={proofPreview.originalName}
                        onLoad={(event) => setProofImageSize({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
                        className="max-h-full max-w-full cursor-zoom-in object-contain"
                      />
                    </a>
                  </div>
                </div>
              ) : proofPreview.mimeType === "application/pdf" ? (
                proofPreview.pdfData ? (
                  <PdfPreview data={proofPreview.pdfData} title={proofPreview.originalName} fileName={proofPreview.originalName} />
                ) : (
                  <div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
                    <span className="btn-loader" aria-hidden="true" />正在加载 PDF…
                  </div>
                )
              ) : proofPreview.mimeType.startsWith("text/") ? (
                <iframe title={proofPreview.originalName} src={proofPreview.url} className="h-full w-full rounded-lg border bg-background" />
              ) : (
                <div className="flex h-full flex-col items-center justify-center gap-4 rounded-lg border bg-background px-6 text-center">
                  <div>
                    <div className="font-medium">浏览器无法直接预览此文件格式</div>
                    <div className="mt-1 text-sm text-muted-foreground">{proofPreview.mimeType || "未知格式"}</div>
                  </div>
                  <Button asChild>
                    <a href={proofPreview.url} download={proofPreview.originalName}>下载原文件</a>
                  </Button>
                </div>
              )}
            </div>
          ) : null}
          <DialogFooter className="border-t px-5 py-3">
            {proofPreview ? (
              <Button asChild variant="outline">
                <a href={proofPreview.url} download={proofPreview.originalName}>
                  <Download className="mr-1 h-4 w-4" />下载原文件
                </a>
              </Button>
            ) : null}
            <Button variant="outline" onClick={closeProofPreview}>关闭</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <BatchBalanceDialog open={batchBalanceOpen} selectedEmployees={selectedEmployeesList} onClose={() => setBatchBalanceOpen(false)} onSaved={async () => { setSelectedEmployeeIds(new Set()); await load(); }} />

      <Dialog open={Boolean(dutyDetail)} onOpenChange={(open) => { if (!open) setDutyDetail(null); }}>
        <DialogContent className="sm:max-w-[640px]">
          <DialogHeader>
            <DialogTitle>值班津贴明细{dutyDetail ? `：${dutyDetail.month}` : ""}</DialogTitle>
            <DialogDescription>该月 7×24 值班与法定节假日值班记录，供终审核对值班人员与天数。</DialogDescription>
          </DialogHeader>
          <div className="max-h-[50vh] space-y-2 overflow-y-auto">
            {dutyDetailLoading ? (
              <div className="flex items-center justify-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />加载中…</div>
            ) : dutyDetail && dutyDetail.records.length ? (
              (() => {
                // 按工程师汇总：一人一行（对应纸质加班申请单「一人一张、按週填写」的习惯），
                // 分列「7×24 值班（平日加班）」与「法定节假日（国定假日）」
                const byEmployee = new Map<string, { name: string; weekendDates: string[]; holidays: Array<{ name: string; units: number; start: string; end: string }>; total: number }>();
                for (const record of dutyDetail.records) {
                  const name = record.employee_name || "-";
                  if (!byEmployee.has(name)) byEmployee.set(name, { name, weekendDates: [], holidays: [], total: 0 });
                  const group = byEmployee.get(name)!;
                  group.total += Number(record.units);
                  if (record.duty_type === "legal_holiday_on_call") {
                    group.holidays.push({
                      name: record.reason || "法定节假日",
                      units: Number(record.units),
                      start: String(record.duty_date).slice(5, 10),
                      end: record.duty_end_date ? String(record.duty_end_date).slice(5, 10) : "",
                    });
                  } else {
                    group.weekendDates.push(String(record.duty_date).slice(5, 10));
                  }
                }
                const groups = [...byEmployee.values()];
                return (
                  <>
                    <div className="space-y-2 sm:hidden">
                      {groups.map((group) => (
                        <div key={group.name} className="rounded-lg border bg-muted/15 p-3 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-sm font-semibold text-foreground">{group.name}</span>
                            <span className="font-semibold tabular-nums text-foreground">{group.total} <span className="font-normal text-muted-foreground">人次</span></span>
                          </div>
                          {group.weekendDates.length ? (
                            <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                              <Badge variant="cyan">7×24 · {group.weekendDates.length} 次</Badge>
                              <span className="tabular-nums text-muted-foreground">{group.weekendDates.join("、")}</span>
                            </div>
                          ) : null}
                          {group.holidays.length ? (
                            <div className="mt-1.5 space-y-1">
                              {group.holidays.map((holiday, index) => (
                                <div key={index} className="flex flex-wrap items-center gap-1.5">
                                  <Badge variant="rose">{holiday.name}</Badge>
                                  <span className="tabular-nums text-muted-foreground">{holiday.start}{holiday.end && holiday.end !== holiday.start ? `~${holiday.end}` : ""} × {holiday.units} 天</span>
                                </div>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                    <div className="hidden sm:block">
                      <Table>
                        <TableHeader>
                          <TableRow>
                            <TableHead>工程师</TableHead>
                            <TableHead>7×24 值班（平日加班）</TableHead>
                            <TableHead>法定节假日（国定假日）</TableHead>
                            <TableHead className="text-right">合计人次</TableHead>
                          </TableRow>
                        </TableHeader>
                        <TableBody>
                          {groups.map((group) => (
                            <TableRow key={group.name}>
                              <TableCell className="font-medium">{group.name}</TableCell>
                              <TableCell>
                                {group.weekendDates.length ? (
                                  <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge variant="cyan">{group.weekendDates.length} 次</Badge>
                                    <span className="text-xs text-muted-foreground tabular-nums">{group.weekendDates.join("、")}</span>
                                  </div>
                                ) : <span className="text-xs text-muted-foreground">-</span>}
                              </TableCell>
                              <TableCell>
                                {group.holidays.length ? (
                                  <div className="space-y-1">
                                    {group.holidays.map((holiday, index) => (
                                      <div key={index} className="flex flex-wrap items-center gap-1.5">
                                        <Badge variant="rose">{holiday.name}</Badge>
                                        <span className="text-xs text-muted-foreground tabular-nums">{holiday.start}{holiday.end && holiday.end !== holiday.start ? `~${holiday.end}` : ""} × {holiday.units} 天</span>
                                      </div>
                                    ))}
                                  </div>
                                ) : <span className="text-xs text-muted-foreground">-</span>}
                              </TableCell>
                              <TableCell className="text-right"><span className="font-semibold tabular-nums">{group.total}</span><span className="ml-1 text-xs text-muted-foreground">人次</span></TableCell>
                            </TableRow>
                          ))}
                        </TableBody>
                      </Table>
                    </div>
                  </>
                );
              })()
            ) : (
              <div className="py-10 text-center text-sm text-muted-foreground">该月暂无值班记录</div>
            )}
          </div>
          <DialogFooter className="border-t pt-4">
            <Button variant="outline" onClick={() => rejectDutyBatch(dutyDetail?.month || "")} disabled={dutyBatchSaving}>
              <X className="mr-1 size-4" />退回
            </Button>
            <Button
              onClick={async () => { if (dutyDetail) { await dutyAction(dutyDetail.month, "approve"); setDutyDetail(null); } }}
              disabled={dutyBatchSaving}
            >
              <Check className="mr-1 size-4" />终审通过
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <EmployeeManageDialog employee={manageEmployee} onClose={() => setManageEmployee(null)} onSaved={load} />

      <ReportExportDialog open={reportExportOpen} onOpenChange={setReportExportOpen} initialMonth={reportMonth} employees={employees} />
    </PageContainer>
  );
}



function AttendanceMetric({ label, value, note, icon }: { label: string; value: string; note: string; icon: ReactNode }) {
  return (
    <Card className="gap-0 shadow-sm">
      <CardContent className="p-2.5 md:p-4 [&:last-child]:pb-2.5 md:[&:last-child]:pb-4">
        <div className="flex items-center justify-between gap-1 text-xs text-muted-foreground md:text-sm"><span className="truncate">{label}</span><span className="shrink-0">{icon}</span></div>
        <div className="mt-1.5 text-base font-semibold tracking-tight md:mt-3 md:text-2xl">{value}</div>
        <div className="mt-0.5 truncate text-[11px] text-muted-foreground md:mt-1 md:text-xs">{note}</div>
      </CardContent>
    </Card>
  );
}


