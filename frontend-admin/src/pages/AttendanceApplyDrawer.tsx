import type React from "react";
import { useEffect, useMemo, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarClock, Check, Loader2, RotateCcw, Send, TriangleAlert, Upload, X, Info } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { DateRangePicker } from "@/components/ui/date-range-picker";
import { DatePicker } from "@/components/ui/date-picker";
import { DateTimeFieldControl, FieldClearButton, NativeTimeInput } from "@/pages/service-report/components";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { api } from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import {
  LEAVE_TYPE_LABELS,
  leaveTypeLabelOf,
  useLeaveTypes,
  OVERTIME_DAY_TYPE_LABELS,
  SERVICE_MODE_LABELS,
  SERVICE_TYPE_LABELS,
  addHoursValue, compTimeEndAtValue,
  annualBalanceDays,
  applyAnnualLeaveRange,
  createBlankForm,
  dateIndex,
  dateValue,
  days,
  formatCarryoverSummary,
  formatDateTime,
  hours,
  nowLocalValue,
  overtimePayLabel,
  overtimeDayMultiplier,
  overtimeRows,
  parseLocalDateTime,
  previewOvertimeHours,
  toDateTimeLocal,
  workingLeaveSummary,
  type AnnualLeavePeriod,
  type EmployeeProfile,
  type LegalHolidayItem,
  type OvertimeServiceOrder,
  type RequestType,
  formFromDraft,
  type ResumableDraft,
} from "@/pages/attendance-shared";

type ApplyForm = ReturnType<typeof createBlankForm>;

interface AttendanceApplyDrawerProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** 提交成功后回调（主页面刷新列表） */
  onSubmitted: () => Promise<void> | void;
  myProfile: EmployeeProfile | null;
  /** 法定节假日日期集合（用于工作日核算） */
  holidayDates: Set<string>;
  /** 编辑重提（spec 020）：撤回/驳回/草稿条目原条修改，非空时预填并锁定类型，提交走 update+submit */
  editingRequest?: ResumableDraft | null;
}

const REQUEST_TYPE_CARDS: Array<{ value: RequestType; label: string; description: string; icon: typeof CalendarClock; roles: string[] | null }> = [
  { value: "leave", label: "请假", description: "特休与常规假别", icon: CalendarClock, roles: null },
  // 类型门禁（产品裁决 2026-08-28）：调休与加班均为仅工程师与司机
  { value: "overtime", label: "加班", description: "从工单带入时段", icon: Send, roles: ["engineer", "driver"] },
  { value: "comp_time", label: "调休", description: "使用已有调休余额", icon: RotateCcw, roles: ["engineer", "driver"] },
];

/** 申请过程关键提醒（2026-11-12 佬要求视觉加重）：带图标的色块提示，info=规则说明 / warn=注意警示 */
function HintBox({ tone = "info", children }: { tone?: "info" | "warn"; children: React.ReactNode }) {
  const tones = {
    info: "border-violet-200 bg-violet-50/70 text-violet-900",
    warn: "border-amber-300 bg-amber-50/70 text-amber-900",
  }
  const Icon = tone === "warn" ? TriangleAlert : Info
  return (
    <div className={`flex items-start gap-2 rounded-lg border px-3 py-2 text-xs leading-5 ${tones[tone]}`}>
      <Icon className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      <div>{children}</div>
    </div>
  )
}

/** 时段腿展示的紧凑时间：'2026-10-01 11:10' → '10-01 11:10' */
function shortDateTime(value?: string) {
  return String(value || "").replace("T", " ").slice(5, 16);
}

/** 新建申请三步向导：选类型 → 填表单 → 确认提交。表单状态与提交逻辑自原考勤页内嵌表单迁入。 */
export function AttendanceApplyDrawer({ open, onOpenChange, onSubmitted, myProfile, holidayDates, editingRequest = null }: AttendanceApplyDrawerProps) {
  const { user } = useAuth();
  const userRole = String(user?.role || "");
  const canCompTime = ["engineer", "driver"].includes(userRole);
  // 司机不需要代理人（2026-11-06 佬裁决）；工程师/销售代理人候选由后端按角色过滤
  const delegateExempt = userRole === "driver";
  const visibleTypeCards = REQUEST_TYPE_CARDS.filter((item) => !item.roles || item.roles.includes(userRole));
  const [step, setStep] = useState(1);
  const [form, setForm] = useState<ApplyForm>(createBlankForm);
  const [submitting, setSubmitting] = useState(false);
  const [proofFiles, setProofFiles] = useState<File[]>([]);
  // 编辑重提：服务端已绑定的证明附件数（病/婚假校验时视为已上传）
  const existingProofCount = Number(editingRequest?.proofFileCount || editingRequest?.proofFiles?.length || 0);
  const [proofDragging, setProofDragging] = useState(false);
  const [delegates, setDelegates] = useState<EmployeeProfile[]>([]);
  const leaveTypes = useLeaveTypes();
  const [delegatesLoading, setDelegatesLoading] = useState(false);
  const [overtimeOrders, setOvertimeOrders] = useState<OvertimeServiceOrder[]>([]);
  const [overtimeLoading, setOvertimeLoading] = useState(false);
  const [selectedOvertimeOrderId, setSelectedOvertimeOrderId] = useState("");
  const [travelDepartureAt, setTravelDepartureAt] = useState("");
  const [travelReturnAt, setTravelReturnAt] = useState("");

  const annualLeaveDisabled = myProfile?.annualLeaveEntitledActive === false;
  // 加班仅可调休人员（佬 2026-12-25 裁决：陈炫辅）：禁用「加班费」选项并强制转调休；后端提交同口径拦截
  const overtimeCompTimeOnly = Boolean(myProfile?.overtimeCompTimeOnly);

  // 加班提交后留在抽屉继续下一单：只重置加班相关字段（proofFiles、路上时间、加班结果），表单主体与类型不动
  function resetForNextOvertime() {
    setProofFiles([]);
    setTravelDepartureAt("");
    setTravelReturnAt("");
    setForm((current) => ({ ...current, overtimeResult: "comp_time" }));
  }
  // 打开时重置为初始草稿与第一步；编辑重提（spec 020）用原单预填并直达表单步（类型锁定）
  useEffect(() => {
    if (open) {
      setProofFiles([]);
      setSelectedOvertimeOrderId("");
      setTravelDepartureAt("");
      setTravelReturnAt("");
      if (editingRequest) {
        setForm(formFromDraft(editingRequest));
        setStep(2);
        if (editingRequest.requestType === "comp_time") {
          setCompDate(dateValue(editingRequest.startAt));
          setCompStartTime(String(editingRequest.startAt || "").slice(11, 16) || "09:00");
          setCompHours(String(Number(editingRequest.hours || 1)));
        }
      } else {
        setStep(1);
        const blank = createBlankForm();
        if (annualLeaveDisabled) {
          const fallback = leaveTypes.find((item) => item.enabled && item.code !== "annual")?.code || "personal";
          blank.leaveType = fallback;
        }
        setForm(blank);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, annualLeaveDisabled]);

  // 若无特休权益且当前误停留在特休（例如 profile 晚于打开完成加载），自动切到首个可选假别
  useEffect(() => {
    if (!open || !annualLeaveDisabled || form.requestType !== "leave" || form.leaveType !== "annual") return;
    const fallback = leaveTypes.find((item) => item.enabled && item.code !== "annual")?.code || "personal";
    setForm((current) => (current.leaveType === "annual" ? { ...current, leaveType: fallback } : current));
  }, [open, annualLeaveDisabled, form.requestType, form.leaveType, leaveTypes]);

  // 代理人加载：请假/调休时按所选日期过滤冲突人员（逻辑同原页面）
  useEffect(() => {
    if (!open || !["leave", "comp_time"].includes(form.requestType) || delegateExempt) {
      setDelegatesLoading(false);
      return;
    }
    let cancelled = false;
    async function loadDelegates() {
      setDelegatesLoading(true);
      try {
        const dateQuery = form.requestType === "leave"
          ? "?startAt=" + encodeURIComponent(form.startAt) + "&endAt=" + encodeURIComponent(form.endAt)
          : "";
        const data = await api.get("/attendance/delegates" + dateQuery);
        if (cancelled) return;
        const items = (data?.items || []) as EmployeeProfile[];
        setDelegates(items);
        setForm((current) => {
          const selected = items.find((item) => String(item.id) === current.delegateEmployeeId);
          return selected?.unavailable ? { ...current, delegateEmployeeId: "" } : current;
        });
      } catch (e) {
        if (!cancelled) toast.error(e instanceof Error ? e.message : "加载代理人失败");
      } finally {
        if (!cancelled) setDelegatesLoading(false);
      }
    }
    loadDelegates();
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, form.requestType, form.startAt, form.endAt]);

  async function loadOvertimeOrders(): Promise<OvertimeServiceOrder[]> {
    setOvertimeLoading(true);
    try {
      const data = await api.get("/attendance/overtime/service-orders");
      const items = (data?.items || []) as OvertimeServiceOrder[];
      const keepId = items.some((item) => String(item.id) === selectedOvertimeOrderId)
        ? selectedOvertimeOrderId
        : (items[0] ? String(items[0].id) : "");
      setOvertimeOrders(items);
      setSelectedOvertimeOrderId(keepId);
      return items;
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "加载可申请工单失败");
      return [];
    } finally {
      setOvertimeLoading(false);
    }
  }

  useEffect(() => {
    if (open && form.requestType === "overtime") loadOvertimeOrders();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, form.requestType]);

  const selectedOvertimeOrder = useMemo(
    () => overtimeOrders.find((item) => String(item.id) === selectedOvertimeOrderId) || null,
    [overtimeOrders, selectedOvertimeOrderId],
  );
  const selectedOvertimeRows = useMemo(() => overtimeRows(selectedOvertimeOrder), [selectedOvertimeOrder]);
  // 涉及的三倍工资日（法定节假日）：仅可付费时段（工作时间）与 300% 相关；路上固定转调休不参与
  const triplePayDates = useMemo(() => {
    const dates = new Set<string>();
    selectedOvertimeRows
      .filter((segment) => (segment.allowedResults || []).includes("pay"))
      .forEach((segment) => (segment.triplePayDates || []).forEach((date) => dates.add(date)));
    return [...dates].sort();
  }, [selectedOvertimeRows]);
  const travelSegment = useMemo(() => selectedOvertimeRows.find((item) => item.key === "travel") || null, [selectedOvertimeRows]);
  // 路上时间可编辑性：仅多工程师工单开放（各地往返差异，ADR-0002）；单人工单按工单时间锁死
  const travelEditable = (selectedOvertimeOrder?.engineerCount || 0) > 1;
  const workSegment = useMemo(() => selectedOvertimeRows.find((item) => item.key === "work") || null, [selectedOvertimeRows]);

  useEffect(() => {
    setTravelDepartureAt(toDateTimeLocal(selectedOvertimeOrder?.departureAt));
    setTravelReturnAt(toDateTimeLocal(selectedOvertimeOrder?.returnAt));
  }, [selectedOvertimeOrderId, selectedOvertimeOrder?.departureAt, selectedOvertimeOrder?.returnAt]);

  // 路上两段（去程=出发→到达、回程=完工→返回）的即时预览，与后端 travelOvertimeSegment 同口径
  const travelLegsPreview = useMemo(() => {
    if (!selectedOvertimeOrder || !travelSegment) return [];
    const arrival = toDateTimeLocal(selectedOvertimeOrder.actualStartAt);
    const finish = toDateTimeLocal(selectedOvertimeOrder.actualEndAt);
    const dayType = travelSegment.dayType;
    const legs: Array<{ label: string; startAt: string; endAt: string; hours: number }> = [];
    const outHours = travelDepartureAt && arrival ? previewOvertimeHours(travelDepartureAt, arrival, dayType) : 0;
    if (outHours > 0) legs.push({ label: "去程", startAt: travelDepartureAt, endAt: arrival, hours: outHours });
    const backHours = finish && travelReturnAt ? previewOvertimeHours(finish, travelReturnAt, dayType) : 0;
    if (backHours > 0) legs.push({ label: "回程", startAt: finish, endAt: travelReturnAt, hours: backHours });
    return legs;
  }, [selectedOvertimeOrder, travelSegment, travelDepartureAt, travelReturnAt]);

  const travelPreview = useMemo(() => {
    if (!selectedOvertimeOrder || !travelSegment) return null;
    const total = travelLegsPreview.reduce((sum, leg) => sum + leg.hours, 0);
    return { hours: Math.round(total * 100) / 100, dayType: travelSegment.dayType };
  }, [selectedOvertimeOrder, travelSegment, travelLegsPreview]);

  const travelInvalid = useMemo(() => {
    if (!travelSegment || !selectedOvertimeOrder) return "";
    const arrival = parseLocalDateTime(selectedOvertimeOrder.actualStartAt);
    const finish = parseLocalDateTime(selectedOvertimeOrder.actualEndAt);
    const departure = parseLocalDateTime(travelDepartureAt);
    const back = parseLocalDateTime(travelReturnAt);
    if (departure && arrival && departure > arrival) return "去程出发时间不能晚于工单到达时间";
    if (back && finish && back < finish) return "回程返回时间不能早于工单完成时间";
    return "";
  }, [travelSegment, selectedOvertimeOrder, travelDepartureAt, travelReturnAt]);

  const activeLeaveType = form.requestType === "leave" ? leaveTypes.find((item) => item.code === form.leaveType) || null : null;
  // 自然日口径（含六日与法定假）由假别表 includeNonWorkingDays 决定（spec 004；原写死：婚丧假）
  const naturalDayLeave = form.requestType === "leave" && (activeLeaveType ? activeLeaveType.includeNonWorkingDays : ["marriage", "bereavement"].includes(form.leaveType || ""));
  const annualPreview = form.requestType === "leave" ? workingLeaveSummary(form, holidayDates, naturalDayLeave) : null;
  // 年度带薪额度提示（spec 004，当前为病假 3 天/超额扣 30%）
  const leaveQuota = form.requestType === "leave" && form.leaveType ? myProfile?.leaveQuotas?.[form.leaveType] : null;
  const quotaWillExceedDays = leaveQuota && annualPreview
    ? Math.max(0, Math.round((leaveQuota.usedDays + Number(annualPreview.workingDays || 0) - leaveQuota.quotaDays) * 100) / 100)
    : 0;
  // 产品裁决 2026-09-02：假别未配置参考天数且无带薪额度 = 没有天数依据，申请前需找行政确认
  const leaveNeedsAdminConfirm = Boolean(
    activeLeaveType && !activeLeaveType.countsBalance
    && !activeLeaveType.referenceDays && activeLeaveType.paidQuotaDays === null,
  );
  // 调休按整小时申请（最小单位 1 小时，产品裁决 2026-09-02）：不走半天槽，独立三个字段
  const [compDate, setCompDate] = useState(() => dateValue());
  const [compStartTime, setCompStartTime] = useState("09:00");
  const [compHours, setCompHours] = useState("1");
  const compHoursNum = Number(compHours);
  const compTimeValid = Boolean(
    compDate && compStartTime
    && Number.isFinite(compHoursNum) && compHoursNum >= 1
    && Math.abs(compHoursNum - Math.round(compHoursNum)) <= 0.0001,
  );
  const compPreview = compTimeValid
    ? { startAt: `${compDate} ${compStartTime}`, endAt: compTimeEndAtValue(`${compDate} ${compStartTime}`, compHoursNum), hours: compHoursNum }
    : null;
  const annualSingleDay = form.annualStartDate === form.annualEndDate;
  const selectedDelegateName = delegates.find((item) => String(item.id) === form.delegateEmployeeId)?.employeeName || "";
  const proofRequired = form.requestType === "leave" && (activeLeaveType ? activeLeaveType.requiresProof : ["sick", "marriage"].includes(form.leaveType || ""));
  // 草稿中已上传的证明数量（继续提交时可补充，重复计算校验分母）
  const compBalance = Number(myProfile?.compTimeBalanceHours || 0);
  const annualBalance = annualBalanceDays(myProfile);
  const balanceInsufficient = form.requestType === "comp_time"
    ? !compPreview || compPreview.hours > compBalance
    : form.requestType === "leave" && form.leaveType === "annual"
      ? Number(annualPreview?.workingDays || 0) > annualBalance
      : false;

  const selectedOvertimeIsOnsite = !selectedOvertimeOrder?.serviceMode || selectedOvertimeOrder.serviceMode === "onsite";
  const selectedOvertimeIsOffice = selectedOvertimeOrder?.serviceMode === "office";
  const overtimeOrderMeta: Array<[string, string]> = selectedOvertimeOrder ? [
    ["工单编号", selectedOvertimeOrder.orderNo || `#${selectedOvertimeOrder.id}`],
    ["客户", selectedOvertimeOrder.customerName || "-"],
    ["设备", selectedOvertimeOrder.deviceName || "-"],
    ["类型", `${SERVICE_MODE_LABELS[selectedOvertimeOrder.serviceMode || ""] || selectedOvertimeOrder.serviceMode || "-"} / ${SERVICE_TYPE_LABELS[selectedOvertimeOrder.serviceType || ""] || selectedOvertimeOrder.serviceType || "-"}`],
    ["联系人", `${selectedOvertimeOrder.contactName || "-"}${selectedOvertimeOrder.contactPhone ? ` ${selectedOvertimeOrder.contactPhone}` : ""}`],
    [selectedOvertimeIsOffice ? "工作日期" : "服务日期", formatDateTime(selectedOvertimeOrder.serviceAt || undefined)],
    ...(selectedOvertimeIsOnsite
      ? [
          ["出发", formatDateTime(selectedOvertimeOrder.departureAt || undefined)] as [string, string],
          ["到达", formatDateTime(selectedOvertimeOrder.actualStartAt || undefined)] as [string, string],
          ["完成", formatDateTime(selectedOvertimeOrder.actualEndAt || undefined)] as [string, string],
          ["返回", formatDateTime(selectedOvertimeOrder.returnAt || undefined)] as [string, string],
        ]
      : [
          ["开始", formatDateTime(selectedOvertimeOrder.actualStartAt || undefined)] as [string, string],
          ["完成", formatDateTime(selectedOvertimeOrder.actualEndAt || undefined)] as [string, string],
        ]),
  ] : [];

  function setAnnualDraft(patch: Partial<{
    annualStartDate: string;
    annualEndDate: string;
    annualPeriod: AnnualLeavePeriod;
    annualStartPeriod: AnnualLeavePeriod;
    annualEndPeriod: AnnualLeavePeriod;
  }>) {
    setForm((current) => {
      const next = { ...current, ...patch };
      if (patch.annualStartDate && dateIndex(next.annualEndDate) < dateIndex(patch.annualStartDate)) {
        next.annualEndDate = patch.annualStartDate;
      }
      if (patch.annualEndDate && dateIndex(patch.annualEndDate) < dateIndex(next.annualStartDate)) {
        next.annualStartDate = patch.annualEndDate;
      }
      return applyAnnualLeaveRange(next);
    });
  }

  function applyQuickDatePreset(offsetDays: number, period: AnnualLeavePeriod) {
    const date = dateValue(nowLocalValue(offsetDays * 24));
    setAnnualDraft({
      annualStartDate: date,
      annualEndDate: date,
      annualPeriod: period,
      annualStartPeriod: "morning",
      annualEndPeriod: period === "morning" ? "morning" : "afternoon",
    });
  }

  /** 第 2 步基础校验，通过才能进确认页 */
  function validateBeforeConfirm(): string {
    if (form.requestType === "overtime") {
      if (!selectedOvertimeOrder) return "请选择工单";
      if (selectedOvertimeRows.length === 0) return "暂无可申请时段";
      if (travelInvalid) return travelInvalid;
      return "";
    }
    if (!form.delegateEmployeeId && !delegateExempt) return "请选择代理人";
    if (form.requestType === "comp_time") {
      if (!compDate) return "请选择调休日期";
      const startMinutes = Number(compStartTime.slice(0, 2)) * 60 + Number(compStartTime.slice(3, 5) || 0);
      if (startMinutes >= 12 * 60 && startMinutes < 13 * 60) return "调休开始时间不能在 12:00-13:00 午休时段内";
      if (!compTimeValid) return "调休时长必须以 1 小时为单位（最小 1 小时）";
    }
    if (form.requestType === "leave" && form.leaveType === "annual" && annualLeaveDisabled) return "当前档案已设为无特休权益，不可申请特休";
    if (form.requestType === "leave" && ["personal", "other"].includes(form.leaveType) && !String(form.reason || "").trim()) return form.leaveType === "personal" ? "请填写事假事由" : "请填写请假原因";
    if (proofRequired && proofFiles.length === 0 && existingProofCount === 0) {
      return `${leaveTypeLabelOf(form.leaveType, leaveTypes)}必须上传证明`;
    }
    if (annualPreview && !annualPreview.workingDays) {
      return naturalDayLeave ? "申请范围内没有有效日期" : "申请范围内没有工作日";
    }
    if (balanceInsufficient) {
      return form.requestType === "comp_time" ? `调休余额不足（可用 ${hours(compBalance)} 小时）` : `特休余额不足（可用 ${days(annualBalance)} 天）`;
    }
    return "";
  }

  async function submitRequest() {
    const requestType = form.requestType;
    setSubmitting(true);
    try {
      if (requestType === "overtime") {
        if (!selectedOvertimeOrder) throw new Error("请选择工单");
        if (travelInvalid) throw new Error(travelInvalid);
        await api.post(`/attendance/overtime/service-orders/${selectedOvertimeOrder.id}/apply`, {
          overtimeResult: overtimeCompTimeOnly ? "comp_time" : form.overtimeResult,
          departureAt: travelDepartureAt ? travelDepartureAt.replace("T", " ") : undefined,
          returnAt: travelReturnAt ? travelReturnAt.replace("T", " ") : undefined,
        });
      } else {
        if (!form.delegateEmployeeId && !delegateExempt) throw new Error("请选择代理人");
        if (requestType === "leave" && ["sick", "marriage"].includes(form.leaveType) && proofFiles.length === 0 && existingProofCount === 0) {
          throw new Error(form.leaveType === "sick" ? "病假必须上传证明" : "婚假必须上传证明");
        }
        let payloadStartAt: string;
        let payloadEndAt: string;
        let payloadHours: number;
        if (requestType === "comp_time") {
          // 调休按小时申请：开始日期+时间+时长（0.5h 步进），结束时间按时长推算
          if (!compPreview) throw new Error("请选择调休日期、开始时间并填写整小时的时长");
          payloadStartAt = compPreview.startAt;
          payloadEndAt = compPreview.endAt;
          payloadHours = compPreview.hours;
        } else {
          const includeNonWorkingDays = ["marriage", "bereavement"].includes(form.leaveType);
          const leaveRange = workingLeaveSummary(form, holidayDates, includeNonWorkingDays);
          if (!leaveRange.workingDays) throw new Error(includeNonWorkingDays ? "申请范围内没有有效日期" : "申请范围内没有工作日");
          payloadStartAt = leaveRange.startAt;
          payloadEndAt = leaveRange.endAt;
          payloadHours = leaveRange.hours;
        }
        const submitReason = requestType === "leave" && ["personal", "annual", "other"].includes(form.leaveType) ? String(form.reason || "").trim() || undefined : undefined;
        // spec 020 编辑重提：原条 update（草稿/已撤回/已驳回）+ 传新附件 + submit；否则新建（create + 传附件 + submit）
        let draftId: number | string;
        if (editingRequest) {
          draftId = editingRequest.id;
          await api.put(`/attendance/requests/${draftId}`, {
            requestType,
            leaveType: requestType === "leave" ? form.leaveType : undefined,
            delegateEmployeeId: delegateExempt ? undefined : form.delegateEmployeeId,
            startAt: payloadStartAt,
            endAt: payloadEndAt,
            hours: payloadHours,
            reason: submitReason,
          });
        } else {
          const draft = await api.post("/attendance/requests", {
            requestType,
            leaveType: requestType === "leave" ? form.leaveType : undefined,
            delegateEmployeeId: delegateExempt ? undefined : form.delegateEmployeeId,
            startAt: payloadStartAt,
            endAt: payloadEndAt,
            hours: payloadHours,
            reason: submitReason,
          });
          draftId = draft.id;
        }
        // 附件阶段独立捕获：新建失败自动撤回申请；编辑重提失败保留修改，可继续编辑
        try {
          for (const file of proofFiles) {
            const body = new FormData();
            body.append("file", file);
            body.append("ownerType", "attendance_request");
            body.append("ownerId", String(draftId));
            body.append("purpose", "leave_proof");
            await api.postForm("/files", body);
          }
        } catch (uploadError) {
          if (editingRequest) {
            toast.error(`证明附件上传失败：${uploadError instanceof Error ? uploadError.message : "未知错误"}，修改已保存，可继续编辑后提交。`);
          } else {
            try { await api.post(`/attendance/requests/${draftId}/withdraw`); } catch { /* 撤回失败不阻断错误提示 */ }
            toast.error(`证明附件上传失败：${uploadError instanceof Error ? uploadError.message : "未知错误"}，申请已自动撤回，请重新提交。`);
          }
          return;
        }
        // 事由随提交落库：与建单/修改值一致
        await api.post(`/attendance/requests/${draftId}/submit`, requestType === "leave" && ["personal", "other"].includes(form.leaveType) ? { reason: String(form.reason || "").trim() } : undefined);
      }
      toast.success(editingRequest ? "申请已重新提交" : "申请已提交");
      // 加班申请：提交成功后留在抽屉继续下一单（2026-12-06 佬场景：两张可加班工单，
      // 提交一单即退出要重进）。列表已刷新（后端按时段排除已提交工单），
      // 选中的工单若已无剩余时段会自动消失，自动选中下一张；没有剩余工单才关闭。
      if (requestType === "overtime" && !editingRequest) {
        // 必须用返回值判断剩余工单数：setOvertimeOrders 是异步的，此处 overtimeOrders 仍是旧闭包值
        const remaining = await loadOvertimeOrders();
        if (remaining.length === 0) {
          toast.success("加班申请已全部提交，没有剩余可申请加班的工单了");
          onOpenChange(false);
        } else {
          resetForNextOvertime();
          setStep(2);
        }
      } else {
        onOpenChange(false);
      }
      await onSubmitted();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "提交失败");
    } finally {
      setSubmitting(false);
    }
  }

  function nextStep() {
    if (step === 1) setStep(2);
    else if (step === 2) {
      const invalid = validateBeforeConfirm();
      if (invalid) {
        toast.error(invalid);
        return;
      }
      setStep(3);
    }
  }

  const typeLabel = form.requestType === "leave"
    ? leaveTypeLabelOf(form.leaveType, leaveTypes)
    : form.requestType === "overtime" ? "工单加班" : "调休";

  return (
    <Dialog open={open} onOpenChange={(next) => { if (!submitting) onOpenChange(next); }}>
      <DialogContent variant="form" className="flex flex-col overflow-hidden md:max-w-[720px]">
        <DialogHeader className="border-b pb-3 text-left sm:pb-4">
          <DialogTitle>{editingRequest ? "修改申请" : "新建申请"}</DialogTitle>
          <DialogDescription>
            {step === 1 ? "选择申请类型" : step === 2 ? `填写${typeLabel}信息` : "确认并提交"}
          </DialogDescription>
          <div className="flex items-center gap-2 pt-2 text-xs">
            {[1, 2, 3].map((index) => (
              <div key={index} className="flex items-center gap-2">
                {index > 1 ? <div className="h-px w-6 bg-border" /> : null}
                <span className={`flex size-5 items-center justify-center rounded-full font-semibold ${index <= step ? "bg-primary text-primary-foreground" : "bg-muted text-muted-foreground"}`}>{index}</span>
                <span className={index <= step ? "font-medium" : "text-muted-foreground"}>{index === 1 ? "类型" : index === 2 ? "填写" : "确认"}</span>
              </div>
            ))}
          </div>
        </DialogHeader>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain py-4 sm:py-5">
          {step === 1 ? (
            <div className="grid gap-3">
              {visibleTypeCards.map((item) => {
                const Icon = item.icon;
                const active = form.requestType === item.value;
                return (
                  <button
                    key={item.value}
                    type="button"
                    onClick={() => setForm((current) => {
                      const next = { ...current, requestType: item.value, hours: item.value === "overtime" ? "1" : "4" };
                      if (item.value !== "overtime") return applyAnnualLeaveRange(next);
                      return { ...next, endAt: addHoursValue(next.startAt, 1) };
                    })}
                    className={active
                      ? "flex min-h-16 items-center gap-3 rounded-lg border border-primary bg-background p-4 text-left ring-2 ring-primary/15 transition"
                      : "flex min-h-16 items-center gap-3 rounded-lg border bg-background p-4 text-left transition hover:bg-muted/30"}
                  >
                    <span className={active ? "rounded-md bg-primary p-2 text-primary-foreground" : "rounded-md bg-muted p-2 text-muted-foreground"}>
                      <Icon className="h-5 w-5" />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-sm font-medium">{item.label}</span>
                      <span className="block text-xs text-muted-foreground">{item.description}</span>
                    </span>
                    {active ? <Check className="h-4 w-4 shrink-0 text-primary" /> : null}
                  </button>
                );
              })}
              <div className="flex flex-wrap gap-2 pt-1 text-xs text-muted-foreground">
                {annualLeaveDisabled ? (
                  <Badge variant="outline" title={myProfile?.annualLeaveEntitledNote || undefined}>无特休权益</Badge>
                ) : (
                  <Badge variant="secondary">特休 {days(annualBalanceDays(myProfile))} 天</Badge>
                )}
                {canCompTime ? <Badge variant="secondary">调休 {hours(myProfile?.compTimeBalanceHours)} 小时</Badge> : null}
                {!annualLeaveDisabled && formatCarryoverSummary(myProfile?.annualLeaveCarryoverPreview) ? (
                  <Badge variant="outline" title="当年最后一天按规则结算结转次年">{formatCarryoverSummary(myProfile?.annualLeaveCarryoverPreview)}</Badge>
                ) : null}
                {canCompTime && myProfile?.compTimeExpiryPreview && myProfile.compTimeExpiryPreview.remainingHours > 0 ? (
                  <Badge variant="outline" title="当季入账的调休需在下一季度末前用完，逾期清零">{myProfile.compTimeExpiryPreview.quarterLabel} 入账 {hours(myProfile.compTimeExpiryPreview.remainingHours)} 小时 {myProfile.compTimeExpiryPreview.expiresAt.slice(5)} 到期</Badge>
                ) : null}
              </div>
            </div>
          ) : null}

          {step === 2 ? (
            form.requestType === "overtime" ? (
              <div className="space-y-4">
                <div className="grid gap-4 lg:grid-cols-2">
                  <div className="space-y-2">
                    <Label>工单<span className="ml-1.5 text-xs font-normal text-muted-foreground">近 5 个工作日</span></Label>
                    <Select
                      value={selectedOvertimeOrderId}
                      onValueChange={(value) => setSelectedOvertimeOrderId(value)}
                      disabled={overtimeLoading || overtimeOrders.length === 0}
                    >
                      <SelectTrigger className="h-11"><SelectValue placeholder={overtimeLoading ? "载入中" : "选择工单"} /></SelectTrigger>
                      <SelectContent>
                        {overtimeOrders.map((order) => (
                          <SelectItem key={order.id} value={String(order.id)}>
                            {order.orderNo || `#${order.id}`}
                            {order.customerName ? ` / ${order.customerName}` : ""}
                            {order.issueDescription ? <span className="text-muted-foreground"> / {order.issueDescription}</span> : null}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="space-y-2">
                    <Label>工作时间加班结果</Label>
                    <Select
                      value={form.overtimeResult}
                      onValueChange={(value) => setForm((current) => ({ ...current, overtimeResult: value }))}
                      disabled={!workSegment}
                    >
                      <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="comp_time">转调休</SelectItem>
                        {workSegment && !overtimeCompTimeOnly ? (
                          <SelectItem value="pay">{overtimePayLabel(workSegment)}</SelectItem>
                        ) : null}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-muted-foreground">
                      {overtimeCompTimeOnly ? "你的加班只能转调休（如有疑问请联系行政）" : "来回路上时间固定转调休，此处仅作用于实际工作时间"}
                    </p>
                  </div>
                </div>

                {selectedOvertimeOrder && triplePayDates.length ? (
                  <div className="flex items-start gap-2 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
                    <TriangleAlert className="mt-0.5 h-4 w-4 shrink-0" />
                    <span>
                      本申请涉及法定节假日（3 倍工资日）：<b>{triplePayDates.join("、")}</b>。按法规法定节假日安排加班应按 300% 计付工资，系统不做折算，实际加班费由行政核计。
                    </span>
                  </div>
                ) : null}
                {selectedOvertimeOrder ? (
                  <>
                    <div className="space-y-2">
                      <Label>加班时段</Label>
                      <p className="text-xs text-muted-foreground">
                        {travelSegment
                          ? "路上与工作时间将一并提交，同组审批一次通过或驳回（无有效加班时长的时段自动跳过）"
                          : "将按实际工作时间提交加班审批（无有效加班时长的时段自动跳过）"}
                      </p>
                      <div className="grid gap-2 md:grid-cols-2">
                        {selectedOvertimeRows.map((segment) => {
                          const isTravel = segment.kind === "travel";
                          const segHours = isTravel ? (travelPreview?.hours ?? segment.hours) : segment.hours;
                          return (
                            <div key={segment.key} className="rounded-md border bg-background p-3 text-left text-sm">
                              <div className="flex items-center justify-between gap-2">
                                <span className="font-medium">{segment.label}{segment.allowedResults?.includes("pay") && (segment.triplePayDates?.length || overtimeDayMultiplier(segment.dayType)) ? (
                                  <Badge variant={segment.triplePayDates?.length ? "rose" : segment.dayType === "rest_day" ? "warning" : "info"} className="ml-1.5 align-middle font-semibold">
                                    {segment.triplePayDates?.length ? "3倍" : `${overtimeDayMultiplier(segment.dayType)}倍`}
                                  </Badge>
                                ) : null}</span>
                                <Check className="h-4 w-4 shrink-0 text-primary" />
                              </div>
                              <div className="mt-1 text-xs text-muted-foreground">
                                {isTravel
                                  ? (travelLegsPreview.length
                                      ? travelLegsPreview.map((leg) => `${leg.label} ${shortDateTime(leg.startAt)}–${shortDateTime(leg.endAt)}（${hours(leg.hours)}h）`).join(" ＋ ")
                                      : `${formatDateTime(travelDepartureAt) || "-"} 出发 / ${formatDateTime(travelReturnAt) || "-"} 返回`)
                                  : `${formatDateTime(segment.startAt)} - ${formatDateTime(segment.endAt)}`}
                              </div>
                              <div className="mt-0.5 text-xs text-muted-foreground">
                                {hours(segHours)} 小时
                                {segment.dayType ? ` · ${OVERTIME_DAY_TYPE_LABELS[segment.dayType] || segment.dayType}` : ""}
                                {isTravel ? " · 固定转调休" : ` · ${form.overtimeResult === "pay" ? overtimePayLabel(segment) : "转调休"}`}
                              </div>
                            </div>
                          );
                        })}
                        {selectedOvertimeRows.length === 0 ? (
                          <div className="rounded-md border border-dashed py-6 text-center text-xs text-muted-foreground md:col-span-2">暂无可申请时段</div>
                        ) : null}
                        {[...new Set((selectedOvertimeOrder.usedSegments || []).map((key) => (key === "travel_out" || key === "travel_back" ? "travel" : key)))].map((key) => (
                          <div key={`used-${key}`} className="rounded-md border border-dashed bg-muted/30 p-3 text-left text-sm text-muted-foreground">
                            <div className="font-medium">{key === "work" ? "实际工作时间" : "来回路上实际时间"}</div>
                            <div className="mt-1 text-xs">该时段已有一条进行中的加班申请；在「我的申请」撤回后才可重新申请</div>
                          </div>
                        ))}
                      </div>
                    </div>
                    {travelSegment && travelEditable ? (
                      <div className="space-y-3 rounded-md border bg-muted/10 p-3">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-sm">去程/回程时间</Label>
                          <span className="text-xs text-muted-foreground">默认带入工单时间，可按本人实际往返修改</span>
                        </div>
                        <div className="grid gap-4 sm:grid-cols-2">
                          <div className="space-y-1.5">
                            <div className="flex min-h-5 items-center justify-between gap-2">
                              <Label className="text-xs text-muted-foreground">去程出发</Label>
                              {travelDepartureAt ? <FieldClearButton label="去程出发" onClear={() => setTravelDepartureAt("")} /> : null}
                            </div>
                            <DateTimeFieldControl
                              label="去程出发"
                              value={travelDepartureAt}
                              onChange={setTravelDepartureAt}
                            />
                            <p className="text-xs text-muted-foreground">到达（工单）：{formatDateTime(selectedOvertimeOrder.actualStartAt || undefined)}</p>
                          </div>
                          <div className="space-y-1.5">
                            <div className="flex min-h-5 items-center justify-between gap-2">
                              <Label className="text-xs text-muted-foreground">回程返回</Label>
                              {travelReturnAt ? <FieldClearButton label="回程返回" onClear={() => setTravelReturnAt("")} /> : null}
                            </div>
                            <DateTimeFieldControl
                              label="回程返回"
                              value={travelReturnAt}
                              onChange={setTravelReturnAt}
                            />
                            <p className="text-xs text-muted-foreground">完成（工单）：{formatDateTime(selectedOvertimeOrder.actualEndAt || undefined)}</p>
                          </div>
                        </div>
                        {travelInvalid ? (
                          <p className="text-xs text-destructive">{travelInvalid}</p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            预计核算路上加班 {hours(travelPreview?.hours || 0)} 小时（工作日计 9 点前/18 点后、按 0.5 小时核算，最终以审批核算为准）
                          </p>
                        )}
                      </div>
                    ) : null}
                    {travelSegment && !travelEditable ? (
                      <p className="text-xs text-muted-foreground">本工单为单人工单，路上时间按工单时间核算，不可修改；多名工程师协作时才可按各自实际往返调整。</p>
                    ) : null}
                    <div className="rounded-md border bg-muted/10 p-3">
                      <div className="text-xs font-medium text-muted-foreground">工单信息</div>
                      <div className="mt-2 grid gap-x-4 gap-y-1 text-xs text-muted-foreground sm:grid-cols-2 xl:grid-cols-3">
                        {overtimeOrderMeta.map(([label, value]) => (
                          <div key={label}>{label}：{value}</div>
                        ))}
                        <div className="sm:col-span-2 xl:col-span-3">{selectedOvertimeIsOffice ? "工作事项" : "问题"}：{selectedOvertimeOrder.issueDescription || "-"}</div>
                      </div>
                    </div>
                  </>
                ) : (
                  <div className="rounded-md border border-dashed py-10 text-center text-sm text-muted-foreground">
                    {overtimeLoading ? "正在加载…" : "暂无可申请加班的工单"}
                  </div>
                )}
              </div>
            ) : (
              <div className="space-y-5">
                {form.requestType === "leave" ? (
                  <div className="space-y-2">
                    <Label>假别</Label>
                    <div className="flex flex-wrap gap-2">
                      {(leaveTypes.length
                        ? leaveTypes.filter((item) => item.enabled).map((item) => ({ value: item.code, label: item.label }))
                        : Object.entries(LEAVE_TYPE_LABELS).map(([value, label]) => ({ value, label }))
                      ).map(({ value, label }) => {
                        const active = form.leaveType === value;
                        const disabled = value === "annual" && annualLeaveDisabled;
                        return (
                          <button
                            key={value}
                            type="button"
                            disabled={disabled}
                            title={disabled ? `无特休权益${myProfile?.annualLeaveEntitledNote ? `（${myProfile.annualLeaveEntitledNote}）` : ""}` : undefined}
                            onClick={() => {
                              if (disabled) return;
                              setForm((current) => {
                                const date = dateValue(current.startAt);
                                return applyAnnualLeaveRange({
                                  ...current,
                                  leaveType: value,
                                  annualStartDate: current.annualStartDate || date,
                                  annualEndDate: current.annualEndDate || date,
                                });
                              });
                            }}
                            className={`${active
                              ? "h-9 rounded-md border border-primary bg-primary/10 px-3 text-sm font-medium text-primary transition"
                              : "h-9 rounded-md border bg-background px-3 text-sm transition hover:bg-muted/50"} disabled:cursor-not-allowed disabled:bg-muted/40 disabled:text-muted-foreground disabled:opacity-50`}
                          >
                            {label}
                          </button>
                        );
                      })}
                    </div>
                    {annualLeaveDisabled ? (
                      <div className="rounded-md border border-dashed bg-muted/20 px-3 py-2 text-xs text-muted-foreground">
                        当前员工档案已设为无特休权益，特休选项不可选{myProfile?.annualLeaveEntitledNote ? `（${myProfile.annualLeaveEntitledNote}）` : ""}。
                      </div>
                    ) : null}
                    {activeLeaveType && (activeLeaveType.referenceDays || activeLeaveType.policyNote) ? (
                      <div className="rounded-md border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                        {activeLeaveType.referenceDays ? <div>参考天数：{activeLeaveType.referenceDays}</div> : null}
                        {activeLeaveType.policyNote ? <div>{activeLeaveType.policyNote}</div> : null}
                      </div>
                    ) : null}
                    {leaveNeedsAdminConfirm ? (
                      <div className="flex items-start gap-2 rounded-md border border-sky-200 bg-sky-50 px-3 py-2 text-xs text-sky-800">
                        <span>温馨提示：该假别的可请天数会随政策和地区规定调整，提交前请先与行政确认本次可请天数。</span>
                      </div>
                    ) : null}
                    {leaveQuota ? (
                      <div className={`rounded-md border px-3 py-2 text-xs ${quotaWillExceedDays > 0 ? "border-amber-200 bg-amber-50 text-amber-800" : "bg-muted/30 text-muted-foreground"}`}>
                        本年度带薪{leaveTypeLabelOf(form.leaveType, leaveTypes)}额度 {leaveQuota.quotaDays} 天，已批 {leaveQuota.usedDays} 天
                        {quotaWillExceedDays > 0 ? `；本次将超出 ${quotaWillExceedDays} 天${leaveQuota.deductionPercent ? `，超出部分按政策扣 ${leaveQuota.deductionPercent}% 计` : ""}` : ""}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {form.requestType === "leave" ? (
                  <>
                    <div className="flex flex-wrap gap-2">
                      <Button variant="outline" size="sm" onClick={() => applyQuickDatePreset(1, "morning")}>明天上午</Button>
                      <Button variant="outline" size="sm" onClick={() => applyQuickDatePreset(1, "afternoon")}>明天下午</Button>
                      <Button variant="outline" size="sm" onClick={() => applyQuickDatePreset(1, "day")}>明天全天</Button>
                    </div>

                    <div className="space-y-2">
                      <Label>开始日期 ~ 结束日期</Label>
                      <DateRangePicker
                        start={form.annualStartDate}
                        end={form.annualEndDate}
                        onChange={(s3, e3) => setAnnualDraft({ annualStartDate: s3, annualEndDate: e3 })}
                        placeholder="开始日期 ~ 结束日期"
                        ariaLabel="特休起止日期"
                      />
                    </div>

                    {annualSingleDay ? (
                      <div className="space-y-2">
                        <Label>时段</Label>
                        <div className="grid grid-cols-3 gap-2">
                          {[
                            { value: "morning" as AnnualLeavePeriod, label: "上午", time: "09:00-14:00" },
                            { value: "afternoon" as AnnualLeavePeriod, label: "下午", time: "14:00-18:00" },
                            { value: "day" as AnnualLeavePeriod, label: "全天", time: "09:00-18:00" },
                          ].map((item) => {
                            const active = form.annualPeriod === item.value;
                            return (
                              <button
                                key={item.value}
                                type="button"
                               
                                onClick={() => setAnnualDraft({ annualPeriod: item.value })}
                                className={`${active
                                  ? "rounded-lg border border-primary bg-primary/5 p-2.5 text-left ring-1 ring-primary/25 transition sm:p-3"
                                  : "rounded-lg border p-2.5 text-left transition hover:bg-muted/40 sm:p-3"} disabled:cursor-not-allowed disabled:opacity-60`}
                              >
                                <div className="flex items-center justify-between gap-1 text-sm font-medium">
                                  {item.label}
                                  {active ? <Check className="h-3.5 w-3.5 shrink-0 text-primary sm:h-4 sm:w-4" /> : null}
                                </div>
                                <div className="mt-0.5 text-[11px] tabular-nums text-muted-foreground sm:mt-1 sm:text-xs">{item.time}</div>
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ) : (
                      <div className="grid gap-4 sm:grid-cols-2">
                        <div className="space-y-2">
                          <Label>开始时段</Label>
                          <Select value={form.annualStartPeriod} onValueChange={(value) => setAnnualDraft({ annualStartPeriod: value as AnnualLeavePeriod })}>
                            <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="morning">上午 09:00 起</SelectItem>
                              <SelectItem value="afternoon">下午 14:00 起</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                        <div className="space-y-2">
                          <Label>结束时段</Label>
                          <Select value={form.annualEndPeriod} onValueChange={(value) => setAnnualDraft({ annualEndPeriod: value as AnnualLeavePeriod })}>
                            <SelectTrigger className="h-11"><SelectValue /></SelectTrigger>
                            <SelectContent>
                              <SelectItem value="morning">上午 14:00 止</SelectItem>
                              <SelectItem value="afternoon">下午 18:00 止</SelectItem>
                            </SelectContent>
                          </Select>
                        </div>
                      </div>
                    )}
                  </>
                ) : null}

                {form.requestType === "comp_time" ? (
                  <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 sm:gap-4">
                    <div className="col-span-2 space-y-2 sm:col-span-1">
                      <Label>调休日期</Label>
                      <DatePicker value={compDate} onChange={setCompDate} placeholder="选择日期" ariaLabel="调休日期" />
                    </div>
                    <div className="space-y-2">
                      <Label>开始时间</Label>
                      <NativeTimeInput label="开始时间" time={compStartTime} onTimeChange={setCompStartTime} minuteStep={30} heightClass="h-11" />
                    </div>
                    <div className="space-y-2">
                      <Label>时长（整小时）</Label>
                      <Input type="number" inputMode="numeric" min="1" max="24" step="1" className="h-11" value={compHours} onChange={(event) => setCompHours(event.target.value)} />
                    </div>
                    <div className="col-span-2 text-xs text-muted-foreground sm:col-span-3">
                      {compPreview
                        ? `结束于 ${compPreview.endAt} · 时长 ${compPreview.hours} 小时（已扣除 12:00-13:00 午休，可用余额 ${hours(compBalance)} 小时）`
                        : "选择日期、开始时间并填写整小时的时长（12:00-13:00 午休不计入）"}
                    </div>
                  </div>
                ) : null}

                {form.requestType === "leave" && form.leaveType === "personal" ? (
                  <div className="space-y-2">
                    <Label>事由<span className="text-destructive"> *</span></Label>
                    <Textarea
                      rows={2}
                      className="resize-none"
                      value={form.reason || ""}
                      placeholder="请填写事假事由，审批人可见"
                      onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))}
                    />
                  </div>
                ) : null}

                {form.requestType === "leave" && form.leaveType === "other" ? (
                  <div className="space-y-2">
                    <Label>请假原因<span className="text-destructive"> *</span></Label>
                    <Textarea
                      rows={2}
                      className="resize-none"
                      value={form.reason || ""}
                      placeholder="请填写请假原因，审批人可见"
                      onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))}
                    />
                  </div>
                ) : null}

                {form.requestType === "leave" && form.leaveType === "annual" ? (
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <Label>理由（选填）</Label>
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${(form.reason || "").includes("返台") ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent"}`}
                          onClick={() => setForm((current) => ({ ...current, reason: "返台" }))}
                        >
                          返台
                        </button>
                        <button
                          type="button"
                          className={`rounded-full border px-2.5 py-0.5 text-xs transition-colors ${(form.reason || "").includes("返澳") ? "border-primary bg-primary/10 text-primary" : "text-muted-foreground hover:bg-accent"}`}
                          onClick={() => setForm((current) => ({ ...current, reason: "返澳" }))}
                        >
                          返澳
                        </button>
                      </div>
                    </div>
                    <Textarea
                      rows={2}
                      className="resize-none"
                      value={form.reason || ""}
                      placeholder="选填；返台/返澳请点右上角按钮或自行注明"
                      onChange={(event) => setForm((current) => ({ ...current, reason: event.target.value }))}
                    />
                  </div>
                ) : null}

                {!delegateExempt ? (
                <div className="space-y-2">
                  <Label>工作代理人</Label>
                  <Select
                    value={form.delegateEmployeeId}
                    onValueChange={(value) => setForm((current) => ({ ...current, delegateEmployeeId: value }))}
                    disabled={delegatesLoading}
                  >
                    <SelectTrigger className="h-11">
                      <SelectValue
                        placeholder={delegatesLoading
                          ? "正在检查代理人状态"
                          : form.requestType === "leave" ? "选择请假期间的代理人" : "选择调休期间的代理人"}
                      />
                    </SelectTrigger>
                    <SelectContent>
                      {delegates.map((item) => (
                        <SelectItem key={item.id} value={String(item.id)} disabled={item.unavailable}>
                          {item.employeeName || "员工 #" + item.id}
                          {item.unavailable ? "（所选时段请假中）" : ""}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <HintBox tone="info">
                    所选时段请假冲突的人员不可选择；提交后需代理人确认，确认后进入配置的审批链；<b>代理人确认后在代理时段内将无法申请休假</b>。
                    {userRole === "engineer" ? "代理人仅限工程师或工程主管。" : ""}
                    {userRole === "sales" ? "代理人仅限销售或销售主管。" : ""}
                  </HintBox>
                </div>
                ) : null}

                {proofRequired ? (
                  <div className="space-y-2">
                    <Label>{form.leaveType === "sick" ? "病假证明" : form.leaveType === "marriage" ? "婚假证明" : "证明附件"}</Label>
                    <label
                      htmlFor="attendance-proof-upload"
                      onDragOver={(event) => { event.preventDefault(); setProofDragging(true) }}
                      onDragLeave={() => setProofDragging(false)}
                      onDrop={(event) => {
                        event.preventDefault();
                        setProofDragging(false);
                        const incoming = Array.from(event.dataTransfer.files || []);
                        if (incoming.length) setProofFiles((current) => [...current, ...incoming]);
                      }}
                      className={`flex min-h-24 cursor-pointer flex-col items-center justify-center gap-1.5 rounded-md border p-4 text-center transition-colors ${proofDragging ? "border-primary bg-primary/5 ring-2 ring-primary/15" : "border-dashed hover:bg-muted/50"}`}
                    >
                      <Upload className="size-5 text-primary" />
                      <span className="text-sm font-medium">点击选择或拖动文件到此处</span>
                      <span className="text-xs text-muted-foreground">{proofRequired ? "必填，" : ""}支持图片、PDF、Word，可多选或多次拖入</span>
                      <input
                        id="attendance-proof-upload"
                        type="file"
                        multiple
                        accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx"
                        className="sr-only"
                        onChange={(event) => {
                          const incoming = Array.from(event.target.files || []);
                          if (incoming.length) setProofFiles((current) => [...current, ...incoming]);
                          event.target.value = "";
                        }}
                      />
                    </label>
                    {proofFiles.length ? (
                      <div className="space-y-1">
                        {proofFiles.map((file, index) => (
                          <div key={`${file.name}-${index}`} className="flex items-center justify-between gap-2 rounded-md border bg-background px-2.5 py-1.5 text-xs">
                            <span title={file.name} className="min-w-0 truncate">{file.name}</span>
                            <button type="button" aria-label={`移除 ${file.name}`} className="shrink-0 p-1 text-muted-foreground hover:text-foreground" onClick={() => setProofFiles((current) => current.filter((_, i) => i !== index))}>
                              <X className="size-3.5" />
                            </button>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                ) : null}

                {annualPreview || (form.requestType === "comp_time" && compPreview) ? (
                  <div className={balanceInsufficient
                    ? "rounded-lg border border-destructive/40 bg-destructive/5 px-4 py-3 text-sm text-destructive"
                    : quotaWillExceedDays > 0
                      ? "rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800"
                      : "rounded-lg border border-primary/20 bg-primary/5 px-4 py-3 text-sm text-foreground"}>
                    <div className="flex items-center justify-between gap-3">
                      <span>本次申请：<b>{form.requestType === "comp_time" ? `${hours(compPreview?.hours || 0)} 小时` : `${days(annualPreview?.workingDays || 0)} 天`}</b></span>
                      {form.requestType === "comp_time" ? (
                        <span className="text-xs">可用调休：<b>{hours(compBalance)} 小时</b></span>
                      ) : form.leaveType === "annual" ? (
                        <span className="text-xs">特休余额：<b>{days(annualBalance)} 天</b></span>
                      ) : leaveQuota ? (
                        <span className="text-xs">带薪额度剩余：<b>{days(Math.max(0, Math.round((leaveQuota.quotaDays - leaveQuota.usedDays) * 100) / 100))} 天</b></span>
                      ) : (
                        <span className="text-xs text-muted-foreground">该假别不计系统余额</span>
                      )}
                    </div>
                    {balanceInsufficient ? (
                      <p className="mt-1 text-xs font-medium">{form.requestType === "comp_time" ? "调休余额不足，请减少时长或先加班积累" : "特休余额不足，请缩短请假天数"}</p>
                    ) : quotaWillExceedDays > 0 ? (
                      <p className="mt-1 text-xs font-medium">本次将超出带薪额度 {quotaWillExceedDays} 天{leaveQuota?.deductionPercent ? `，超出部分按政策扣 ${leaveQuota.deductionPercent}% 计` : ""}，系统不拦截，以审批人把关为准</p>
                    ) : null}
                  </div>
                ) : null}
              </div>
            )
          ) : null}

          {step === 3 ? (
            <div className="space-y-4">
              <div className="space-y-3 rounded-lg border bg-muted/10 p-4">
                {form.requestType === "overtime" ? (
                  <>
                    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                      <span className="text-muted-foreground">申请类型</span>
                      <span className="font-medium">工单加班</span>
                    </div>
                    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                      <span className="text-muted-foreground">工单</span>
                      <span className="font-medium">{selectedOvertimeOrder?.orderNo || (selectedOvertimeOrder ? "工单 #" + selectedOvertimeOrder.id : "未选择")}（{selectedOvertimeOrder?.customerName || "-"}）</span>
                    </div>
                    {triplePayDates.length ? (
                      <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                        <span className="text-muted-foreground">三倍工资日</span>
                        <span className="font-medium text-amber-700">{triplePayDates.join("、")}（法定节假日加班按 300% 计付，以行政核计为准）</span>
                      </div>
                    ) : null}
                    {travelSegment ? (
                      <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                        <span className="text-muted-foreground">来回路上</span>
                        <span className="font-medium">
                          {hours(travelPreview?.hours || 0)} 小时 · 固定转调休
                          <span className="block text-xs text-muted-foreground">
                            {formatDateTime(travelDepartureAt) || "-"} 出发 / {formatDateTime(travelReturnAt) || "-"} 返回
                          </span>
                        </span>
                      </div>
                    ) : null}
                    {workSegment ? (
                      <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                        <span className="text-muted-foreground">实际工作</span>
                        <span className="font-medium">
                          {hours(workSegment.hours)} 小时 · {form.overtimeResult === "pay" ? overtimePayLabel(workSegment) : "转调休"}
                          <span className="block text-xs text-muted-foreground">
                            {formatDateTime(workSegment.startAt)} - {formatDateTime(workSegment.endAt)}
                          </span>
                        </span>
                      </div>
                    ) : null}
                  </>
                ) : (
                  <>
                    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                      <span className="text-muted-foreground">申请类型</span>
                      <span className="font-medium">{typeLabel}</span>
                    </div>
                    {form.requestType === "comp_time" ? (
                      <>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="text-muted-foreground">调休日期</span>
                          <span className="font-medium">{compDate}</span>
                        </div>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="text-muted-foreground">开始时间</span>
                          <span className="font-medium">{compStartTime}</span>
                        </div>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="text-muted-foreground">时长</span>
                          <span className="font-medium">{compPreview ? `${hours(compPreview.hours)} 小时 · 结束于 ${compPreview.endAt}` : "-"}</span>
                        </div>
                      </>
                    ) : (
                      <>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="text-muted-foreground">日期范围</span>
                          <span className="font-medium">{form.annualStartDate} - {form.annualEndDate}</span>
                        </div>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="text-muted-foreground">申请时段</span>
                          <span className="font-medium">
                            {annualSingleDay
                              ? form.annualPeriod === "day" ? "全天" : form.annualPeriod === "morning" ? "上午" : "下午"
                              : (form.annualStartPeriod === "morning" ? "上午起" : "下午起") + " / " + (form.annualEndPeriod === "morning" ? "上午止" : "下午止")}
                          </span>
                        </div>
                        <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                          <span className="text-muted-foreground">核算时长</span>
                          <span className="font-medium">{days(annualPreview?.workingDays)} {naturalDayLeave ? "自然日" : "工作日"} · {hours(annualPreview?.hours)} 小时</span>
                        </div>
                      </>
                    )}
                    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                      <span className="text-muted-foreground">工作代理</span>
                      <span className="font-medium">{delegateExempt ? "无需代理人" : selectedDelegateName || "未选择"}</span>
                    </div>
                    {form.requestType === "leave" && ["personal", "other"].includes(form.leaveType) ? (
                      <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                        <span className="text-muted-foreground">{form.leaveType === "personal" ? "事由" : "请假原因"}</span>
                        <span className="font-medium">{String(form.reason || "").trim() || "未填写"}</span>
                      </div>
                    ) : null}
                    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-3 text-sm">
                      <span className="text-muted-foreground">证明附件</span>
                      <span className={proofRequired && proofFiles.length === 0 && existingProofCount === 0 ? "font-medium text-destructive" : "font-medium"}>
                        {proofFiles.length > 0 ? proofFiles.length + " 个文件" : existingProofCount > 0 ? `已上传 ${existingProofCount} 个` : proofRequired ? "未上传（必填）" : "无需附件"}
                      </span>
                    </div>
                    <div className="pt-1">
                      <HintBox tone={naturalDayLeave ? "warn" : "info"}>
                        {naturalDayLeave ? "注意：该假别按自然日计算，包含周末和国定假日" : "已自动排除周末和国定假日"}
                      </HintBox>
                    </div>
                  </>
                )}
              </div>
              <HintBox tone={form.requestType === "overtime" || delegateExempt ? "info" : "warn"}>
                {form.requestType === "overtime"
                  ? "提交后进入配置的审批链"
                  : delegateExempt
                    ? "提交后直接进入配置的审批链，无需代理人"
                    : "提交后先由代理人确认，确认后进入配置的审批链；代理人确认后其在代理时段将无法申请休假。"}
              </HintBox>
            </div>
          ) : null}
        </div>

        <DialogFooter className="border-t pt-4">
          <div className="flex w-full items-center justify-between gap-3">
            {step > 1 && !(editingRequest && step === 2) ? (
              <Button variant="outline" onClick={() => setStep((current) => Math.max(1, current - 1))} disabled={submitting}>
                <ArrowLeft className="mr-1 h-4 w-4" />上一步
              </Button>
            ) : (
              <span className="text-xs text-muted-foreground">{editingRequest ? "编辑重提：类型不可变更" : "选择类型后继续"}</span>
            )}
            {step < 3 ? (
              <Button onClick={nextStep} disabled={step === 1 && !form.requestType}>
                下一步<ArrowRight className="ml-1 h-4 w-4" />
              </Button>
            ) : (
              <Button
                onClick={submitRequest}
                disabled={submitting || (form.requestType === "overtime" && (!selectedOvertimeOrder || selectedOvertimeRows.length === 0 || Boolean(travelInvalid)))}
              >
                {submitting ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <Send className="mr-2 h-4 w-4" />}
                提交申请
              </Button>
            )}
          </div>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
