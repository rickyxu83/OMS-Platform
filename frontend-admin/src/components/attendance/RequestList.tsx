import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ArrowLeftRight, CalendarClock, CalendarDays, CalendarOff, CircleCheck, CircleSlash, CircleX, Clock3, Coins, Coffee, Flag, Hourglass, Paperclip, PencilLine, Undo2, Users, Wrench, Zap, type LucideIcon } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/EmptyState";
import { SkeletonList } from "@/components/Skeleton";
import {
  LEAVE_TYPE_LABELS,
  OVERTIME_DAY_TYPE_LABELS,
  STATUS_LABELS,
  STATUS_VARIANT,
  REQUEST_TYPE_LABELS,
  days,
  hours,
  overtimeDayMultiplier,
  serviceOrderTypeLabel,
  approvalStepLabel,
  approvalStepStatus,
  formatDateTime,
  roleLabel,
  type AttendanceRequest,
  type ApprovalStep,
  type ServiceOrderSummary,
} from "@/pages/attendance-shared";
import { ApprovalChain } from "./ApprovalChain";

const OVERTIME_KIND_LABELS: Record<string, string> = {
  travel: "来回路上实际",
  work: "实际工作时间",
};

const OVERTIME_RESULT_LABELS: Record<string, string> = {
  comp_time: "转调休",
  pay: "加班费",
};
const OVERTIME_RESULT_ICONS: Record<string, LucideIcon> = { comp_time: ArrowLeftRight, pay: Coins };
const OVERTIME_DAY_TYPE_ICONS: Record<string, LucideIcon> = { workday: CalendarDays, rest_day: Coffee, legal_holiday: Flag };
// 明细列主内容：标题 + 图标化属性（结果 / 3倍警示 / 日类型），请假与调休仅加粗主文案
function requestDetailContent(item: AttendanceRequest) {
  if (item.requestType === "leave") {
    const quota = item.leaveQuota;
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="text-sm font-medium">{item.leaveTypeLabel || LEAVE_TYPE_LABELS[item.leaveType || ""] || "-"}</span>
        {quota ? (
          <span className={`inline-flex items-center text-[11px] font-medium ${quota.exceedDays > 0 ? "text-amber-600" : "text-muted-foreground"}`}>
            带薪额度 {quota.usedDays}/{quota.quotaDays} 天{quota.exceedDays > 0 ? ` · 已超额 ${quota.exceedDays} 天` : ""}
          </span>
        ) : null}
      </span>
    );
  }
  if (item.requestType === "overtime") {
    const ResultIcon = OVERTIME_RESULT_ICONS[item.overtimeResult || ""];
    const DayTypeIcon = OVERTIME_DAY_TYPE_ICONS[item.overtimeDayType || ""];
    return (
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <span className="text-sm font-medium">{overtimeKindLabel(item)}</span>
        {ResultIcon ? (
          <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
            <ResultIcon className="h-3 w-3" />
            {OVERTIME_RESULT_LABELS[item.overtimeResult || ""] || "-"}
          </span>
        ) : null}
        {item.isTriplePay ? (
          <span className="inline-flex animate-pulse items-center gap-0.5 text-[11px] font-semibold text-rose-600"><Zap className="h-3 w-3" />3倍</span>
        ) : item.overtimeResult === "pay" && overtimeDayMultiplier(item.overtimeDayType) ? (
          <span className={`inline-flex items-center gap-0.5 text-[11px] font-semibold ${item.overtimeDayType === "rest_day" ? "text-amber-600" : "text-sky-600"}`}><Zap className="h-3 w-3" />{overtimeDayMultiplier(item.overtimeDayType)}倍</span>
        ) : null}
        {item.overtimeDayType && DayTypeIcon ? (
          <span className="inline-flex items-center gap-0.5 text-xs text-muted-foreground">
            <DayTypeIcon className="h-3 w-3" />
            {OVERTIME_DAY_TYPE_LABELS[item.overtimeDayType]}
          </span>
        ) : null}
      </span>
    );
  }
  return <span className="text-sm font-medium">调休</span>;
}
// 明细列主内容：标题 + 图标化属性（结果 / 3倍警示 / 日类型），请假与调休仅加粗主文案

// 明细列主内容（8-27 图标化：事由/结果/日类型/3倍）

const REQUEST_TYPE_VARIANT: Record<string, "info" | "warning" | "teal" | "secondary"> = {
  leave: "info",
  overtime: "warning",
  comp_time: "teal",
};
function requestTypeBadge(type?: string) {
  return <Badge variant={REQUEST_TYPE_VARIANT[type || ""] || "secondary"}>{requestTypeLabel(type)}</Badge>;
}
// 中文日期：'2026-08-21' → '8月21日'（考勤申请不跨年，省略年份）
function chineseMonthDay(value?: string) {
  const date = String(value || '')
  if (!/^\d{4}-\d{2}-\d{2}/.test(date)) return ''
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日`
}

// 申请时间列：假类与加班/调休同一套精确起止时刻格式（开始日期 + HH:MM — 结束 HH:MM，跨天带结束日期与时刻）；
// 时长（共 X 天/小时）由徽章在下一行展示。
// 路上时段（travelLegs）按去程/回程两段展示，不用整段表述（会把中间工作框进去，佬 2026-08-25）。
function travelLegsText(item: AttendanceRequest) {
  return (item.travelLegs || [])
    .map((leg) => {
      const startDate = String(leg.startAt || "").slice(0, 10);
      const startTime = String(leg.startAt || "").slice(11, 16);
      const endTime = String(leg.endAt || "").slice(11, 16);
      return `${leg.label} ${chineseMonthDay(startDate)} ${startTime}–${endTime}`;
    })
    .join(" ＋ ");
}
function requestTimeRange(item: AttendanceRequest) {
  if (!item.startAt) return <span className="text-muted-foreground">-</span>;
  if (item.requestType === "overtime" && item.travelLegs?.length) {
    return (
      <div className="tabular-nums">
        <div className="font-medium">{travelLegsText(item)}</div>
      </div>
    );
  }
  const startDate = String(item.startAt).slice(0, 10);
  const endDate = String(item.endAt || item.startAt).slice(0, 10);
  const startTime = String(item.startAt).slice(11, 16);
  const endTime = String(item.endAt || item.startAt).slice(11, 16);
  const sameDay = startDate === endDate;

  if (item.requestType === "leave") {
    // 与加班/调休同一套格式：开始日期 + HH:MM — 结束 HH:MM；跨天带结束日期与时刻
    if (sameDay) {
      return (
        <div className="tabular-nums">
          <span className="font-medium">{chineseMonthDay(startDate)}</span>
          <span className="ml-1.5 text-xs text-muted-foreground">{startTime} – {endTime}</span>
        </div>
      );
    }
    return (
      <div className="tabular-nums">
        <div className="font-medium">{chineseMonthDay(startDate)} → {chineseMonthDay(endDate)}</div>
        <div className="text-xs text-muted-foreground">{startTime} – {endTime}</div>
      </div>
    );
  }

  // 加班/调休：保留精确时段
  if (sameDay) {
    return (
      <div className="tabular-nums">
        <span className="font-medium">{chineseMonthDay(startDate)}</span>
        <span className="ml-1.5 text-xs text-muted-foreground">{startTime} – {endTime}</span>
      </div>
    );
  }
  return (
    <div className="tabular-nums">
      <div className="font-medium">{chineseMonthDay(startDate)} → {chineseMonthDay(endDate)}</div>
      <div className="text-xs text-muted-foreground">{startTime} – {endTime}</div>
    </div>
  );
}

// 申请时长：假类按天（整天=8h，半天=0.5），加班/调休按小时
function requestDuration(item: AttendanceRequest) {
  if (item.hours == null) return null;
  if (item.requestType === "leave") {
    const daysValue = item.workingDays ?? Number(item.hours) / 8;
    return `共 ${days(daysValue)} 天`;
  }
  return `共 ${hours(item.hours)} 小时`;
}
function statusBadge(status?: string) {
  const key = status || "";
  return <Badge variant={STATUS_VARIANT[key] || "secondary"}>{STATUS_LABELS[key] || key || "-"}</Badge>;
}

// —— batch 归组（specs/003：工单加班路+工作同批审批，列表合并显示为一条）——
type RequestGroup = AttendanceRequest[];
function groupBatchItems(items: AttendanceRequest[]): RequestGroup[] {
  // 仅按 batchId 归组（同一批申请的路+工作/去程+回程+工作合并为一条）；
  // 历史单（batch_id null）各自平铺，避免不同批次的单被宽兜底并成一组的段数虚高
  const groups: RequestGroup[] = [];
  const byBatch = new Map<string, RequestGroup>();
  for (const item of items) {
    const key = item.batchId || "";
    if (key && byBatch.has(key)) {
      byBatch.get(key)!.push(item);
      continue;
    }
    const group: RequestGroup = [item];
    groups.push(group);
    if (key) byBatch.set(key, group);
  }
  return groups;
}
function segmentTimeText(item: AttendanceRequest) {
  if (item.requestType === "overtime" && item.travelLegs?.length) {
    const duration = requestDuration(item);
    return `${travelLegsText(item)}${duration ? ` ＝ ${duration}` : ""}`;
  }
  const startDate = String(item.startAt || "").slice(0, 10);
  const startTime = String(item.startAt || "").slice(11, 16);
  const endTime = String(item.endAt || item.startAt || "").slice(11, 16);
  const duration = requestDuration(item);
  return `${chineseMonthDay(startDate)} ${startTime} – ${endTime}${duration ? ` · ${duration}` : ""}`;
}
function batchUnionRange(group: RequestGroup) {
  const startAt = group.map((item) => String(item.startAt || "")).filter(Boolean).sort()[0] || "";
  const endAt = group.map((item) => String(item.endAt || item.startAt || "")).filter(Boolean).sort().slice(-1)[0] || "";
  return requestTimeRange({ ...group[0], startAt, endAt });
}
function batchTotalHours(group: RequestGroup) {
  return group.reduce((sum, item) => sum + Number(item.hours || 0), 0);
}
/** 关联工单 chip：扳手 + "工单 · 客户名" 一行轻量展示；
 *  单号/设备/类型/问题收进 hover 悬浮卡（fixed 定位防遮挡），点击照常开工单预览。 */
function LinkedOrderChip({ order, onPreview }: { order: ServiceOrderSummary; onPreview?: (order: ServiceOrderSummary) => void }) {
  const [pos, setPos] = useState<{ top: number; left: number; above: boolean } | null>(null);
  const [pinned, setPinned] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const orderLabel = order.orderNo || `#${order.id}`;
  const typeLabel = serviceOrderTypeLabel(order);
  const rows = [
    { label: "工单编号", value: orderLabel },
    { label: "客户", value: order.customerName },
    { label: "设备", value: order.deviceName },
    { label: "类型", value: typeLabel === "- / -" ? "" : typeLabel },
    { label: "问题", value: order.issueDescription },
  ].filter((row) => row.value && row.value !== "-");
  const text = `工单${order.customerName ? ` · ${order.customerName}` : ""}`;

  const computeAndShow = useCallback(() => {
    const rect = ref.current?.getBoundingClientRect();
    if (!rect) return;
    const maxW = Math.min(300, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - maxW - 8));
    const above = window.innerHeight - rect.bottom < 180 && rect.top > 180;
    setPos({ top: above ? rect.top - 6 : rect.bottom + 4, left, above });
  }, []);

  const hide = useCallback(() => {
    setPinned(false);
    setPos(null);
  }, []);

  useEffect(() => {
    if (!pos) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (ref.current?.contains(event.target as Node)) return;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("scroll", hide, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", hide, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pos, hide]);

  return (
    <span
      ref={ref}
      className="inline-flex max-w-full min-w-0 items-center"
      onMouseEnter={() => {
        if (typeof window !== "undefined" && window.matchMedia("(hover: none)").matches && onPreview) return;
        computeAndShow();
      }}
      onMouseLeave={() => { if (!pinned) setPos(null); }}
    >
      {onPreview ? (
        <button
          type="button"
          onClick={() => {
            hide();
            onPreview(order);
          }}
          className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-xs font-medium text-primary transition-colors hover:bg-primary/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          title={`工单 ${orderLabel}${order.customerName ? ` · ${order.customerName}` : ""}`}
        >
          <Wrench className="h-3 w-3 shrink-0" />
          <span className="truncate">{text}</span>
        </button>
      ) : (
        <button
          type="button"
          onClick={(event) => {
            event.stopPropagation();
            if (pinned && pos) hide();
            else {
              setPinned(true);
              computeAndShow();
            }
          }}
          className="inline-flex max-w-full min-w-0 items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-xs font-medium text-foreground/70"
          title={`工单 ${orderLabel}${order.customerName ? ` · ${order.customerName}` : ""}`}
        >
          <Wrench className="h-3 w-3 shrink-0" />
          <span className="truncate">{text}</span>
        </button>
      )}
      {pos && rows.length ? createPortal(
        <div
          className="pointer-events-none fixed z-[100] min-w-[200px] max-w-[min(300px,calc(100vw-16px))] rounded-lg border border-border bg-popover text-popover-foreground p-2.5 text-xs shadow-lg"
          style={{ top: pos.top, left: pos.left, transform: pos.above ? "translateY(-100%)" : undefined }}
        >
          {rows.map((row) => (
            <div key={row.label} className="flex items-start gap-1.5 py-0.5 text-muted-foreground">
              <span className="shrink-0 text-muted-foreground/60">{row.label}</span>
              <span className="min-w-0 break-words font-medium text-foreground">{row.value}</span>
            </div>
          ))}
        </div>,
        document.body,
      ) : null}
    </span>
  );
}

function ServiceOrderApprovalSummary({ order, onPreview }: { order: ServiceOrderSummary; onPreview?: (order: ServiceOrderSummary) => void }) {
  const orderLabel = order.orderNo || `#${order.id}`;
  if (order.unavailable) {
    return (
      <div className="mt-2 rounded-md border border-dashed bg-muted/10 px-3 py-2 text-xs text-muted-foreground break-words">
        关联工单 {orderLabel} 暂不可用
      </div>
    );
  }
  return (
    <div className="mt-1.5">
      <LinkedOrderChip order={order} onPreview={onPreview} />
    </div>
  );
}

export function RequestList({
  title,
  description,
  items,
  loading,
  actions,
  showEmployee = true,
  emptyText = "暂无记录",
  toolbar,
  onDownloadProof,
  onPreviewOrder,
}: {
  title: string;
  description: string;
  items: AttendanceRequest[];
  loading: boolean;
  actions?: (item: AttendanceRequest) => ReactNode;
  showEmployee?: boolean;
  emptyText?: string;
  toolbar?: ReactNode;
  onDownloadProof?: (file: { id: number | string; originalName: string; mimeType?: string }) => void;
  onPreviewOrder?: (order: ServiceOrderSummary) => void;
}) {
  const hasActions = typeof actions === "function";
  // 归组：同 batchId 合并显示为一条；操作以首条为代表发起，服务端按 batch_id 自动扩组（specs/003）
  const groups = groupBatchItems(items);
  const groupActions = new Map<AttendanceRequest["id"], ReactNode>();
  if (hasActions) {
    for (const group of groups) {
      const node = actions?.(group[0]);
      if (node !== null && node !== undefined && node !== false) {
        groupActions.set(group[0].id, node);
      }
    }
  }
  const showActionsColumn = groupActions.size > 0;
  const detailCellExtra = (item: AttendanceRequest) => (
    <>
      {item.reason ? (
        <div className="mt-1 flex items-start gap-1 text-sm text-muted-foreground">
          <span className="shrink-0 text-xs font-medium text-muted-foreground/60">申请说明</span>
          <span>{item.reason}</span>
        </div>
      ) : null}
      {item.requestType === "overtime" && item.sourceType === "service_order" ? (
        <ServiceOrderApprovalSummary
          order={item.serviceOrder || { id: item.sourceId || "-", unavailable: true }}
          onPreview={onPreviewOrder}
        />
      ) : null}
      {(() => {
        const meta: ReactNode[] = [];
        if (item.delegateEmployeeName) {
          meta.push(<span key="delegate" className="inline-flex items-center gap-1"><Users className="h-3 w-3" />代理人 {item.delegateEmployeeName}</span>);
        }
        if (typeof item.workingDays === "number") {
          meta.push(<span key="days" className="inline-flex items-center gap-1"><CalendarDays className="h-3 w-3" />{days(item.workingDays)} 个工作日</span>);
        }
        if (item.proofFiles?.length) {
          meta.push(
            <span key="proof" className="inline-flex flex-wrap items-center gap-1">
              <Paperclip className="h-3 w-3" />
              {item.proofFiles.map((file, index) => (
                <span key={file.id}>
                  {index ? "" : ""}
                  <button type="button" className="text-primary underline-offset-2 hover:underline" onClick={() => onDownloadProof?.(file)}>
                    {file.originalName || `附件 #${file.id}`}
                  </button>
                </span>
              ))}
            </span>,
          );
        } else if (item.proofFileCount) {
          meta.push(<span key="proof" className="inline-flex items-center gap-1"><Paperclip className="h-3 w-3" />证明附件 {item.proofFileCount} 份</span>);
        }
        return meta.length ? <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground">{meta}</div> : null;
      })()}
    </>
  );
  const renderMobileItemCard = (item: AttendanceRequest) => {
    const linkedOrderNo = item.requestType === "overtime" && item.sourceType === "service_order" ? item.serviceOrder?.orderNo : undefined;
    const reasonRedundant = Boolean(item.reason && linkedOrderNo && String(item.reason).includes(linkedOrderNo));
    const order = item.requestType === "overtime" && item.sourceType === "service_order"
      ? (item.serviceOrder || ({ id: item.sourceId || "-", unavailable: true } as ServiceOrderSummary))
      : null;
    const actionNodes = groupActions.get(item.id) ?? (hasActions ? actions?.(item) : null);
    const durationText = requestDuration(item);
    const draftNotice = item.status === "draft"
      ? item.rejectedReason
        ? `上次被驳回：${item.rejectedReason}`
        : item.withdrawnAt
          ? "已撤回，可修改后重新提交"
          : ""
      : "";
    return (
      <div className="rounded-xl border border-border/80 bg-muted/10 p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {requestTypeIndicator(item.requestType)}
              {showEmployee ? (
                <span title={item.employeeName || "-"} className="truncate text-sm font-semibold text-foreground">
                  {item.employeeName || "-"}
                </span>
              ) : (
                <div className="min-w-0">{requestDetailContent(item)}</div>
              )}
            </div>
            {showEmployee ? <div className="mt-1 min-w-0">{requestDetailContent(item)}</div> : null}
          </div>
          <div className="shrink-0 pt-0.5">
            <StatusWithChain status={item.status} steps={item.approvals} item={item} compact />
          </div>
        </div>

        {draftNotice ? (
          <div className={`mt-2 rounded-lg border px-2.5 py-1.5 text-xs ${item.rejectedReason ? "border-rose-200 bg-rose-50/70 text-rose-700" : "border-border bg-card text-muted-foreground"}`}>
            {draftNotice}
          </div>
        ) : null}

        <div className="mt-2.5 flex items-center justify-between gap-2 rounded-lg bg-card px-3 py-2 text-xs ring-1 ring-inset ring-border/60">
          <div className="min-w-0 flex-1">
            {item.requestType === "overtime" && item.travelLegs?.length ? (
              <div className="space-y-0.5 tabular-nums font-medium text-foreground">
                {item.travelLegs.map((leg, idx) => (
                  <div key={idx}>
                    {leg.label} {chineseMonthDay(String(leg.startAt || "").slice(0, 10))} {String(leg.startAt || "").slice(11, 16)}–{String(leg.endAt || "").slice(11, 16)}
                  </div>
                ))}
              </div>
            ) : (
              requestTimeRange(item)
            )}
          </div>
          {durationText ? (
            <span className="shrink-0 rounded-md bg-muted/70 px-2 py-0.5 font-semibold tabular-nums text-foreground">
              {durationText}
            </span>
          ) : null}
        </div>

        {order || (item.reason && !reasonRedundant) || item.delegateEmployeeName || item.proofFiles?.length || item.proofFileCount ? (
          <div className="mt-2.5 space-y-1.5 text-xs">
            {order ? (
              <div className="min-w-0">
                {order.unavailable ? (
                  <span className="text-muted-foreground">关联工单 {order.orderNo || `#${order.id}`} 暂不可用</span>
                ) : (
                  <LinkedOrderChip order={order} onPreview={onPreviewOrder} />
                )}
              </div>
            ) : null}
            {item.reason && !reasonRedundant ? (
              <div className="leading-5 text-muted-foreground break-words">
                <span className="mr-1 text-muted-foreground/70">说明：</span>
                <span className="text-foreground/90">{item.reason}</span>
              </div>
            ) : null}
            {item.delegateEmployeeName || item.proofFiles?.length || item.proofFileCount ? (
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-muted-foreground">
                {item.delegateEmployeeName ? (
                  <span className="inline-flex items-center gap-1">
                    <Users className="h-3 w-3 shrink-0" />
                    代理人 {item.delegateEmployeeName}
                  </span>
                ) : null}
                {item.proofFiles?.length ? (
                  <span className="inline-flex max-w-full flex-wrap items-center gap-x-2 gap-y-1">
                    {item.proofFiles.map((file) => (
                      <button
                        key={file.id}
                        type="button"
                        className="inline-flex max-w-full items-center gap-1 truncate text-primary underline-offset-2 hover:underline"
                        onClick={() => onDownloadProof?.(file)}
                      >
                        <Paperclip className="h-3 w-3 shrink-0" />
                        <span className="truncate">{file.originalName || `附件 #${file.id}`}</span>
                      </button>
                    ))}
                  </span>
                ) : item.proofFileCount ? (
                  <span className="inline-flex items-center gap-1">
                    <Paperclip className="h-3 w-3 shrink-0" />
                    证明附件 {item.proofFileCount} 份
                  </span>
                ) : null}
              </div>
            ) : null}
          </div>
        ) : null}

        {actionNodes ? (
          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-border/60 pt-2">
            {actionNodes}
          </div>
        ) : null}
      </div>
    );
  };

  const renderMobileBatchCard = (group: RequestGroup) => {
    const rep = group[0];
    const pendingItem = group.find((item) => (item.status || "").startsWith("pending"));
    const groupStatus = pendingItem?.status || rep.status || "";
    const actionNodes = groupActions.get(rep.id) ?? (hasActions ? actions?.(rep) : null);
    const sortedGroup = [...group].sort((a, b) => String(a.startAt || "").localeCompare(String(b.startAt || "")));
    const orderLabel = rep.serviceOrder?.orderNo || (rep.sourceId ? `#${rep.sourceId}` : "-");
    const draftNotice = groupStatus === "draft"
      ? rep.rejectedReason
        ? `上次被驳回：${rep.rejectedReason}`
        : rep.withdrawnAt
          ? "已撤回，可重新提交"
          : ""
      : "";
    return (
      <div className="rounded-xl border border-border/80 bg-muted/10 p-3.5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
            {requestTypeIndicator("overtime")}
            <span className="truncate text-sm font-semibold text-foreground">
              {showEmployee ? rep.employeeName || "-" : "工单加班"}
            </span>
            <span className="shrink-0 rounded-full bg-cyan-50 px-2 py-0.5 text-[11px] font-medium text-cyan-700 ring-1 ring-inset ring-cyan-200">
              {group.length} 段同组
            </span>
          </div>
          <div className="shrink-0 pt-0.5">
            <StatusWithChain status={groupStatus} steps={rep.approvals} item={rep} compact />
          </div>
        </div>

        {draftNotice ? (
          <div className={`mt-2 rounded-lg border px-2.5 py-1.5 text-xs ${rep.rejectedReason ? "border-rose-200 bg-rose-50/70 text-rose-700" : "border-border bg-card text-muted-foreground"}`}>
            {draftNotice}
          </div>
        ) : null}

        <div className="mt-2.5 flex items-center justify-between gap-2">
          <div className="min-w-0 flex-1">
            {rep.serviceOrder && !rep.serviceOrder.unavailable ? (
              <LinkedOrderChip order={rep.serviceOrder as ServiceOrderSummary} onPreview={onPreviewOrder} />
            ) : (
              <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                <Wrench className="h-3 w-3 shrink-0" />
                工单 {orderLabel}
              </span>
            )}
          </div>
          <span className="shrink-0 rounded-md bg-amber-50 px-2 py-0.5 text-xs font-semibold tabular-nums text-amber-800 ring-1 ring-inset ring-amber-200/80">
            合计 {hours(batchTotalHours(group))} 小时
          </span>
        </div>

        <div className="mt-2.5 divide-y divide-border/60 rounded-lg bg-card px-3 py-1 ring-1 ring-inset ring-border/60">
          {sortedGroup.map((seg) => {
            const segStart = String(seg.startAt || "");
            const segEnd = String(seg.endAt || seg.startAt || "");
            const segTimeText = seg.requestType === "overtime" && seg.travelLegs?.length
              ? travelLegsText(seg)
              : `${chineseMonthDay(segStart.slice(0, 10))} ${segStart.slice(11, 16)} – ${segEnd.slice(11, 16)}`;
            return (
              <div key={seg.id} className="py-2 first:pt-1.5 last:pb-1.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0 flex-1">{requestDetailContent(seg)}</div>
                  {seg.hours != null ? (
                    <span className="shrink-0 text-xs font-semibold tabular-nums text-foreground">
                      {hours(seg.hours)} <span className="font-normal text-muted-foreground">小时</span>
                    </span>
                  ) : null}
                </div>
                <div className="mt-0.5 text-xs tabular-nums text-muted-foreground break-words">{segTimeText}</div>
              </div>
            );
          })}
        </div>

        {rep.delegateEmployeeName ? (
          <div className="mt-2 flex items-center gap-1 text-xs text-muted-foreground">
            <Users className="h-3 w-3 shrink-0" />
            代理人 {rep.delegateEmployeeName}
          </div>
        ) : null}

        {actionNodes ? (
          <div className="mt-2.5 flex flex-wrap items-center justify-end gap-1.5 border-t border-border/60 pt-2">
            {actionNodes}
          </div>
        ) : null}
      </div>
    );
  };
  const renderTableRow = (item: AttendanceRequest) => {
    const duration = requestDurationParts(item);
    const rowActions = groupActions.get(item.id) ?? null;
    return (
      <TableRow key={item.id}>
        {showEmployee ? <TableCell className="w-[1%] whitespace-nowrap pl-4 pr-3 font-medium" title={item.employeeName || "-"}>{item.employeeName || "-"}</TableCell> : null}
        <TableCell className={`w-[1%] whitespace-nowrap ${showEmployee ? "px-3" : "pl-4 pr-3"}`}>{requestTypeIndicator(item.requestType)}</TableCell>
        <TableCell className="min-w-[260px] whitespace-normal px-3">
          <div className="min-w-0">{requestDetailContent(item)}</div>
          {requestMetaRow(item, onPreviewOrder, onDownloadProof)}
        </TableCell>
        <TableCell className="w-[1%] whitespace-nowrap px-3">{requestTimeRange(item)}</TableCell>
        <TableCell className="w-[1%] whitespace-nowrap pl-3 pr-4 text-right tabular-nums">
          {duration ? (
            <>
              <span className="text-sm font-semibold">{duration.value}</span>
              <span className="ml-0.5 text-xs text-muted-foreground">{duration.unit}</span>
            </>
          ) : (
            <span className="text-muted-foreground">-</span>
          )}
        </TableCell>
        <TableCell className={`w-[1%] whitespace-nowrap ${showActionsColumn ? "px-3" : "pl-3 pr-4"}`}><StatusWithChain status={item.status} steps={item.approvals} /></TableCell>
        {showActionsColumn ? (
          <TableCell className="w-[1%] whitespace-nowrap pl-2 pr-4 text-right">
            <div className="flex items-center justify-end gap-1">
              {rowActions ?? <span className="text-xs text-muted-foreground/50">-</span>}
            </div>
          </TableCell>
        ) : null}
      </TableRow>
    );
  };
  const renderBatchTableRow = (group: RequestGroup) => {
    const rep = group[0];
    const rowActions = groupActions.get(rep.id) ?? null;
    const orderLabel = rep.serviceOrder?.orderNo || (rep.sourceId ? `#${rep.sourceId}` : "-");
    const totalHours = group.reduce((sum, item) => sum + Number(item.hours || 0), 0);
    // 段摘要按时间先后（去程→实际工作→回程）排序，与弹层 sortedGroup 同口径
    const sortedForKinds = [...group].sort((a, b) => String(a.startAt || "").localeCompare(String(b.startAt || "")));
    const kindsText = sortedForKinds.map((item) => overtimeKindLabel(item)).join(" + ");
    const anyTriple = group.some((item) => item.isTriplePay);
    const groupPayMultiplier = anyTriple
      ? null
      : group.reduce<number | null>((max, item) => {
          if (item.overtimeResult !== "pay") return max;
          const multiplier = overtimeDayMultiplier(item.overtimeDayType);
          return multiplier && (!max || multiplier > max) ? multiplier : max;
        }, null);
    const pendingItem = group.find((item) => (item.status || "").startsWith("pending"));
    const groupStatus = pendingItem?.status || rep.status || "";
    // 时间列范围不依赖接口返回顺序（后端按 start_at DESC），取全组最早开始/最晚结束
    const rangeStart = group.map((item) => String(item.startAt || "")).filter(Boolean).sort()[0] || "";
    const rangeEnd = group.map((item) => String(item.endAt || item.startAt || "")).filter(Boolean).sort().slice(-1)[0] || "";
    const startDate = rangeStart.slice(0, 10);
    const endDate = rangeEnd.slice(0, 10);
    const dateText = chineseMonthDay(startDate) + (endDate && endDate !== startDate ? ` → ${chineseMonthDay(endDate)}` : "");
    return (
      <TableRow key={rep.id}>
        {showEmployee ? <TableCell className="w-[1%] whitespace-nowrap pl-4 pr-3 font-medium" title={rep.employeeName || "-"}>{rep.employeeName || "-"}</TableCell> : null}
        <TableCell className={`w-[1%] whitespace-nowrap ${showEmployee ? "px-3" : "pl-4 pr-3"}`}>{requestTypeIndicator(rep.requestType)}</TableCell>
        <TableCell className="min-w-[260px] whitespace-normal px-3">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            {rep.serviceOrder ? (
              <LinkedOrderChip order={rep.serviceOrder as ServiceOrderSummary} onPreview={onPreviewOrder} />
            ) : (
              <span className="inline-flex shrink-0 items-center gap-1 text-xs text-muted-foreground"><Wrench className="h-3 w-3" />工单 {orderLabel}</span>
            )}
            <SegmentsHoverCard group={group} />
            {anyTriple ? (
              <span className="inline-flex shrink-0 animate-pulse items-center gap-0.5 text-[11px] font-semibold text-rose-600"><Zap className="h-3 w-3" />3倍</span>
            ) : groupPayMultiplier ? (
              <span className={`inline-flex shrink-0 items-center gap-0.5 text-[11px] font-semibold ${groupPayMultiplier === 2 ? "text-amber-600" : "text-sky-600"}`}><Zap className="h-3 w-3" />{groupPayMultiplier}倍</span>
            ) : null}
          </div>
          <div className="mt-0.5 line-clamp-1 text-xs text-muted-foreground" title={kindsText}>{kindsText}</div>
        </TableCell>
        <TableCell className="w-[1%] whitespace-nowrap px-3">
          <span className="text-sm font-medium tabular-nums">{dateText}</span>
          <span className="ml-1.5 text-xs tabular-nums text-muted-foreground">
            {rangeStart.slice(11, 16)} – {rangeEnd.slice(11, 16)}
          </span>
        </TableCell>
        <TableCell className="w-[1%] whitespace-nowrap pl-3 pr-4 text-right tabular-nums">
          <span className="text-sm font-semibold">{hours(totalHours)}</span>
          <span className="ml-0.5 text-xs text-muted-foreground">小时</span>
        </TableCell>
        <TableCell className={`w-[1%] whitespace-nowrap ${showActionsColumn ? "px-3" : "pl-3 pr-4"}`}><StatusWithChain status={groupStatus} steps={rep.approvals} /></TableCell>
        {showActionsColumn ? (
          <TableCell className="w-[1%] whitespace-nowrap pl-2 pr-4 text-right">
            <div className="flex items-center justify-end gap-1">
              {rowActions ?? <span className="text-xs text-muted-foreground/50">-</span>}
            </div>
          </TableCell>
        ) : null}
      </TableRow>
    );
  };
  return (
    <Card className="max-md:gap-3">
      <CardHeader className="flex flex-row items-start justify-between gap-3 max-md:px-4 max-md:pt-4 md:gap-4">
        <div className="min-w-0">
          <CardTitle className="flex items-center gap-2 text-base md:text-lg">
            <CalendarClock className="h-4 w-4 shrink-0 md:h-5 md:w-5" />
            <span className="truncate">{title}</span>
          </CardTitle>
          <CardDescription className="mt-0.5 text-xs md:text-sm">{description}</CardDescription>
        </div>
        <Badge variant="secondary" className="shrink-0 tabular-nums">{groups.length} 条</Badge>
      </CardHeader>
      <CardContent className="max-md:px-3.5 max-md:[&:last-child]:pb-3.5">
        {toolbar ? <div className="mb-3 flex flex-wrap items-center gap-2 md:mb-4">{toolbar}</div> : null}
        {loading ? (
          <div className="rounded-lg border">
            <SkeletonList rows={4} columns={5} />
          </div>
        ) : items.length === 0 ? (
          <EmptyState title={emptyText} className="min-h-0 max-md:py-8" />
        ) : (
          <>
            <div className="space-y-2.5 md:hidden">
              {groups.map((group) => (
                <div key={group[0].id} className="list-row-enter">
                  {group.length > 1 ? renderMobileBatchCard(group) : renderMobileItemCard(group[0])}
                </div>
              ))}
            </div>
            <div className="hidden overflow-x-auto rounded-lg border md:block">
              <Table className="w-full min-w-[760px]">
                <TableHeader className="bg-muted/20 text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                  <TableRow>
                    {showEmployee ? <TableHead className="w-[1%] whitespace-nowrap pl-4 pr-3">员工</TableHead> : null}
                    <TableHead className={`w-[1%] whitespace-nowrap ${showEmployee ? "px-3" : "pl-4 pr-3"}`}>类型</TableHead>
                    <TableHead className="px-3">明细</TableHead>
                    <TableHead className="w-[1%] whitespace-nowrap px-3">时间</TableHead>
                    <TableHead className="w-[1%] whitespace-nowrap pl-3 pr-4 text-right">时长</TableHead>
                    <TableHead className={`w-[1%] whitespace-nowrap ${showActionsColumn ? "px-3" : "pl-3 pr-4"}`}>状态</TableHead>
                    {showActionsColumn ? <TableHead className="w-[1%] whitespace-nowrap pl-2 pr-4 text-right">操作</TableHead> : null}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {groups.map((group) => (group.length > 1 ? renderBatchTableRow(group) : renderTableRow(group[0])))}
                </TableBody>
              </Table>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

// —— 8-27 移植 ——
function overtimeKindLabel(item: AttendanceRequest) {
  if (item.overtimeKind === "travel" && item.sourceDetail === "travel_out") return "去程路上";
  if (item.overtimeKind === "travel" && item.sourceDetail === "travel_back") return "回程路上";
  return OVERTIME_KIND_LABELS[item.overtimeKind || ""] || "-";
}

// —— 8-27 移植 ——
const REQUEST_TYPE_INDICATORS: Record<string, { icon: LucideIcon; color: string }> = {
  leave: { icon: CalendarOff, color: "text-sky-600" },
  overtime: { icon: Clock3, color: "text-amber-600" },
  comp_time: { icon: ArrowLeftRight, color: "text-teal-600" },
};
// —— 8-27 移植 ——
const STATUS_INDICATORS: Record<string, { icon: LucideIcon; color: string }> = {
  draft: { icon: PencilLine, color: "text-slate-500" },
  pending_delegate: { icon: Hourglass, color: "text-amber-600" },
  pending_supervisor: { icon: Hourglass, color: "text-amber-600" },
  pending_approval: { icon: Hourglass, color: "text-sky-600" },
  pending_hr: { icon: Hourglass, color: "text-sky-600" },
  pending_vp: { icon: Hourglass, color: "text-sky-600" },
  pending_admin: { icon: Hourglass, color: "text-sky-600" },
  approved: { icon: CircleCheck, color: "text-emerald-600" },
  rejected: { icon: CircleX, color: "text-rose-500" },
  withdrawn: { icon: Undo2, color: "text-slate-400" },
  voided: { icon: CircleSlash, color: "text-slate-400" },
};
// —— 8-27 移植 ——
function requestDurationParts(item: AttendanceRequest): { value: string; unit: "天" | "小时" } | null {
  if (item.hours == null) return null;
  if (item.requestType === "leave") {
    return { value: days(item.workingDays ?? Number(item.hours) / 8), unit: "天" };
  }
  return { value: hours(item.hours), unit: "小时" };
}
// 状态指示：沿用原 STATUS_VARIANT 语义色（warning→amber / info→sky / success→emerald / destructive→rose），呈现改图标+文字
// —— 8-27 移植 ——
function chainSummary(steps: ApprovalStep[]) {
  const current = steps.find((step) => step.status === "pending");
  const rejectedStep = steps.find((step) => step.status === "rejected");
  return current
    ? `${steps.length} 级审批 · 当前：${approvalStepLabel(current)}`
    : rejectedStep
      ? `${steps.length} 级审批 · ${approvalStepLabel(rejectedStep)}已驳回`
      : `${steps.length} 级审批 · 已全部通过`;
}
// —— 8-27 移植 ——
function ChainSteps({ steps }: { steps: ApprovalStep[] }) {
  // 步骤条：节点图标 + 连接线；当前待签核节点旋转动效，已通过段连线染绿
  return (
    <div>
      {steps.map((step, index) => {
        const state = step.status === "approved" ? "done" : step.status === "rejected" ? "rejected" : step.status === "pending" ? "current" : step.status === "skipped" ? "skipped" : "waiting";
        const Icon = state === "done" ? CircleCheck : state === "rejected" ? CircleX : CircleSlash;
        const iconCls = state === "done" ? "text-emerald-500" : state === "rejected" ? "text-rose-500" : "text-slate-300";
        return (
          <div key={step.id} className="relative flex gap-2.5 pb-3 last:pb-0">
            {index < steps.length - 1 ? (
              <span className={`absolute left-[7px] top-4 h-full w-px ${state === "done" ? "bg-emerald-300" : "border-l border-dashed border-slate-200"}`} />
            ) : null}
            {state === "current" ? (
              // 当前待签核：脉冲扩散蓝点（进行中指示，避免转圈带来的“一直在载入”观感）
              <span className="relative z-10 flex h-4 w-4 shrink-0 items-center justify-center bg-background">
                <span className="absolute inline-flex h-3 w-3 animate-ping rounded-full bg-sky-400 opacity-75" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-sky-600" />
              </span>
            ) : state === "waiting" ? (
              // 等待：空心环慢呼吸（弱动效，有生命感但不抢当前步骤的戏）
              <span className="relative z-10 flex h-4 w-4 shrink-0 items-center justify-center bg-background">
                <span className="h-2.5 w-2.5 animate-pulse rounded-full border-2 border-slate-300" />
              </span>
            ) : (
              <Icon className={`relative z-10 h-4 w-4 shrink-0 bg-background ${iconCls}`} />
            )}
            <div className={`text-xs leading-5 ${state === "current" ? "font-medium text-foreground" : "text-muted-foreground"}`}>
              {approvalStepLabel(step)}：{approvalStepStatus(step)}
              {step.assigneeEmployeeName ? `（${step.assigneeEmployeeName}）` : step.stepType !== "role" && step.assigneeRole ? `（${roleLabel(step.assigneeRole)}）` : ""}
              {step.approvedByName ? ` · ${step.approvedByName}` : ""}
              {step.approvedAt ? ` · ${formatDateTime(step.approvedAt)}` : ""}
              {step.rejectedByName ? ` · ${step.rejectedByName}` : ""}
              {step.rejectedAt ? ` · ${formatDateTime(step.rejectedAt)}` : ""}
              {step.rejectedReason ? ` · ${step.rejectedReason}` : ""}
            </div>
          </div>
        );
      })}
    </div>
  );
}

// 状态列：状态指示 + 审批链 hover 悬浮层（portal + fixed 定位，避开表格 overflow 裁切；无审批链时纯指示）
// —— 8-27 移植 ——
function StatusWithChain({ status, steps, item, compact = false }: { status?: string; steps?: ApprovalStep[]; item?: AttendanceRequest; compact?: boolean }) {
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const [pinned, setPinned] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const computeAndShow = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(256, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const above = rect.top > 240;
    setPos({ left, top: above ? rect.top - 8 : rect.bottom + 8, above });
  }, []);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setPinned(false);
    setPos(null);
  }, []);

  const showHover = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(computeAndShow, 100);
  };

  useEffect(() => {
    if (!pos) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (triggerRef.current?.contains(event.target as Node)) return;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("scroll", hide, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", hide, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pos, hide]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  if (!steps?.length) return statusIndicator(status, item, compact);
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={Boolean(pos)}
        onMouseEnter={showHover}
        onMouseLeave={() => {
          if (timer.current) clearTimeout(timer.current);
          if (!pinned) setPos(null);
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (timer.current) clearTimeout(timer.current);
          if (pinned && pos) hide();
          else {
            setPinned(true);
            computeAndShow();
          }
        }}
        className="inline-flex cursor-help items-center text-left underline decoration-muted-foreground/40 decoration-dotted underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        {statusIndicator(status, item, compact)}
      </button>
      {pos
        ? createPortal(
            <div
              className="pointer-events-none fixed z-[100] w-64 max-w-[calc(100vw-16px)] rounded-lg border bg-popover text-popover-foreground p-3 text-left text-xs shadow-xl"
              style={{ left: pos.left, top: pos.top, transform: pos.above ? "translateY(-100%)" : undefined }}
            >
              <div className="mb-1.5 font-medium text-foreground">{chainSummary(steps)}</div>
              <ChainSteps steps={steps} />
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

// 组行「N 段」pill：hover/点击浮出段明细卡（与审批链悬浮同一交互语言），移开/滚动/外点即关
// —— 8-27 移植 ——
function SegmentsHoverCard({ group }: { group: AttendanceRequest[] }) {
  const [pos, setPos] = useState<{ left: number; top: number; above: boolean } | null>(null);
  const [pinned, setPinned] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const computeAndShow = useCallback(() => {
    const rect = triggerRef.current?.getBoundingClientRect();
    if (!rect) return;
    const width = Math.min(560, window.innerWidth - 16);
    const left = Math.max(8, Math.min(rect.left + rect.width / 2 - width / 2, window.innerWidth - width - 8));
    const above = rect.top > 300;
    setPos({ left, top: above ? rect.top - 8 : rect.bottom + 8, above });
  }, []);

  const hide = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    setPinned(false);
    setPos(null);
  }, []);

  const showHover = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(computeAndShow, 100);
  };

  useEffect(() => {
    if (!pos) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (triggerRef.current?.contains(event.target as Node)) return;
      hide();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") hide();
    };
    window.addEventListener("scroll", hide, true);
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.removeEventListener("scroll", hide, true);
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [pos, hide]);
  useEffect(() => () => { if (timer.current) clearTimeout(timer.current); }, []);

  const startAt = (item: AttendanceRequest) => String(item.startAt || "");
  // 段明细按每段开始时间升序（去程→实际工作→回程），后端列表按 start_at DESC 返回，
  // group 沿用接口顺序导致浮层逆序；与移动端卡片 sortedGroup 同口径
  const sortedGroup = [...group].sort((a, b) => startAt(a).localeCompare(startAt(b)));
  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-expanded={Boolean(pos)}
        onMouseEnter={showHover}
        onMouseLeave={() => {
          if (timer.current) clearTimeout(timer.current);
          if (!pinned) setPos(null);
        }}
        onClick={(event) => {
          event.stopPropagation();
          if (timer.current) clearTimeout(timer.current);
          if (pinned && pos) hide();
          else {
            setPinned(true);
            computeAndShow();
          }
        }}
        className="shrink-0 rounded-full bg-cyan-50 px-2 py-0.5 text-[11px] font-medium text-cyan-700 ring-1 ring-cyan-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
      >
        {group.length} 段
      </button>
      {pos
        ? createPortal(
            <div
              className="pointer-events-none fixed z-[100] w-[min(560px,calc(100vw-16px))] rounded-lg border bg-popover text-popover-foreground p-3 text-left text-xs shadow-xl"
              style={{ left: pos.left, top: pos.top, transform: pos.above ? "translateY(-100%)" : undefined }}
            >
              <div className="space-y-2">
                {sortedGroup.map((item) => {
                  const duration = requestDurationParts(item);
                  return (
                    <div key={item.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-b border-border/50 pb-1.5 last:border-b-0 last:pb-0">
                      <div className="min-w-[140px] flex-1">{requestDetailContent(item)}</div>
                      <div className="flex items-center gap-2.5">
                        <span className="shrink-0 tabular-nums text-muted-foreground">
                          {chineseMonthDay(String(item.startAt || "").slice(0, 10))} {String(item.startAt || "").slice(11, 16)}–{String(item.endAt || item.startAt || "").slice(11, 16)}
                        </span>
                        {duration ? (
                          <span className="shrink-0 tabular-nums font-semibold text-foreground">
                            {duration.value}<span className="ml-0.5 font-normal text-muted-foreground">{duration.unit}</span>
                          </span>
                        ) : null}
                        <span className="shrink-0">{statusIndicator(item.status, item)}</span>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>,
            document.body,
          )
        : null}
    </>
  );
}

// —— 8-27 移植 ——
function statusIndicator(status?: string, item?: AttendanceRequest, compact = false) {
  const label = STATUS_LABELS[status || ""] || status || "-";
  const conf = STATUS_INDICATORS[status || ""];
  // spec 020：撤回/驳回回草稿，草稿行提示来源（上次驳回原因/已撤回），引导修改重提
  const draftHint = !compact && status === "draft" && item
    ? item.rejectedReason
      ? ` · 上次被驳回：${item.rejectedReason}`
      : item.withdrawnAt
        ? " · 已撤回"
        : ""
    : "";
  if (!conf) return <span className="text-xs text-muted-foreground">{label}{draftHint}</span>;
  const Icon = conf.icon;
  return (
    <span className={`inline-flex items-center gap-1 text-xs font-medium ${conf.color}`} title={draftHint ? draftHint.slice(3) : undefined}>
      <Icon className="h-3.5 w-3.5 shrink-0" />
      {label}
      {draftHint ? <span className="max-w-56 truncate font-normal text-muted-foreground">{draftHint}</span> : null}
    </span>
  );
}

// —— 8-27 移植 ——
function requestTypeIndicator(type?: string) {
  const conf = REQUEST_TYPE_INDICATORS[type || ""];
  if (!conf) return <span className="text-xs text-muted-foreground">{requestTypeLabel(type)}</span>;
  const Icon = conf.icon;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
      <Icon className={`h-3.5 w-3.5 ${conf.color}`} />
      {requestTypeLabel(type)}
    </span>
  );
}

export function requestTypeLabel(type?: string) {
  return REQUEST_TYPE_LABELS[type || ""] || type || "-";
}

// —— 8-27 meta 行 ——
function requestMetaRow(
  item: AttendanceRequest,
  onPreviewOrder?: (order: ServiceOrderSummary) => void,
  onDownloadProof?: (file: { id: number | string; originalName: string; mimeType?: string }) => void,
) {
  const segs: ReactNode[] = [];
  const titleParts: string[] = [];

  // reason 为系统生成（含工单号）且工单段已展示单号时跳过，避免同一单号重复出现
  const linkedOrderNo = item.requestType === "overtime" && item.sourceType === "service_order" ? item.serviceOrder?.orderNo : undefined;
  const reasonRedundant = Boolean(item.reason && linkedOrderNo && (item.reason as string).includes(linkedOrderNo));
  if (item.reason && !reasonRedundant) {
    segs.push(<span title={item.reason} key="reason" className="max-w-[220px] truncate">{item.reason}</span>);
    titleParts.push(item.reason);
  }

  if (item.requestType === "overtime" && item.sourceType === "service_order") {
    const order = item.serviceOrder || ({ id: item.sourceId || "-", unavailable: true } as ServiceOrderSummary);
    const orderLabel = order.orderNo || `#${order.id}`;
    if (order.unavailable) {
      segs.push(<span key="order" className="inline-flex shrink-0 items-center gap-1"><Wrench className="h-3 w-3" />关联工单 {orderLabel} 暂不可用</span>);
      titleParts.push(`关联工单 ${orderLabel} 暂不可用`);
    } else {
      segs.push(<LinkedOrderChip key="order" order={order} onPreview={onPreviewOrder} />);
      titleParts.push([`工单 ${orderLabel}`, order.customerName, order.issueDescription ? `问题：${order.issueDescription}` : ""].filter(Boolean).join(" · "));
    }
  }

  if (item.delegateEmployeeName) {
    segs.push(<span key="delegate" className="inline-flex shrink-0 items-center gap-1"><Users className="h-3 w-3" />代理人 {item.delegateEmployeeName}</span>);
    titleParts.push(`代理人 ${item.delegateEmployeeName}`);
  }
  if (typeof item.workingDays === "number") {
    segs.push(<span key="days" className="inline-flex shrink-0 items-center gap-1"><CalendarDays className="h-3 w-3" />{days(item.workingDays)} 个工作日</span>);
    titleParts.push(`${days(item.workingDays)} 个工作日`);
  }
  if (item.proofFiles?.length) {
    segs.push(
      <span key="proof" className="inline-flex shrink-0 items-center gap-1">
        <Paperclip className="h-3 w-3" />
        {item.proofFiles.map((file, index) => (
          <span key={file.id}>
            {index ? "、" : ""}
            <button type="button" className="inline-block max-w-40 truncate align-middle text-primary underline-offset-2 hover:underline" onClick={() => onDownloadProof?.(file)}>
              {file.originalName || `附件 #${file.id}`}
            </button>
          </span>
        ))}
      </span>,
    );
    titleParts.push(`附件 ${item.proofFiles.map((file) => file.originalName || `#${file.id}`).join("、")}`);
  } else if (item.proofFileCount) {
    segs.push(<span key="proof" className="inline-flex shrink-0 items-center gap-1"><Paperclip className="h-3 w-3" />证明附件 {item.proofFileCount} 份</span>);
    titleParts.push(`证明附件 ${item.proofFileCount} 份`);
  }

  if (!segs.length) return null;
  return (
    <div className="mt-0.5 flex items-center text-xs text-muted-foreground">
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-0.5" title={titleParts.join(" · ")}>
        {segs.flatMap((seg, index) =>
          index === 0 ? [seg] : [<span key={`sep-${index}`} className="shrink-0 text-muted-foreground/40">·</span>, seg],
        )}
      </div>
    </div>
  );
}
