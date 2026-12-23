import {
  Archive,
  Building2,
  CircleCheck,
  CircleCheckBig,
  CircleSlash,
  CircleX,
  Clock3,
  Download,
  FileText,
  Flag,
  Hourglass,
  Loader2,
  MapPin,
  Navigation,
  PenLine,
  Pencil,
  Phone,
  Radio,
  Send,
  Upload,
  Wrench,
  type LucideIcon,
} from "lucide-react";
import { Button } from "@/components/ui/button";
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
import { MarkdownContent } from "@/lib/markdown";
import { formatDateTime, formatDateRange, formatFileSize } from "@/lib/format";
import { serviceItemsLabel } from "@/lib/service-items";
import { displayServiceOrderParts, displayServiceOrderWorkContent } from "@/lib/service-order-detail-view";
import type { ServiceOrderDetailFile, ServiceOrderDetailItem } from "@/lib/service-order-detail";
import { buildAmapSearchUrl, buildTelHref, formatDurationSummary, isEmptyDetailValue } from "@/lib/detail-links";
import { cn } from "@/lib/utils";

interface ServiceOrderDetailDialogProps {
  order: ServiceOrderDetailItem | null;
  loading?: boolean;
  error?: string;
  downloadingFileId?: string | number | null;
  onDownloadFile?: (file: ServiceOrderDetailFile) => void;
  onClose: () => void;
  statusLabels?: Record<string, string>;
  modeLabels?: Record<string, string>;
  summaryTypeLabel?: string;
  detailLabels?: {
    customerName?: string;
    contactName?: string;
    unnamedContact?: string;
    engineer?: string;
    unnamedEngineer?: string;
  };
}

const DEFAULT_STATUS_LABELS: Record<string, string> = {
  draft: "草稿",
  assigned: "已派发",
  in_progress: "进行中",
  pending_confirmation: "待确认",
  awaiting_customer_signature: "待客户签署",
  submitted: "已结案",
  approved: "已审核",
  archived: "已归档",
  cancelled: "已作废",
  completed: "已完成",
  rejected: "已退回",
};

const DEFAULT_MODE_LABELS: Record<string, string> = {
  onsite: "现场服务",
  remote: "远程服务",
  office: "内勤工作",
};

const DEFAULT_DETAIL_LABELS = {
  customerName: "客户名称",
  contactName: "联系人",
  unnamedContact: "未维护联系人",
  engineer: "工程师",
  unnamedEngineer: "未指定",
};

const STATUS_STYLE: Record<string, { icon: LucideIcon; badge: string }> = {
  draft: { icon: Pencil, badge: "bg-muted text-muted-foreground border-border" },
  assigned: { icon: Send, badge: "bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/20" },
  in_progress: { icon: Clock3, badge: "bg-indigo-500/10 text-indigo-700 dark:text-indigo-300 border-indigo-500/20" },
  pending_confirmation: { icon: Hourglass, badge: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20" },
  awaiting_customer_signature: { icon: PenLine, badge: "bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/20" },
  submitted: { icon: Upload, badge: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20" },
  approved: { icon: CircleCheck, badge: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20" },
  archived: { icon: Archive, badge: "bg-muted text-muted-foreground border-border" },
  cancelled: { icon: CircleSlash, badge: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20" },
  completed: { icon: CircleCheckBig, badge: "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/20" },
  rejected: { icon: CircleX, badge: "bg-rose-500/10 text-rose-700 dark:text-rose-300 border-rose-500/20" },
};

const MODE_STYLE: Record<string, { icon: LucideIcon; color: string }> = {
  onsite: { icon: Wrench, color: "text-sky-600 dark:text-sky-400" },
  remote: { icon: Radio, color: "text-purple-600 dark:text-purple-400" },
  office: { icon: Building2, color: "text-indigo-600 dark:text-indigo-400" },
};

const PRIORITY_STYLE: Record<string, { label: string; color: string }> = {
  low: { label: "低优先级", color: "text-muted-foreground" },
  normal: { label: "普通", color: "text-muted-foreground" },
  high: { label: "高优先级", color: "text-amber-600 dark:text-amber-400" },
  urgent: { label: "紧急", color: "text-rose-600 dark:text-rose-400" },
};

function compactText(value?: string | null, fallback = "") {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text || fallback;
}

function displayId(order: ServiceOrderDetailItem) {
  return order.orderNo || order.displayId || `SR-${order.id}`;
}

function workflowStatus(order: ServiceOrderDetailItem) {
  return order.workflowStatus || order.status || "";
}

function orderMainContent(order: ServiceOrderDetailItem, fallback = "") {
  if (order.serviceMode === "office") {
    return compactText(order.issueDescription || order.displayTitle || order.deviceName || order.report?.workContent, fallback);
  }
  return compactText(order.issueDescription || order.displayTitle || order.deviceName, fallback);
}

function previewSummary(order: ServiceOrderDetailItem) {
  const text = orderMainContent(order, "");
  return text.length > 90 ? `${text.slice(0, 90)}…` : text;
}

function serviceResultLabel(value?: string | null) {
  if (value === "resolved") return "已完成";
  if (value === "unresolved") return "未完成";
  if (value === "follow_up_required") return "需后续跟进";
  return value || "";
}

function filePurposeLabel(value?: string) {
  if (value === "inspection_document") return "巡检文档";
  if (value === "support_config") return "配置与支持文件";
  if (value === "site_photo") return "现场照片";
  if (value === "screenshot_log") return "截图/日志文件";
  return "附件";
}

function issuePreviewLabel(order: ServiceOrderDetailItem) {
  return order.serviceMode === "office" ? "内勤工作事项" : "服务需求说明";
}

function workContentPreviewLabel(order: ServiceOrderDetailItem) {
  if (order.serviceMode === "office") return "工作内容";
  const modules = Array.isArray(order.serviceModules) ? order.serviceModules : [];
  if (order.serviceMode === "onsite") {
    if (modules.includes("repair")) return "技术处理记录";
    if (modules.includes("inspect") || order.serviceType === "inspect") return "巡检处理记录";
    return "现场处理记录";
  }
  if (order.serviceMode === "remote" && modules.includes("repair")) return "远程支持记录";
  return "处理记录";
}

function samePreviewText(a?: string | null, b?: string | null) {
  const normalize = (value?: string | null) => String(value || "").replace(/\s+/g, " ").trim();
  const left = normalize(a);
  const right = normalize(b);
  return Boolean(left && right && left === right);
}

function engineerText(order: ServiceOrderDetailItem) {
  const names = (order.engineers || [])
    .map((engineer) => engineer.realName || engineer.name || engineer.username || "")
    .filter(Boolean);
  return names.length ? names.join("、") : (order.engineerName || "").trim();
}

function serviceTimeRange(order: ServiceOrderDetailItem) {
  const start = order.report?.actualStartAt || order.report?.departureAt || order.actualStartAt || order.departureAt || "";
  const end = order.report?.actualEndAt || order.report?.returnAt || order.actualEndAt || order.returnAt || "";
  return formatDateRange(start, end);
}

function FileList({
  title,
  files,
  downloadingFileId,
  onDownloadFile,
}: {
  title: string;
  files: ServiceOrderDetailFile[];
  downloadingFileId?: string | number | null;
  onDownloadFile?: (file: ServiceOrderDetailFile) => void;
}) {
  if (!files.length) return null;
  return (
    <DetailDrawerSection title={`${title}（${files.length}）`}>
      <div className="divide-y divide-border/60 rounded-lg border border-border/70 bg-muted/20">
        {files.map((file) => {
          const isDownloading = downloadingFileId === file.id;
          return (
            <button
              key={file.id}
              type="button"
              className="flex min-h-[44px] w-full items-center justify-between gap-3 px-3 py-2.5 text-left text-sm transition-colors first:rounded-t-lg last:rounded-b-lg hover:bg-primary/5 disabled:cursor-progress disabled:opacity-60"
              disabled={!onDownloadFile || isDownloading}
              onClick={() => onDownloadFile?.(file)}
            >
              <span className="flex min-w-0 items-center gap-2.5">
                <FileText className="h-4 w-4 shrink-0 text-primary/70" />
                <span className="min-w-0">
                  <span className="block truncate font-medium text-foreground" title={file.originalName || `${title} #${file.id}`}>
                    {file.originalName || `${title} #${file.id}`}
                  </span>
                  <span className="text-xs text-muted-foreground">
                    {filePurposeLabel(file.purpose)} · {formatFileSize(file.size)}
                  </span>
                </span>
              </span>
              {isDownloading ? (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-primary" />
              ) : (
                <Download className="h-4 w-4 shrink-0 text-muted-foreground" />
              )}
            </button>
          );
        })}
      </div>
    </DetailDrawerSection>
  );
}

export function ServiceOrderDetailDialog({
  order,
  loading = false,
  error = "",
  downloadingFileId,
  onDownloadFile,
  onClose,
  statusLabels = DEFAULT_STATUS_LABELS,
  modeLabels = DEFAULT_MODE_LABELS,
  summaryTypeLabel,
  detailLabels = DEFAULT_DETAIL_LABELS,
}: ServiceOrderDetailDialogProps) {
  const status = order ? workflowStatus(order) : "";
  const statusLabel = order ? order.displayStatus || statusLabels[status] || status || "" : "";
  const statusStyle = STATUS_STYLE[status] || { icon: Clock3, badge: "bg-muted text-muted-foreground border-border" };
  const StatusIcon = statusStyle.icon;

  const modeLabel = order ? modeLabels[order.serviceMode || ""] || order.serviceMode || "" : "";
  const modeStyle = MODE_STYLE[order?.serviceMode || ""] || { icon: Wrench, color: "text-muted-foreground" };
  const ModeIcon = modeStyle.icon;

  const typeLabel = summaryTypeLabel || (order ? serviceItemsLabel({
    serviceMode: order.serviceMode || undefined,
    serviceType: order.serviceType || undefined,
    serviceModules: order.serviceModules,
    timesheetCategory: order.timesheetCategory || undefined,
    parts: order.parts,
  }) : "");

  const priorityMeta = PRIORITY_STYLE[order?.priority || ""] || (order?.priority ? { label: order.priority, color: "text-muted-foreground" } : null);
  const showPriority = Boolean(priorityMeta && order?.priority && order.priority !== "normal");

  const workContent = order ? displayServiceOrderWorkContent(order) : "";
  const displayWorkContent = order?.serviceMode === "office"
    ? workContent
    : samePreviewText(order?.issueDescription, workContent) ? "" : workContent;

  const mode = order?.serviceMode || "onsite";
  const isOnsite = mode === "onsite";
  const isOffice = mode === "office";

  const resultText = serviceResultLabel(order?.report?.result);
  const customerSignatureText = isOnsite
    ? order?.report?.customerSignatureFileId
      ? "已使用历史签名"
      : order?.report?.customerSignature
        ? "已完成现场签名"
        : ""
    : "";

  const inspectionDocuments = (order?.files || []).filter((file) => file.purpose === "inspection_document");
  const attachments = (order?.files || []).filter((file) => file.purpose !== "inspection_document");
  const serviceParts = displayServiceOrderParts(order?.parts);

  const departureAt = order?.report?.departureAt ?? order?.departureAt;
  const actualStartAt = order?.report?.actualStartAt ?? order?.actualStartAt;
  const actualEndAt = order?.report?.actualEndAt ?? order?.actualEndAt;
  const returnAt = order?.report?.returnAt ?? order?.returnAt;

  const timelineNodes = (isOnsite
    ? [
        { key: "departure", label: "出发", raw: departureAt, text: formatDateTime(departureAt) },
        { key: "start", label: "到达", raw: actualStartAt, text: formatDateTime(actualStartAt) },
        { key: "end", label: "完成", raw: actualEndAt, text: formatDateTime(actualEndAt) },
        { key: "return", label: "返回", raw: returnAt, text: formatDateTime(returnAt) },
      ]
    : [
        { key: "start", label: "开始", raw: actualStartAt, text: formatDateTime(actualStartAt) },
        { key: "end", label: "完成", raw: actualEndAt, text: formatDateTime(actualEndAt) },
      ]
  ).filter((node) => !isEmptyDetailValue(node.text));

  const onsiteDuration = formatDurationSummary(actualStartAt, actualEndAt);
  const totalDuration = isOnsite ? formatDurationSummary(departureAt, returnAt) : "";

  const phoneHref = buildTelHref(order?.contactPhone);
  const mapHref = buildAmapSearchUrl(order?.customerAddress, order?.customerName);
  const engineerDisplay = order ? engineerText(order) : "";
  const serviceTimeDisplay = order ? serviceTimeRange(order) : "";
  const serviceAtDisplay = order ? formatDateTime(order.serviceAt) : "";
  const createdAtDisplay = order ? formatDateTime(order.createdAt) : "";
  const submittedAtDisplay = order ? formatDateTime(order.submittedAt) : "";
  const updatedAtDisplay = order ? formatDateTime(order.updatedAt) : "";
  const hasAnyTimeMeta = [serviceTimeDisplay, serviceAtDisplay, createdAtDisplay, submittedAtDisplay, updatedAtDisplay]
    .some((value) => !isEmptyDetailValue(value));

  const issueText = compactText(order?.issueDescription);
  const hasResultSection = Boolean(
    resultText || order?.report?.resultDescription || (isOnsite && (order?.report?.customerConfirmName || order?.report?.customerName || customerSignatureText)),
  );
  const hasTargetDeviceMeta = Boolean(order?.deviceModel || order?.devicePn || order?.deviceSerialNo || order?.deviceRemark);
  const hasReportedTimes = Boolean(order?.reportedDepartureAt || order?.reportedReturnAt);
  const hasMainContent = Boolean(
    timelineNodes.length > 0 ||
    hasReportedTimes ||
    issueText ||
    displayWorkContent ||
    hasTargetDeviceMeta ||
    (order?.installedDevices?.length ?? 0) > 0 ||
    serviceParts ||
    inspectionDocuments.length > 0 ||
    attachments.length > 0,
  );
  const summaryText = order ? previewSummary(order) : "";

  return (
    <DetailDrawer open={Boolean(order)} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DetailDrawerContent size="lg">
        <DetailDrawerHeader>
          <div className="flex flex-wrap items-center gap-2">
            <DetailDrawerTitle className="font-mono tracking-tight">
              {order ? displayId(order) : "工单详情"}
            </DetailDrawerTitle>
            {statusLabel ? (
              <span className={cn("inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium", statusStyle.badge)}>
                <StatusIcon className="h-3 w-3 shrink-0" />
                {statusLabel}
              </span>
            ) : null}
          </div>

          {order ? (
            <>
              <div className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                {!isEmptyDetailValue(modeLabel) ? (
                  <span className="inline-flex items-center gap-1 font-medium text-foreground/85">
                    <ModeIcon className={cn("h-3.5 w-3.5", modeStyle.color)} />
                    {modeLabel}
                  </span>
                ) : null}
                {!isEmptyDetailValue(typeLabel) ? (
                  <span className="inline-flex items-center gap-1">
                    <span className="text-border">·</span>
                    <span>{typeLabel}</span>
                  </span>
                ) : null}
                {showPriority && priorityMeta ? (
                  <span className={cn("inline-flex items-center gap-1 font-medium", priorityMeta.color)}>
                    <Flag className="h-3 w-3" />
                    {priorityMeta.label}
                  </span>
                ) : null}
              </div>
              <DetailDrawerDescription className="line-clamp-2">
                {[compactText(order.customerName), summaryText].filter(Boolean).join(" · ") || "查看工单完整记录"}
              </DetailDrawerDescription>
            </>
          ) : null}
        </DetailDrawerHeader>

        {order ? (
          <DetailDrawerSplit>
            {/* 左主内容栏：时间轴、服务与处理记录、设备备件、文档附件 */}
            <DetailDrawerMain>
              {(loading || error) ? (
                <div className="space-y-2 px-4 py-3 md:px-6">
                  {loading ? (
                    <div role="status" aria-live="polite" className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
                      <Loader2 className="h-3.5 w-3.5 animate-spin text-primary" /> 正在加载完整工单详情…
                    </div>
                  ) : null}
                  {error ? (
                    <div role="alert" className="rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-destructive">
                      {error}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* 区块 1：可视化时间线（现场 4 节点，远程/内勤 2 节点 + 自动计算耗时） */}
              {(timelineNodes.length > 0 || hasReportedTimes) ? (
                <DetailDrawerSection
                  title={isOnsite ? "往返与作业时间线" : "作业时间线"}
                  extra={
                    (onsiteDuration || totalDuration) ? (
                      <span className="inline-flex flex-wrap items-center gap-2">
                        {onsiteDuration ? (
                          <span className="rounded-full bg-primary/10 px-2 py-0.5 text-[11px] font-medium text-primary">
                            作业 {onsiteDuration}
                          </span>
                        ) : null}
                        {isOnsite && totalDuration && totalDuration !== onsiteDuration ? (
                          <span className="rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
                            全程 {totalDuration}
                          </span>
                        ) : null}
                      </span>
                    ) : null
                  }
                >
                  {timelineNodes.length > 0 ? (
                    <ol className={cn(
                      "relative space-y-3 pl-5 before:absolute before:top-2 before:bottom-2 before:left-[7px] before:w-px before:bg-border sm:grid sm:grid-cols-2 sm:gap-2 sm:space-y-0 sm:rounded-xl sm:border sm:border-border/70 sm:bg-table-header/60 sm:p-2.5 sm:pl-2.5 sm:before:hidden",
                      timelineNodes.length > 2 && "lg:grid-cols-4",
                    )}>
                      {timelineNodes.map((node, index) => (
                        <li key={node.key} className="relative flex items-baseline justify-between gap-2 sm:flex-col sm:gap-1 sm:rounded-lg sm:border sm:border-border/60 sm:bg-popover sm:px-2.5 sm:py-2">
                          <span
                            aria-hidden="true"
                            className={cn(
                              "absolute top-1.5 -left-5 flex h-3.5 w-3.5 items-center justify-center rounded-full border-2 border-background sm:hidden",
                              index === timelineNodes.length - 1 ? "bg-primary" : "bg-primary/65",
                            )}
                          />
                          <span className="flex items-center gap-1.5 text-[11px] font-medium text-muted-foreground">
                            <span className={cn("hidden h-1.5 w-1.5 rounded-full sm:inline-block", index === timelineNodes.length - 1 ? "bg-primary" : "bg-primary/60")} />
                            {node.label}
                          </span>
                          <span className="text-xs font-semibold tabular-nums leading-snug text-foreground">{node.text}</span>
                        </li>
                      ))}
                    </ol>
                  ) : null}

                  {hasReportedTimes ? (
                    <div className={cn("rounded-lg border border-border/60 bg-table-header/60 px-3 py-2.5", timelineNodes.length > 0 && "mt-3")}>
                      <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">申请人自报往返</div>
                      <DetailDrawerGrid cols={2}>
                        <DetailDrawerField label="自报出发" value={formatDateTime(order.reportedDepartureAt)} tabular />
                        <DetailDrawerField label="自报返回" value={formatDateTime(order.reportedReturnAt)} tabular />
                      </DetailDrawerGrid>
                    </div>
                  ) : null}
                </DetailDrawerSection>
              ) : null}

              {/* 区块 2：服务需求与处理记录（去套娃卡片，左紫线轻强调） */}
              {(issueText || displayWorkContent) ? (
                <DetailDrawerSection title={isOffice ? "工作内容" : "服务与处理内容"}>
                  <div className="space-y-4">
                    {issueText ? (
                      <div>
                        <div className="mb-1.5 text-xs font-medium text-muted-foreground">{issuePreviewLabel(order)}</div>
                        <div className="rounded-lg border border-border/60 border-l-2 border-l-primary/50 bg-table-header/40 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                          <MarkdownContent content={issueText} />
                        </div>
                      </div>
                    ) : null}
                    {displayWorkContent ? (
                      <div>
                        <div className="mb-1.5 text-xs font-medium text-muted-foreground">{workContentPreviewLabel(order)}</div>
                        <div className="rounded-lg border border-border/60 bg-table-header/30 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                          <MarkdownContent content={displayWorkContent} />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </DetailDrawerSection>
              ) : null}

              {/* 区块 3：设备与备件 */}
              {(hasTargetDeviceMeta || (order.installedDevices?.length ?? 0) > 0 || serviceParts) ? (
                <DetailDrawerSection title="设备与备件">
                  <div className="space-y-4">
                    {hasTargetDeviceMeta ? (
                      <div>
                        <div className="mb-2 text-xs font-medium text-muted-foreground">目标设备参数</div>
                        <DetailDrawerGrid cols={3}>
                          <DetailDrawerField label="型号 / 版本" value={order.deviceModel} />
                          <DetailDrawerField label="料号 / PN" value={order.devicePn} tabular />
                          <DetailDrawerField label="序列号 / SN" value={order.deviceSerialNo} tabular />
                          <DetailDrawerField label="设备备注" value={order.deviceRemark} fullWidth />
                        </DetailDrawerGrid>
                      </div>
                    ) : null}

                    {order.installedDevices?.length ? (
                      <div>
                        <div className="mb-2 text-xs font-medium text-muted-foreground">
                          安装设备（{order.installedDevices.length}）
                        </div>
                        <div className="divide-y divide-border/60 rounded-lg border border-border/70">
                          {order.installedDevices.map((device, index) => (
                            <div key={`${device.id || "installed"}-${index}`} className="px-3 py-2.5">
                              <div className="mb-1.5 text-sm font-medium text-foreground">
                                {compactText(device.name || device.model, `安装设备 ${index + 1}`)}
                              </div>
                              <DetailDrawerGrid cols={3}>
                                <DetailDrawerField label="型号 / 版本" value={device.model} />
                                <DetailDrawerField label="料号 / PN" value={device.pn} tabular />
                                <DetailDrawerField label="序列号 / SN" value={device.serialNo} tabular />
                                <DetailDrawerField label="备注" value={device.remark} fullWidth />
                              </DetailDrawerGrid>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}

                    {serviceParts ? (
                      <div>
                        <div className="mb-1.5 text-xs font-medium text-muted-foreground">备件与硬件部件</div>
                        <div className="rounded-lg border border-border/60 bg-table-header/30 px-3.5 py-2.5 text-sm leading-6 text-foreground">
                          <MarkdownContent content={serviceParts} />
                        </div>
                      </div>
                    ) : null}
                  </div>
                </DetailDrawerSection>
              ) : null}

              {/* 区块 4：文档与附件 */}
              <FileList title="巡检文档" files={inspectionDocuments} downloadingFileId={downloadingFileId} onDownloadFile={onDownloadFile} />
              <FileList title="附件" files={attachments} downloadingFileId={downloadingFileId} onDownloadFile={onDownloadFile} />

              {!hasMainContent && !loading && !error ? (
                <DetailDrawerSection title="服务与处理内容">
                  <div className="rounded-lg border border-dashed border-border/80 px-4 py-6 text-center text-sm text-muted-foreground">
                    暂无服务过程与附件记录
                  </div>
                </DetailDrawerSection>
              ) : null}
            </DetailDrawerMain>

            {/* 右侧属性栏：基本信息、处理结果、时间与审核 */}
            <DetailDrawerAside>
              <DetailDrawerSection title="基本信息" className="md:px-5">
                <DetailDrawerGrid cols={2}>
                  <DetailDrawerField
                    label={detailLabels.customerName || DEFAULT_DETAIL_LABELS.customerName}
                    value={order.customerName}
                    fullWidth
                  />
                  <DetailDrawerField
                    label={detailLabels.engineer || DEFAULT_DETAIL_LABELS.engineer}
                    value={engineerDisplay || (detailLabels.unnamedEngineer !== DEFAULT_DETAIL_LABELS.unnamedEngineer ? detailLabels.unnamedEngineer : "")}
                  />
                  {order.erpCalNbr ? <DetailDrawerField label="ERP报修单号" value={order.erpCalNbr} tabular /> : null}
                  <DetailDrawerField
                    label={detailLabels.contactName || DEFAULT_DETAIL_LABELS.contactName}
                    value={order.contactName}
                  />
                  {!isEmptyDetailValue(order.contactPhone) ? (
                    <DetailDrawerField
                      label="联系电话"
                      fullWidth
                      value={
                        phoneHref ? (
                          <a
                            href={phoneHref}
                            className="inline-flex min-h-[28px] items-center gap-1.5 font-medium text-primary underline-offset-4 hover:underline"
                          >
                            <Phone className="h-3.5 w-3.5 shrink-0" />
                            <span className="tabular-nums">{order.contactPhone}</span>
                          </a>
                        ) : (
                          <span className="tabular-nums">{order.contactPhone}</span>
                        )
                      }
                    />
                  ) : null}
                  <DetailDrawerField label="目标设备" value={order.deviceName} fullWidth />
                  <DetailDrawerField label="对应业务" value={order.timesheetSalesperson} />
                  <DetailDrawerField label="工时类别" value={order.timesheetCategory} />
                  {!isEmptyDetailValue(order.customerAddress) ? (
                    <DetailDrawerField
                      label="客户地址"
                      fullWidth
                      value={
                        mapHref ? (
                          <a
                            href={mapHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group inline-flex items-start gap-1.5 text-foreground transition-colors hover:text-primary"
                            title="在高德地图中打开导航"
                          >
                            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                            <span className="underline-offset-4 group-hover:underline">{order.customerAddress}</span>
                            <Navigation className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground group-hover:text-primary" />
                          </a>
                        ) : (
                          order.customerAddress
                        )
                      }
                    />
                  ) : null}
                </DetailDrawerGrid>
              </DetailDrawerSection>

              {hasResultSection ? (
                <DetailDrawerSection title={isOnsite ? "处理结果与确认" : "处理结果"} className="md:px-5">
                  <DetailDrawerGrid cols={2}>
                    <DetailDrawerField label="处理结果" value={resultText} />
                    {isOnsite ? <DetailDrawerField label="客户签名" value={customerSignatureText} /> : null}
                    {isOnsite ? <DetailDrawerField label="客户确认人" value={order.report?.customerConfirmName || order.report?.customerName} fullWidth /> : null}
                    <DetailDrawerField label="结果说明" value={order.report?.resultDescription} fullWidth />
                  </DetailDrawerGrid>
                </DetailDrawerSection>
              ) : null}

              {(hasAnyTimeMeta || order.reviewedAt || order.reviewComment) ? (
                <DetailDrawerSection title="记录时间与审核" className="md:px-5">
                  <DetailDrawerGrid cols={2}>
                    <DetailDrawerField label={isOffice ? "工作时间" : "服务时段"} value={serviceTimeDisplay} tabular fullWidth />
                    <DetailDrawerField label={isOffice ? "工作日期" : "服务日期"} value={serviceAtDisplay} tabular />
                    <DetailDrawerField label="创建时间" value={createdAtDisplay} tabular />
                    <DetailDrawerField label="结案时间" value={submittedAtDisplay} tabular />
                    <DetailDrawerField label="更新时间" value={updatedAtDisplay} tabular />
                    {(order.reviewedAt || order.reviewComment) ? (
                      <DetailDrawerField
                        label="审核信息"
                        fullWidth
                        value={[formatDateTime(order.reviewedAt), compactText(order.reviewComment)].filter((v) => !isEmptyDetailValue(v)).join(" · ")}
                      />
                    ) : null}
                  </DetailDrawerGrid>
                </DetailDrawerSection>
              ) : null}
            </DetailDrawerAside>
          </DetailDrawerSplit>
        ) : null}

        <DetailDrawerFooter>
          <Button variant="outline" className="w-full sm:w-auto" onClick={onClose}>关闭</Button>
        </DetailDrawerFooter>
      </DetailDrawerContent>
    </DetailDrawer>
  );
}
