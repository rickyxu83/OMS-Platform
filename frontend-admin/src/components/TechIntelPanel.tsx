import { useMemo, useState, type CSSProperties } from "react";
import { api } from "@/services/api";
import { toast } from "sonner";
import {
  AlertTriangle,
  ArrowDown,
  ArrowRight,
  ArrowUp,
  ArrowUpDown,
  Ban,
  Building2,
  Check,
  ChevronDown,
  ExternalLink,
  Flame,
  HardDrive,
  Layers,
  Plus,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  ShieldCheck,
  Sparkles,
  Wrench,
} from "lucide-react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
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
import { EmptyState } from "@/components/EmptyState";
import { Skeleton } from "@/components/Skeleton";
import { formatDate, formatDateTime } from "@/lib/format";

export interface TechIntelAffectedCustomer {
  customerId: number;
  customerName: string;
  deviceCount: number;
  models: string[];
  matchType?: "model" | "vendor" | "vendor_ref" | "order" | "order_unverified_version";
}

export interface TechIntelCatalogModel {
  brand: string;
  model: string;
  category: string;
  exact?: boolean;
}

export interface TechIntelItem {
  id: number;
  dedupKey: string;
  cveId: string | null;
  intelType: "vulnerability" | "advisory" | "release";
  vendor: string;
  vendorKey: string;
  category: "hardware" | "virtualization" | "os" | "backup" | "software";
  categoryLabel: string;
  title: string;
  summary: string | null;
  cvssScore: number | null;
  severity: "critical" | "high" | "medium" | "low" | "info";
  severityLabel: string;
  isKev: boolean;
  affectedModels: string[];
  fixedVersions: string | null;
  vendorUrl: string | null;
  source: string;
  sourceName: string;
  matchedCatalogModels: TechIntelCatalogModel[];
  affectedCustomers: TechIntelAffectedCustomer[];
  relatedVendorCustomers?: TechIntelAffectedCustomer[];
  affectedCustomerCount: number;
  matchScope: "customer_model" | "customer_vendor" | "catalog" | "order_software" | "software_product";
  impactLevel?: "confirmed_hardware" | "possible_software" | "software_baseline" | "catalog_watch";
  versionUnverified?: boolean;
  matchedKeywords: string[];
  publishedAt: string | null;
  fetchedAt: string | null;
}

export interface TechIntelSummary {
  total: number;
  criticalCount: number;
  highCount: number;
  kevCount: number;
  affectedItemCount: number;
  possibleAffectedItemCount?: number;
  softwareProductItemCount?: number;
  subscriptionCount: number;
  autoDiscoveredCount: number;
  pendingReviewCount?: number;
  lastFetchedAt: string | null;
}

export interface TechIntelSubscription {
  id: number;
  keyword: string;
  displayName: string;
  category: string;
  categoryLabel: string;
  source: "builtin" | "catalog" | "device" | "order" | "manual";
  reviewStatus: "confirmed" | "pending" | "blocked";
  enabled: boolean;
  aliases: string[];
  matchCount: number;
  sampleContext: string;
  lastSeenAt: string | null;
}

export function isEngineerIntelRole(role?: string | null) {
  return role === "engineer" || role === "engineering_supervisor";
}

const SEVERITY_STYLE: Record<
  TechIntelItem["severity"],
  { pill: string; border: string; label: string }
> = {
  critical: {
    pill: "bg-red-100 text-red-700 border border-red-200/80",
    border: "border-l-2 border-l-red-500",
    label: "严重",
  },
  high: {
    pill: "bg-orange-100 text-orange-700 border border-orange-200/80",
    border: "border-l-2 border-l-orange-500",
    label: "高危",
  },
  medium: {
    pill: "bg-amber-100 text-amber-800 border border-amber-200/80",
    border: "border-l-2 border-l-amber-400",
    label: "中危",
  },
  low: {
    pill: "bg-sky-100 text-sky-700 border border-sky-200/80",
    border: "",
    label: "低危",
  },
  info: {
    pill: "bg-muted text-muted-foreground border border-border",
    border: "",
    label: "公告",
  },
};

function severityBadgeText(item: TechIntelItem) {
  const base = SEVERITY_STYLE[item.severity]?.label || item.severityLabel || "公告";
  return item.cvssScore != null ? `${base} ${item.cvssScore.toFixed(1)}` : base;
}

function matchTypeLabel(matchType?: string) {
  if (matchType === "model") return "在用型号精确命中";
  if (matchType === "order_unverified_version" || matchType === "order") return "历史工单涉及 · 待确认版本";
  return "同厂商其他产品";
}

function isPossibleSoftwareImpact(item: TechIntelItem) {
  return item.impactLevel === "possible_software" || item.matchScope === "order_software";
}

function isSoftwareBaselineImpact(item: TechIntelItem) {
  return item.impactLevel === "software_baseline" || item.matchScope === "software_product";
}

interface TechIntelMarqueeProps {
  items: TechIntelItem[];
  summary: TechIntelSummary | null;
  onSelect: (item: TechIntelItem) => void;
  onScrollToList: () => void;
  canSwitchFeed?: boolean;
  onSwitchToNews?: () => void;
}

export function TechIntelMarquee({
  items,
  summary,
  onSelect,
  onScrollToList,
  canSwitchFeed,
  onSwitchToNews,
}: TechIntelMarqueeProps) {
  if (!items.length) return null;
  const hasCritical = (summary?.criticalCount || 0) > 0 || items.some((i) => i.severity === "critical");
  // 跑马灯优先展示前 18 条（已按严重/KEV/受影响客户置顶排序）
  const trackItems = items.slice(0, 18);

  return (
    <div className="news-marquee flex h-9 items-center gap-1.5 rounded-xl border border-border/80 bg-card px-2 shadow-xs sm:h-10 sm:gap-2 sm:px-3">
      <span
        className={`inline-flex shrink-0 items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium sm:gap-1.5 sm:px-2 sm:py-1 sm:text-xs ${
          hasCritical ? "bg-red-100 text-red-700" : "bg-primary-soft text-primary"
        }`}
      >
        <ShieldAlert className="h-3 w-3 sm:h-3.5 sm:w-3.5" aria-hidden="true" />
        <span className="hidden sm:inline">漏洞情报</span>
        <span className="sm:hidden">情报</span>
      </span>
      <span className="h-3.5 w-px shrink-0 bg-border sm:h-4" aria-hidden="true" />
      <div className="news-marquee-mask flex min-w-0 flex-1 items-center overflow-hidden">
        <div
          className="news-marquee-track flex shrink-0 items-center whitespace-nowrap"
          style={{ "--marquee-duration": `${Math.max(55, trackItems.length * 14)}s` } as CSSProperties}
        >
          {[...trackItems, ...trackItems].map((item, index) => {
            const sev = SEVERITY_STYLE[item.severity] || SEVERITY_STYLE.info;
            return (
              <span key={`${item.id}-${index}`} className="inline-flex shrink-0 items-center">
                <button
                  type="button"
                  onClick={() => onSelect(item)}
                  className="group inline-flex shrink-0 items-center gap-1.5 rounded px-1.5 py-0.5 text-xs transition-colors hover:bg-muted/60"
                  title={item.title}
                >
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${sev.pill}`}>
                    {severityBadgeText(item)}
                  </span>
                  {item.isKev ? (
                    <span className="rounded bg-red-600 px-1 py-0.5 text-[10px] font-bold text-white">
                      KEV
                    </span>
                  ) : null}
                  <span className="rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground/85">
                    {item.vendor}
                  </span>
                  <span className="max-w-[180px] truncate text-foreground transition-colors group-hover:text-primary sm:max-w-[340px]">
                    {item.title}
                  </span>
                  {item.affectedCustomerCount > 0 ? (
                    isPossibleSoftwareImpact(item) ? (
                      <span className="rounded bg-violet-100/90 px-1.5 py-0.5 text-[10px] font-semibold text-violet-800">
                        可能影响 {item.affectedCustomerCount} 客户·待确认版本
                      </span>
                    ) : (
                      <span className="rounded bg-amber-100/90 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                        影响 {item.affectedCustomerCount} 客户
                      </span>
                    )
                  ) : isSoftwareBaselineImpact(item) ? (
                    <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                      待确认版本
                    </span>
                  ) : null}
                  {item.publishedAt ? (
                    <span className="tabular-nums text-muted-foreground">{formatDate(item.publishedAt)}</span>
                  ) : null}
                </button>
                <span className="mx-3 select-none text-border" aria-hidden="true">·</span>
              </span>
            );
          })}
        </div>
      </div>
      {canSwitchFeed && onSwitchToNews ? (
        <button
          type="button"
          onClick={onSwitchToNews}
          className="hidden shrink-0 items-center rounded-md border border-border/80 bg-muted/50 px-2 py-1 text-[11px] font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-primary md:inline-flex"
          title="切换到销售/非工程师视角的客户动态"
        >
          切客户动态
        </button>
      ) : null}
      <button
        type="button"
        onClick={onScrollToList}
        className="inline-flex shrink-0 items-center gap-0.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-primary sm:px-2"
        title="跳转到下方产品与漏洞情报列表"
      >
        <span className="hidden sm:inline">查看全部</span>
        <span className="sm:hidden">全部</span>
        <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}

export type TechIntelPreset = "latest" | "severity" | "mine";
export type TechIntelSortBy = "publishedAt" | "severity" | "cvss" | "affectedCustomers";
export type TechIntelSortDir = "asc" | "desc";

export interface TechIntelSortPrefs {
  preset: TechIntelPreset;
  sortBy: TechIntelSortBy;
  sortDir: TechIntelSortDir;
}

export const TECH_INTEL_PREFS_STORAGE_KEY = "oms-platform-admin-tech-intel-prefs";
export const DEFAULT_TECH_INTEL_PREFS: TechIntelSortPrefs = {
  preset: "latest",
  sortBy: "publishedAt",
  sortDir: "desc",
};

export function readTechIntelPrefs(): TechIntelSortPrefs {
  if (typeof window === "undefined") return DEFAULT_TECH_INTEL_PREFS;
  try {
    const raw = window.localStorage.getItem(TECH_INTEL_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_TECH_INTEL_PREFS;
    const parsed = JSON.parse(raw);
    const preset: TechIntelPreset = ["latest", "severity", "mine"].includes(parsed?.preset)
      ? parsed.preset
      : DEFAULT_TECH_INTEL_PREFS.preset;
    const sortBy: TechIntelSortBy = ["publishedAt", "severity", "cvss", "affectedCustomers"].includes(parsed?.sortBy)
      ? parsed.sortBy
      : DEFAULT_TECH_INTEL_PREFS.sortBy;
    const sortDir: TechIntelSortDir = parsed?.sortDir === "asc" || parsed?.sortDir === "desc"
      ? parsed.sortDir
      : DEFAULT_TECH_INTEL_PREFS.sortDir;
    return { preset, sortBy, sortDir };
  } catch {
    return DEFAULT_TECH_INTEL_PREFS;
  }
}

export function saveTechIntelPrefs(prefs: TechIntelSortPrefs) {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.setItem(TECH_INTEL_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  } catch {
    // 隐私模式下忽略存储异常
  }
}

export function buildTechIntelQueryParams(
  prefs: TechIntelSortPrefs,
  extra: Record<string, string | number | boolean | undefined> = {},
) {
  const qs = new URLSearchParams();
  qs.set("sortBy", prefs.sortBy);
  qs.set("sortDir", prefs.sortDir);
  if (prefs.preset === "mine") {
    qs.set("onlyAffected", "1");
  }
  qs.set("preset", prefs.preset);
  for (const [k, v] of Object.entries(extra)) {
    if (v === undefined || v === "" || v === false) continue;
    qs.set(k, String(v));
  }
  return qs.toString();
}

export function nextSortPrefsForColumn(
  current: TechIntelSortPrefs,
  column: TechIntelSortBy,
): TechIntelSortPrefs {
  const nextDir: TechIntelSortDir = current.sortBy === column
    ? (current.sortDir === "desc" ? "asc" : "desc")
    : "desc";
  const nextPreset: TechIntelPreset = current.preset === "mine"
    ? "mine"
    : (column === "severity" && nextDir === "desc" ? "severity" : "latest");
  return { preset: nextPreset, sortBy: column, sortDir: nextDir };
}

export function nextPrefsForPreset(preset: TechIntelPreset): TechIntelSortPrefs {
  if (preset === "severity") return { preset: "severity", sortBy: "severity", sortDir: "desc" };
  if (preset === "mine") return { preset: "mine", sortBy: "affectedCustomers", sortDir: "desc" };
  return { preset: "latest", sortBy: "publishedAt", sortDir: "desc" };
}

const SORT_COLUMNS: Array<{ key: TechIntelSortBy; label: string }> = [
  { key: "publishedAt", label: "发布时间" },
  { key: "severity", label: "严重度" },
  { key: "cvss", label: "CVSS" },
  { key: "affectedCustomers", label: "受影响客户数" },
];

export function TechIntelPresetButtons({
  preset,
  onChange,
}: {
  preset: TechIntelPreset;
  onChange: (next: TechIntelPreset) => void;
}) {
  const options: Array<{ key: TechIntelPreset; label: string; title: string }> = [
    { key: "latest", label: "最新", title: "按发布时间倒序展示最新通告与 CVE" },
    { key: "severity", label: "最严重", title: "按严重度、KEV 在野利用、CVSS 置顶" },
    { key: "mine", label: "与我相关", title: "仅显示匹配客户设备或历史工单基线的情报" },
  ];
  return (
    <div className="inline-flex items-center rounded-lg border border-border/80 bg-muted/40 p-0.5" role="group" aria-label="情报预设视图">
      {options.map((opt) => {
        const active = preset === opt.key;
        return (
          <button
            key={opt.key}
            type="button"
            data-testid={`intel-preset-${opt.key}`}
            aria-pressed={active}
            title={opt.title}
            onClick={() => onChange(opt.key)}
            className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
              active
                ? "bg-card text-primary shadow-xs ring-1 ring-border/60"
                : "text-muted-foreground hover:text-foreground"
            }`}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

export function TechIntelSortHeader({
  sortBy,
  sortDir,
  onSort,
}: {
  sortBy: TechIntelSortBy;
  sortDir: TechIntelSortDir;
  onSort: (col: TechIntelSortBy) => void;
}) {
  return (
    <div
      className="mb-2 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-table-header px-2.5 py-1.5 text-xs text-muted-foreground"
      role="row"
      aria-label="情报排序表头"
    >
      <span className="hidden font-medium text-foreground/80 sm:inline">情报标题 / 厂商</span>
      <div className="flex flex-wrap items-center gap-1 sm:gap-2">
        {SORT_COLUMNS.map((col) => {
          const active = sortBy === col.key;
          const Icon = !active ? ArrowUpDown : (sortDir === "asc" ? ArrowUp : ArrowDown);
          return (
            <button
              key={col.key}
              type="button"
              data-testid={`intel-sort-${col.key}`}
              aria-sort={active ? (sortDir === "asc" ? "ascending" : "descending") : "none"}
              onClick={() => onSort(col.key)}
              className={`inline-flex min-h-[30px] items-center gap-1 rounded-md px-2 py-1 text-xs font-medium transition-colors whitespace-nowrap ${
                active
                  ? "bg-primary-soft text-primary"
                  : "hover:bg-accent hover:text-foreground"
              }`}
            >
              <span>{col.label}</span>
              <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? "text-primary" : "opacity-55"}`} aria-hidden="true" />
            </button>
          );
        })}
      </div>
    </div>
  );
}

type IntelFilterTab = "all" | "affected" | "critical_high" | "hardware" | "software";

interface TechIntelCardProps {
  items: TechIntelItem[];
  summary: TechIntelSummary | null;
  loading: boolean;
  refreshing: boolean;
  isCompactViewport: boolean;
  canRefresh: boolean;
  canSwitchFeed?: boolean;
  preset: TechIntelPreset;
  sortBy: TechIntelSortBy;
  sortDir: TechIntelSortDir;
  onPresetChange: (preset: TechIntelPreset) => void;
  onSortChange: (col: TechIntelSortBy) => void;
  onViewAll?: () => void;
  onSelect: (item: TechIntelItem) => void;
  onRefresh: () => void;
  onOpenSubscriptions: () => void;
  onSwitchToNews?: () => void;
}

export function TechIntelCard({
  items,
  summary,
  loading,
  refreshing,
  isCompactViewport,
  canRefresh,
  canSwitchFeed,
  preset,
  sortBy,
  sortDir,
  onPresetChange,
  onSortChange,
  onViewAll,
  onSelect,
  onRefresh,
  onOpenSubscriptions,
  onSwitchToNews,
}: TechIntelCardProps) {
  const [filter, setFilter] = useState<IntelFilterTab>("all");
  const [expanded, setExpanded] = useState(false);

  const filteredItems = useMemo(() => {
    if (filter === "affected") return items.filter((i) => i.affectedCustomerCount > 0);
    if (filter === "critical_high") return items.filter((i) => i.severity === "critical" || i.severity === "high");
    if (filter === "hardware") return items.filter((i) => i.category === "hardware");
    if (filter === "software") return items.filter((i) => i.category !== "hardware");
    return items;
  }, [items, filter]);

  const visibleItems = isCompactViewport && !expanded ? filteredItems.slice(0, 5) : filteredItems;
  const hiddenCount = filteredItems.length - visibleItems.length;

  const filterTabs: Array<{ key: IntelFilterTab; label: string; count: number }> = [
    { key: "all", label: "全部", count: items.length },
    { key: "affected", label: "影响客户", count: items.filter((i) => i.affectedCustomerCount > 0).length },
    { key: "critical_high", label: "严重 / 高危", count: items.filter((i) => i.severity === "critical" || i.severity === "high").length },
    { key: "hardware", label: "硬件厂商", count: items.filter((i) => i.category === "hardware").length },
    { key: "software", label: "虚拟化 / OS / 备份", count: items.filter((i) => i.category !== "hardware").length },
  ];

  return (
    <Card className="gap-3 sm:gap-5">
      <CardHeader className="px-3.5 pb-0 pt-3.5 sm:px-6 sm:pb-2 sm:pt-6">
        <div className="flex flex-wrap items-start justify-between gap-2.5">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <CardTitle className="flex items-center gap-1.5 text-base sm:text-lg">
                <ShieldAlert className="h-4 w-4 text-primary sm:h-5 sm:w-5" aria-hidden="true" />
                产品与漏洞情报
              </CardTitle>
              {summary && summary.criticalCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 text-[11px] font-semibold text-red-700 tabular-nums">
                  <Flame className="h-3 w-3" aria-hidden="true" />
                  严重 {summary.criticalCount}
                </span>
              ) : null}
              {summary && summary.affectedItemCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-semibold text-amber-800 tabular-nums">
                  <Building2 className="h-3 w-3" aria-hidden="true" />
                  硬件精确命中 {summary.affectedItemCount} 条
                </span>
              ) : null}
              {summary && (summary.possibleAffectedItemCount || 0) > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-semibold text-violet-800 tabular-nums">
                  软件待确认 {summary.possibleAffectedItemCount} 条
                </span>
              ) : null}
            </div>
            <CardDescription className="mt-1 text-xs sm:text-sm">
              基于设备型号库、客户在用设备及历史工单动态订阅匹配，默认按最新发布倒序
              {summary?.lastFetchedAt ? ` · 最近同步 ${formatDateTime(summary.lastFetchedAt)}` : ""}
            </CardDescription>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            {canSwitchFeed && onSwitchToNews ? (
              <Button variant="outline" size="sm" className="h-8 text-xs" onClick={onSwitchToNews}>
                切至客户动态
              </Button>
            ) : null}
            <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={onOpenSubscriptions}>
              <Layers className="h-3.5 w-3.5" aria-hidden="true" />
              监控范围
              {summary?.subscriptionCount ? (
                <span className="rounded bg-muted px-1 py-0.2 text-[10px] tabular-nums">
                  {summary.subscriptionCount}
                </span>
              ) : null}
              {summary?.pendingReviewCount ? (
                <span className="rounded bg-amber-100 px-1.5 py-0.2 text-[10px] font-semibold text-amber-800 tabular-nums">
                  待确认 {summary.pendingReviewCount}
                </span>
              ) : null}
            </Button>
            {canRefresh ? (
              <Button variant="outline" size="sm" className="h-8 gap-1.5 text-xs" onClick={onRefresh} disabled={refreshing}>
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
                {refreshing ? "抓取中…" : "立即同步"}
              </Button>
            ) : null}
            {onViewAll ? (
              <Button
                variant="outline"
                size="sm"
                data-testid="intel-view-all-btn"
                className="h-8 gap-1 text-xs font-medium text-primary hover:bg-primary-soft hover:text-primary"
                onClick={onViewAll}
              >
                查看全部{summary?.total ? `（${summary.total}）` : ""}
                <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>

        {/* 预设切换 + 快捷筛选栏 */}
        <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
          <TechIntelPresetButtons preset={preset} onChange={onPresetChange} />
          <div className="flex flex-wrap items-center gap-1.5">
            {filterTabs.map((tab) => {
              const active = filter === tab.key;
              return (
                <button
                  key={tab.key}
                  type="button"
                  onClick={() => setFilter(tab.key)}
                  className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                    active
                      ? "bg-primary text-primary-foreground"
                      : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                  }`}
                >
                  <span>{tab.label}</span>
                  <span className={`text-[10px] tabular-nums ${active ? "opacity-90" : "opacity-70"}`}>
                    {tab.count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </CardHeader>

      <CardContent className="px-3 pb-3 [&:last-child]:pb-3 sm:px-6 sm:pb-4 sm:[&:last-child]:pb-4">
        <TechIntelSortHeader sortBy={sortBy} sortDir={sortDir} onSort={onSortChange} />
        {loading && !items.length ? (
          <div className="space-y-2">
            <Skeleton className="h-16 w-full rounded-lg" />
            <Skeleton className="h-16 w-full rounded-lg" />
            <Skeleton className="h-16 w-full rounded-lg" />
          </div>
        ) : visibleItems.length === 0 ? (
          <EmptyState
            title="当前筛选下暂无命中的产品或漏洞情报"
            description="系统每日 07:30 与 15:30 自动同步厂商安全通告与 CVE，仅推送命中我方型号库、在用设备或工单订阅的情报。"
          />
        ) : (
          <div className="space-y-2 sm:max-h-[380px] sm:space-y-2.5 sm:overflow-y-auto sm:pr-1">
            {visibleItems.map((item) => {
              const sev = SEVERITY_STYLE[item.severity] || SEVERITY_STYLE.info;
              const topCustomers = item.affectedCustomers.slice(0, 3).map((c) => c.customerName).join("、");
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => onSelect(item)}
                  className={`flex w-full items-start gap-2.5 rounded-lg border bg-popover px-2.5 py-2 text-left text-sm transition-colors hover:border-primary/40 hover:bg-accent/30 sm:gap-3 sm:px-3.5 sm:py-2.5 ${sev.border}`}
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 sm:gap-2">
                      <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${sev.pill}`}>
                        {severityBadgeText(item)}
                      </span>
                      {item.isKev ? (
                        <span className="shrink-0 rounded bg-red-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                          在野利用 KEV
                        </span>
                      ) : null}
                      <span className="shrink-0 rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-foreground/85">
                        {item.vendor}
                      </span>
                      <span className="shrink-0 rounded bg-muted/70 px-1.5 py-0.5 text-[10px] text-muted-foreground">
                        {item.categoryLabel}
                      </span>
                      {item.affectedCustomerCount > 0 ? (
                        isPossibleSoftwareImpact(item) ? (
                          <span
                            className="max-w-[260px] truncate rounded bg-violet-100/90 px-1.5 py-0.5 text-[10px] font-semibold text-violet-900 sm:max-w-[380px]"
                            title={`可能受影响（待确认版本）：${item.affectedCustomers.map((c) => c.customerName).join("、")}`}
                          >
                            可能影响 {item.affectedCustomerCount} 客户（待确认版本）：{topCustomers}
                            {item.affectedCustomerCount > 3 ? " 等" : ""}
                          </span>
                        ) : (
                          <span
                            className="max-w-[240px] truncate rounded bg-amber-100/90 px-1.5 py-0.5 text-[10px] font-semibold text-amber-900 sm:max-w-[360px]"
                            title={item.affectedCustomers.map((c) => c.customerName).join("、")}
                          >
                            影响 {item.affectedCustomerCount} 客户：{topCustomers}
                            {item.affectedCustomerCount > 3 ? " 等" : ""}
                          </span>
                        )
                      ) : isSoftwareBaselineImpact(item) ? (
                        <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                          产品级订阅 · 待确认版本
                        </span>
                      ) : null}
                      <span className="ml-auto shrink-0 text-[11px] text-muted-foreground sm:text-xs">
                        {item.sourceName}
                        {item.publishedAt ? ` · ${formatDate(item.publishedAt)}` : ""}
                      </span>
                    </div>

                    <div className="mt-1 line-clamp-2 text-[13px] font-medium leading-snug text-foreground sm:truncate sm:text-sm">
                      {item.title}
                    </div>
                    {item.summary ? (
                      <div className="mt-0.5 line-clamp-2 text-xs text-muted-foreground">
                        {item.summary}
                      </div>
                    ) : null}
                  </div>
                </button>
              );
            })}
          </div>
        )}

        {isCompactViewport && filteredItems.length > 5 ? (
          <button
            type="button"
            data-testid="tech-intel-expand-btn"
            onClick={() => setExpanded((prev) => !prev)}
            className="mt-2.5 flex min-h-[44px] w-full items-center justify-center gap-1 rounded-lg border border-border/80 bg-muted/40 py-2.5 text-xs font-medium text-muted-foreground transition-colors active:bg-muted"
          >
            {expanded ? "收起情报" : `展开其余 ${hiddenCount} 条情报`}
            <ChevronDown className={`h-3.5 w-3.5 transition-transform ${expanded ? "rotate-180" : ""}`} />
          </button>
        ) : null}
      </CardContent>
    </Card>
  );
}

interface TechIntelDetailDrawerProps {
  item: TechIntelItem | null;
  onClose: () => void;
}

export function TechIntelDetailDrawer({ item, onClose }: TechIntelDetailDrawerProps) {
  const sev = item ? (SEVERITY_STYLE[item.severity] || SEVERITY_STYLE.info) : SEVERITY_STYLE.info;
  const [feedbackBusy, setFeedbackBusy] = useState(false);

  // 单条误报反馈（2026-12-17 佬拍板）：工程师在情报详情页点「误报/不适用」，沉淀排除词表
  const handleFeedback = async (action: "false_positive" | "not_applicable") => {
    if (!item) return;
    setFeedbackBusy(true);
    try {
      await api.post(`/tech-intel/${item.id}/feedback`, { action });
      toast.success(action === "false_positive" ? "已标记误报" : "已标记不适用");
      onClose();
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "反馈失败");
    } finally {
      setFeedbackBusy(false);
    }
  };

  return (
    <DetailDrawer open={Boolean(item)} onOpenChange={(open) => !open && onClose()}>
      <DetailDrawerContent size="md">
        <DetailDrawerHeader>
          <div className="flex flex-wrap items-center gap-1.5">
            {item ? (
              <>
                <span className={`rounded px-2 py-0.5 text-xs font-semibold tabular-nums ${sev.pill}`}>
                  {severityBadgeText(item)}
                </span>
                {item.isKev ? (
                  <span className="rounded bg-red-600 px-2 py-0.5 text-xs font-bold text-white">
                    CISA KEV 在野利用
                  </span>
                ) : null}
                <span className="rounded bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
                  {item.vendor}
                </span>
                <span className="rounded bg-muted/70 px-2 py-0.5 text-xs text-muted-foreground">
                  {item.categoryLabel}
                </span>
                {item.cveId ? (
                  <span className="font-mono text-xs text-muted-foreground">{item.cveId}</span>
                ) : null}
              </>
            ) : null}
          </div>
          <DetailDrawerTitle className="mt-1.5 text-base leading-snug sm:text-lg">
            {item?.title || "情报详情"}
          </DetailDrawerTitle>
          <DetailDrawerDescription>
            {item?.sourceName || "安全通告"}
            {item?.publishedAt ? ` · 发布于 ${formatDateTime(item.publishedAt)}` : ""}
          </DetailDrawerDescription>
        </DetailDrawerHeader>

        <DetailDrawerBody>
          {item ? (
            <>
              {/* 客户影响判定：硬件在用型号精确命中 vs 软件工单可能受影响（待确认版本）严格分层区分 */}
              {item.affectedCustomers.length > 0 ? (
                isPossibleSoftwareImpact(item) ? (
                  <DetailDrawerSection
                    title={`可能受影响 · 待确认版本（${item.affectedCustomers.length} 家）`}
                    extra={
                      <span className="inline-flex items-center gap-1 rounded-full bg-violet-100 px-2 py-0.5 text-[11px] font-medium text-violet-900">
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        需核对实际版本
                      </span>
                    }
                  >
                    <p className="mb-2 text-xs text-muted-foreground">
                      以下客户历史工单提及该软件产品，但工单未登记具体小版本号，请结合现场/远程巡检核对实际运行版本是否在受影响范围内（不与硬件型号精确命中混同）：
                    </p>
                    <div className="space-y-2">
                      {item.affectedCustomers.map((customer) => (
                        <div
                          key={`${customer.customerId}-${customer.matchType || "s"}`}
                          className="rounded-lg border border-violet-200/80 bg-violet-50/40 px-3 py-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                              <Building2 className="h-3.5 w-3.5 text-violet-700" aria-hidden="true" />
                              {customer.customerName}
                            </span>
                            <span className="rounded bg-violet-100 px-1.5 py-0.5 text-xs font-medium text-violet-900">
                              {matchTypeLabel(customer.matchType)}
                            </span>
                          </div>
                          {customer.models.length > 0 ? (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {customer.models.map((model) => (
                                <span
                                  key={model}
                                  className="inline-flex items-center gap-1 rounded border border-border/70 bg-popover px-2 py-0.5 text-xs text-foreground/90"
                                >
                                  <HardDrive className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                                  {model}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </DetailDrawerSection>
                ) : (
                  <DetailDrawerSection
                    title={`受影响客户（${item.affectedCustomers.length} 家 · 在用型号精确命中）`}
                    extra={
                      <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-900">
                        <AlertTriangle className="h-3 w-3" aria-hidden="true" />
                        请优先核查
                      </span>
                    }
                  >
                    <div className="space-y-2">
                      {item.affectedCustomers.map((customer) => (
                        <div
                          key={`${customer.customerId}-${customer.matchType || "v"}`}
                          className="rounded-lg border border-amber-200/80 bg-amber-50/40 px-3 py-2.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="flex items-center gap-1.5 text-sm font-semibold text-foreground">
                              <Building2 className="h-3.5 w-3.5 text-amber-700" aria-hidden="true" />
                              {customer.customerName}
                            </span>
                            <span className="inline-flex items-center gap-1.5 text-xs">
                              <span className="rounded bg-amber-100 px-1.5 py-0.5 font-medium text-amber-900">
                                {matchTypeLabel(customer.matchType)}
                              </span>
                              {customer.deviceCount > 0 ? (
                                <span className="tabular-nums text-muted-foreground">
                                  在用 {customer.deviceCount} 台
                                </span>
                              ) : null}
                            </span>
                          </div>
                          {customer.models.length > 0 ? (
                            <div className="mt-1.5 flex flex-wrap gap-1.5">
                              {customer.models.map((model) => (
                                <span
                                  key={model}
                                  className="inline-flex items-center gap-1 rounded border border-border/70 bg-popover px-2 py-0.5 text-xs text-foreground/90"
                                >
                                  <HardDrive className="h-3 w-3 text-muted-foreground" aria-hidden="true" />
                                  {model}
                                </span>
                              ))}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </DetailDrawerSection>
                )
              ) : isSoftwareBaselineImpact(item) ? (
                <DetailDrawerSection title="产品级订阅命中 · 待确认版本">
                  <div className="flex items-start gap-2 rounded-lg border border-indigo-200/80 bg-indigo-50/40 px-3 py-2.5 text-xs text-indigo-950">
                    <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-indigo-600" aria-hidden="true" />
                    <span>
                      本条通过软件基线产品订阅（{item.vendor}）命中推送；近期工单未检索到明确客户版本记录，请按所负责客户环境核对是否使用该产品及具体版本号。
                    </span>
                  </div>
                </DetailDrawerSection>
              ) : (
                <DetailDrawerSection title="客户排查状态">
                  <div className="flex items-center gap-2 rounded-lg border border-border/70 bg-muted/30 px-3 py-2.5 text-xs text-muted-foreground">
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600" aria-hidden="true" />
                    <span>
                      当前客户在用设备及软件基线未精确命中本公告受影响产品（不列入受影响客户）。
                    </span>
                  </div>
                </DetailDrawerSection>
              )}

              {/* 同厂商其他产品弱参考：与「受影响客户」完全区分层级与文案 */}
              {item.relatedVendorCustomers && item.relatedVendorCustomers.length > 0 ? (
                <DetailDrawerSection
                  title={`同厂商其他产品在用参考（${item.relatedVendorCustomers.length} 家，非本漏洞受影响产品）`}
                >
                  <p className="mb-2 text-xs text-muted-foreground">
                    以下客户在用 {item.vendor} 其他产品线设备，与本公告产品不同，不计入受影响客户，仅作巡检核对参考：
                  </p>
                  <div className="flex flex-wrap gap-1.5">
                    {item.relatedVendorCustomers.map((customer) => (
                      <span
                        key={`ref-${customer.customerId}`}
                        className="inline-flex items-center gap-1 rounded-md border border-border/70 bg-muted/40 px-2 py-1 text-xs text-muted-foreground"
                        title={customer.models.join("、")}
                      >
                        <span className="font-medium text-foreground/80">{customer.customerName}</span>
                        <span>（{customer.models.slice(0, 2).join(" / ")}{customer.models.length > 2 ? " 等" : ""}）</span>
                      </span>
                    ))}
                  </div>
                </DetailDrawerSection>
              ) : null}

              {/* 受影响型号 / 版本范围 */}
              {(item.affectedModels.length > 0 || item.matchedCatalogModels.length > 0) ? (
                <DetailDrawerSection title="受影响型号与版本范围">
                  {item.affectedModels.length > 0 ? (
                    <div className="flex flex-wrap gap-1.5">
                      {item.affectedModels.map((model) => (
                        <span
                          key={model}
                          className="rounded-md border border-border/80 bg-muted/50 px-2 py-1 font-mono text-xs text-foreground"
                        >
                          {model}
                        </span>
                      ))}
                    </div>
                  ) : null}
                  {item.matchedCatalogModels.length > 0 ? (
                    <div className="mt-3">
                      <div className="mb-1.5 text-xs font-medium text-muted-foreground">匹配到的型号库条目</div>
                      <div className="flex flex-wrap gap-1.5">
                        {item.matchedCatalogModels.map((cm) => (
                          <span
                            key={`${cm.brand}-${cm.model}`}
                            className="rounded-md bg-primary-soft px-2 py-0.5 text-xs font-medium text-primary"
                          >
                            {cm.brand} {cm.model}
                          </span>
                        ))}
                      </div>
                    </div>
                  ) : null}
                </DetailDrawerSection>
              ) : null}

              {/* 修复版本与处置建议 */}
              <DetailDrawerSection title="修复版本与处置建议">
                <div className="rounded-lg border border-emerald-200/80 bg-emerald-50/40 px-3.5 py-2.5 text-sm leading-relaxed text-foreground">
                  {item.fixedVersions || "请打开下方官方安全通告，按厂商发布的最新固件或安全补丁版本进行升级修复。"}
                </div>
                {item.summary ? (
                  <p className="mt-3 text-sm leading-relaxed text-muted-foreground whitespace-pre-wrap">
                    {item.summary}
                  </p>
                ) : null}
              </DetailDrawerSection>

              {/* 元数据 */}
              <DetailDrawerSection title="情报详情">
                <DetailDrawerGrid cols={2}>
                  <DetailDrawerField label="CVE 编号" value={item.cveId} tabular />
                  <DetailDrawerField
                    label="CVSS 评分"
                    value={item.cvssScore != null ? `${item.cvssScore.toFixed(1)}（${sev.label}）` : sev.label}
                    tabular
                  />
                  <DetailDrawerField label="归属厂商 / 产品" value={item.vendor} />
                  <DetailDrawerField label="分类" value={item.categoryLabel} />
                  <DetailDrawerField label="数据来源" value={item.sourceName} />
                  <DetailDrawerField label="发布时间" value={formatDateTime(item.publishedAt || undefined)} tabular />
                  <DetailDrawerField
                    label="命中关键词"
                    value={item.matchedKeywords.join("、")}
                    fullWidth
                  />
                </DetailDrawerGrid>
              </DetailDrawerSection>
            </>
          ) : null}
        </DetailDrawerBody>

        <DetailDrawerFooter>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
          {item?.id ? (
            <>
              <Button variant="ghost" size="sm" className="text-rose-600 hover:bg-rose-50" disabled={feedbackBusy} onClick={() => handleFeedback("false_positive")}>
                误报
              </Button>
              <Button variant="ghost" size="sm" className="text-amber-600 hover:bg-amber-50" disabled={feedbackBusy} onClick={() => handleFeedback("not_applicable")}>
                不适用
              </Button>
            </>
          ) : null}
          {item?.vendorUrl ? (
            <Button
              onClick={() => window.open(item.vendorUrl!, "_blank", "noopener,noreferrer")}
              className="gap-1.5"
            >
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
              前往厂商安全公告
            </Button>
          ) : null}
        </DetailDrawerFooter>
      </DetailDrawerContent>
    </DetailDrawer>
  );
}

interface TechIntelSubscriptionsDrawerProps {
  open: boolean;
  onClose: () => void;
  subscriptions: TechIntelSubscription[];
  sourceHealth?: Array<{ sourceKey: string; sourceName: string; lastRunAt: string; errorCount: number; totalFetched: number; runCount: number; status: "green" | "yellow" | "red" }>;
  loading: boolean;
  canManage?: boolean;
  onReview?: (id: number, action: "confirm" | "block" | "enable") => Promise<void>;
  onAdd?: (payload: { displayName: string; category: string }) => Promise<void>;
}

export function TechIntelSubscriptionsDrawer({
  open,
  onClose,
  subscriptions,
  sourceHealth = [],
  loading,
  canManage = false,
  onReview,
  onAdd,
}: TechIntelSubscriptionsDrawerProps) {
  const [newName, setNewName] = useState("");
  const [newCategory, setNewCategory] = useState("software");
  const [submitting, setSubmitting] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [formErr, setFormErr] = useState("");
  const [sourceHealthOpen, setSourceHealthOpen] = useState(false);

  const activeCount = useMemo(
    () => subscriptions.filter((s) => s.enabled && s.reviewStatus !== "blocked").length,
    [subscriptions],
  );

  const groups = useMemo(() => {
    const pendingItems = subscriptions.filter((s) => s.reviewStatus === "pending");
    const manualItems = subscriptions.filter((s) => s.reviewStatus === "confirmed" && s.source === "manual");
    const orderConfirmed = subscriptions.filter((s) => s.reviewStatus === "confirmed" && s.source === "order");
    const deviceVendors = subscriptions.filter((s) => s.reviewStatus === "confirmed" && s.source === "device");
    const catalogVendors = subscriptions.filter((s) => s.reviewStatus === "confirmed" && s.source === "catalog");
    const softwareBaseline = subscriptions.filter((s) => s.reviewStatus === "confirmed" && s.source === "builtin");
    const blockedItems = subscriptions.filter((s) => s.reviewStatus === "blocked");
    return [
      {
        key: "pending",
        title: "工单新发现 · 待人工确认",
        icon: Sparkles,
        items: pendingItems,
      },
      {
        key: "manual_order",
        title: "已确认的工单发现 / 手动监控",
        icon: Sparkles,
        items: [...manualItems, ...orderConfirmed],
      },
      {
        key: "device",
        title: "客户在用设备厂商（高优先级）",
        icon: Building2,
        items: deviceVendors,
      },
      {
        key: "catalog",
        title: "设备型号库覆盖厂商",
        icon: HardDrive,
        items: catalogVendors,
      },
      {
        key: "builtin",
        title: "虚拟化 / 操作系统 / 备份与主力基线",
        icon: Wrench,
        items: softwareBaseline,
      },
      {
        key: "blocked",
        title: "已屏蔽（误提取或不关注，不再参与抓取匹配）",
        icon: Ban,
        items: blockedItems,
      },
    ];
  }, [subscriptions]);

  const handleAction = async (id: number, action: "confirm" | "block" | "enable") => {
    if (!onReview || busyId !== null) return;
    setBusyId(id);
    try {
      await onReview(id, action);
    } finally {
      setBusyId(null);
    }
  };

  const handleAddSubmit = async () => {
    if (!onAdd || submitting) return;
    const clean = newName.trim();
    if (clean.length < 2) {
      setFormErr("请输入至少 2 个字符的厂商或软件名称");
      return;
    }
    setFormErr("");
    setSubmitting(true);
    try {
      await onAdd({ displayName: clean, category: newCategory });
      setNewName("");
    } catch (err: any) {
      setFormErr(err?.message || "添加失败");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <DetailDrawer open={open} onOpenChange={(o) => !o && onClose()}>
      <DetailDrawerContent size="md">
        <DetailDrawerHeader>
          <DetailDrawerTitle>情报监控与自动订阅范围（生效 {activeCount} 项）</DetailDrawerTitle>
          <DetailDrawerDescription>
            每日 07:30/15:30 定时全量扫描型号库、在用设备与历史工单，工单提交时亦会实时提取新词；误提取词可一键屏蔽并永久忽略。
          </DetailDrawerDescription>
        </DetailDrawerHeader>
        <DetailDrawerBody>
          {canManage && onAdd ? (
            <DetailDrawerSection title="手动添加监控关键词" tinted>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="输入新厂商或软件名（如：超聚变、Vinchin、RabbitMQ）"
                  className="h-9 flex-1 text-sm"
                  onKeyDown={(e) => e.key === "Enter" && void handleAddSubmit()}
                />
                <Select value={newCategory} onValueChange={setNewCategory}>
                  <SelectTrigger className="h-9 w-full sm:w-32 text-xs">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="hardware">硬件设备</SelectItem>
                    <SelectItem value="virtualization">虚拟化</SelectItem>
                    <SelectItem value="os">操作系统</SelectItem>
                    <SelectItem value="backup">备份软件</SelectItem>
                    <SelectItem value="software">基础软件</SelectItem>
                  </SelectContent>
                </Select>
                <Button size="sm" className="h-9 shrink-0 gap-1" onClick={() => void handleAddSubmit()} disabled={submitting}>
                  <Plus className="h-3.5 w-3.5" aria-hidden="true" />
                  {submitting ? "添加中…" : "添加监控"}
                </Button>
              </div>
              {formErr ? <p className="mt-1.5 text-xs text-destructive">{formErr}</p> : null}
            </DetailDrawerSection>
          ) : null}

          {loading ? (
            <div className="space-y-3 p-4">
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
              <Skeleton className="h-14 w-full" />
            </div>
          ) : (
            groups
              .filter((g) => g.items.length > 0)
              .map((group) => {
                const Icon = group.icon;
                const isBlockedGroup = group.key === "blocked";
                const isPendingGroup = group.key === "pending";
                return (
                  <DetailDrawerSection
                    key={group.key}
                    title={`${group.title}（${group.items.length}）`}
                    extra={<Icon className={`h-4 w-4 ${isBlockedGroup ? "text-muted-foreground" : "text-primary"}`} aria-hidden="true" />}
                  >
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {group.items.map((sub) => (
                        <div
                          key={sub.id}
                          className={`rounded-lg border px-3 py-2 ${
                            isPendingGroup
                              ? "border-amber-200/80 bg-amber-50/40"
                              : isBlockedGroup
                                ? "border-border/60 bg-muted/30 opacity-75"
                                : "border-border/70 bg-popover"
                          }`}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-sm font-medium text-foreground">
                              {sub.displayName}
                            </span>
                            <div className="flex shrink-0 items-center gap-1">
                              {isPendingGroup ? (
                                <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${sub.enabled ? "bg-emerald-100 text-emerald-800" : "bg-amber-100 text-amber-800"}`}>
                                  {sub.enabled ? "已生效·待确认" : "未启用·待确认"}
                                </span>
                              ) : null}
                              <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                {sub.categoryLabel}
                              </span>
                            </div>
                          </div>
                          {sub.sampleContext ? (
                            <div className="mt-1 truncate text-[11px] text-muted-foreground" title={sub.sampleContext}>
                              {sub.sampleContext}
                            </div>
                          ) : null}
                          {canManage && onReview ? (
                            <div className="mt-2 flex items-center justify-end gap-1.5">
                              {isPendingGroup ? (
                                <>
                                  <button
                                    type="button"
                                    disabled={busyId === sub.id}
                                    onClick={() => void handleAction(sub.id, "confirm")}
                                    className="inline-flex items-center gap-1 rounded border border-emerald-300 bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 hover:bg-emerald-100 disabled:opacity-50"
                                  >
                                    <Check className="h-3 w-3" aria-hidden="true" />
                                    确认启用
                                  </button>
                                  <button
                                    type="button"
                                    disabled={busyId === sub.id}
                                    onClick={() => void handleAction(sub.id, "block")}
                                    className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:border-destructive/40 hover:text-destructive disabled:opacity-50"
                                  >
                                    <Ban className="h-3 w-3" aria-hidden="true" />
                                    屏蔽
                                  </button>
                                </>
                              ) : isBlockedGroup ? (
                                <button
                                  type="button"
                                  disabled={busyId === sub.id}
                                  onClick={() => void handleAction(sub.id, "enable")}
                                  className="inline-flex items-center gap-1 rounded border border-border bg-background px-2 py-0.5 text-[11px] font-medium text-foreground hover:border-primary/40 hover:text-primary disabled:opacity-50"
                                >
                                  <RotateCcw className="h-3 w-3" aria-hidden="true" />
                                  恢复监控
                                </button>
                              ) : (
                                <button
                                  type="button"
                                  disabled={busyId === sub.id}
                                  onClick={() => void handleAction(sub.id, "block")}
                                  className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-muted-foreground hover:bg-muted hover:text-destructive disabled:opacity-50"
                                >
                                  <Ban className="h-3 w-3" aria-hidden="true" />
                                  屏蔽
                                </button>
                              )}
                            </div>
                          ) : null}
                        </div>
                      ))}
                    </div>
                  </DetailDrawerSection>
                );
              })
          )}
        </DetailDrawerBody>
        {/* 源健康监控：默认折叠成一行不挤压监控列表（徐 2026-12-18 布局裁决），展开后限高内部滚动；只有报错才红/黄，零条无报错绿灯 */}
        {sourceHealth.length ? (
          <div className="shrink-0 border-t border-border/60">
            <button
              type="button"
              data-testid="source-health-toggle"
              aria-expanded={sourceHealthOpen}
              onClick={() => setSourceHealthOpen((open) => !open)}
              className="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-xs font-semibold text-muted-foreground transition-colors hover:bg-muted/30"
            >
              <span className="flex min-w-0 items-center gap-2">
                <span className="truncate">数据源健康状态（{sourceHealth.length}）</span>
                <span className="flex shrink-0 items-center gap-1.5 font-normal">
                  {[
                    { status: "red", count: sourceHealth.filter((s) => s.status === "red").length, dot: "bg-rose-500" },
                    { status: "yellow", count: sourceHealth.filter((s) => s.status === "yellow").length, dot: "bg-amber-500" },
                    { status: "green", count: sourceHealth.filter((s) => s.status === "green").length, dot: "bg-emerald-500" },
                  ].filter((item) => item.count > 0).map((item) => (
                    <span key={item.status} className="inline-flex items-center gap-1">
                      <span className={`inline-block h-2 w-2 rounded-full ${item.dot}`} />
                      {item.count}
                    </span>
                  ))}
                </span>
              </span>
              <ChevronDown className={`h-3.5 w-3.5 shrink-0 transition-transform duration-200 ${sourceHealthOpen ? "rotate-180" : ""}`} />
            </button>
            {sourceHealthOpen ? (
              <div className="max-h-44 space-y-1.5 overflow-y-auto overscroll-contain px-4 pb-3">
                {sourceHealth.map((source) => (
                  <div key={source.sourceKey} className="flex items-center gap-2 text-xs">
                    <span className={`inline-block h-2 w-2 shrink-0 rounded-full ${source.status === 'green' ? 'bg-emerald-500' : source.status === 'yellow' ? 'bg-amber-500' : 'bg-rose-500'}`} />
                    <span className="flex-1 truncate">{source.sourceName}</span>
                    <span className="text-muted-foreground">
                      {source.totalFetched} 条 · {source.errorCount > 0 ? `${source.errorCount} 次失败` : '正常'} · {source.lastRunAt ? new Date(source.lastRunAt).toLocaleString('zh-CN', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '-'}
                    </span>
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
        <DetailDrawerFooter>
          <Button variant="outline" onClick={onClose}>
            关闭
          </Button>
        </DetailDrawerFooter>
      </DetailDrawerContent>
    </DetailDrawer>
  );
}
