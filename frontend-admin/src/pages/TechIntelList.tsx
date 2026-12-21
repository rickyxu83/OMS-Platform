import { useCallback, useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Flame,
  Layers,
  RefreshCw,
  ShieldAlert,
} from "lucide-react";
import { PageContainer, PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { EmptyState } from "@/components/EmptyState";
import { Skeleton } from "@/components/Skeleton";
import { ErrorToast } from "@/components/ErrorToast";
import {
  TechIntelDetailDrawer,
  TechIntelPresetButtons,
  TechIntelSortHeader,
  TechIntelSubscriptionsDrawer,
  buildTechIntelQueryParams,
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
import { useAuth } from "@/contexts/AuthContext";
import { api } from "@/services/api";
import { formatDate, formatDateTime } from "@/lib/format";

type CategoryFilter = "all" | "hardware" | "software_all";

const SEVERITY_PILL: Record<TechIntelItem["severity"], { cls: string; border: string; label: string }> = {
  critical: { cls: "bg-red-100 text-red-700", border: "border-l-4 border-l-red-500", label: "严重" },
  high: { cls: "bg-orange-100 text-orange-800", border: "border-l-4 border-l-orange-400", label: "高危" },
  medium: { cls: "bg-amber-100 text-amber-800", border: "border-l-4 border-l-amber-400", label: "中危" },
  low: { cls: "bg-sky-100 text-sky-800", border: "border-l-4 border-l-sky-400", label: "低危" },
  info: { cls: "bg-muted text-muted-foreground", border: "border-l-4 border-l-border", label: "公告" },
};

const PAGE_SIZE = 30;

export function TechIntelList() {
  const navigate = useNavigate();
  const { user } = useAuth();
  const userRole = String(user?.role || "");
  const canRefresh = ["admin", "operations_director", "engineering_supervisor"].includes(userRole);
  const canManageSubscriptions = ["admin", "operations_director", "engineering_supervisor", "engineer"].includes(userRole);

  const [prefs, setPrefs] = useState<TechIntelSortPrefs>(() => readTechIntelPrefs());
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>("all");
  const [page, setPage] = useState(1);

  const [items, setItems] = useState<TechIntelItem[]>([]);
  const [total, setTotal] = useState(0);
  const [totalPages, setTotalPages] = useState(1);
  const [summary, setSummary] = useState<TechIntelSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState("");

  const [selectedItem, setSelectedItem] = useState<TechIntelItem | null>(null);
  const [subscriptionsOpen, setSubscriptionsOpen] = useState(false);
  const [subscriptionsLoading, setSubscriptionsLoading] = useState(false);
  const [subscriptions, setSubscriptions] = useState<TechIntelSubscription[]>([]);
  const [sourceHealth, setSourceHealth] = useState<
    Array<{ sourceKey: string; sourceName: string; lastRunAt: string; errorCount: number; totalFetched: number; runCount: number; status: "green" | "yellow" | "red" }>
  >([]);

  const loadList = useCallback(async (activePrefs: TechIntelSortPrefs, activeCat: CategoryFilter, activePage: number) => {
    setLoading(true);
    setError("");
    try {
      const qs = buildTechIntelQueryParams(activePrefs, {
        page: activePage,
        pageSize: PAGE_SIZE,
        category: activeCat === "all" ? undefined : activeCat,
      });
      const res: any = await api.get(`/tech-intel?${qs}`);
      setItems(Array.isArray(res?.items) ? res.items : []);
      setTotal(Number(res?.total || 0));
      setTotalPages(Math.max(1, Number(res?.totalPages || 1)));
      setSummary(res?.summary || null);
    } catch (err: any) {
      setError(err?.message || "加载情报列表失败");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadList(prefs, categoryFilter, page);
  }, [loadList, prefs, categoryFilter, page]);

  const handlePresetChange = (nextPreset: TechIntelPreset) => {
    const nextPrefs = nextPrefsForPreset(nextPreset);
    setPrefs(nextPrefs);
    saveTechIntelPrefs(nextPrefs);
    setPage(1);
  };

  const handleSortChange = (col: TechIntelSortBy) => {
    const nextPrefs = nextSortPrefsForColumn(prefs, col);
    setPrefs(nextPrefs);
    saveTechIntelPrefs(nextPrefs);
    setPage(1);
  };

  const handleCategoryChange = (nextCat: CategoryFilter) => {
    setCategoryFilter(nextCat);
    setPage(1);
  };

  const handleRefresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await api.post("/tech-intel/refresh", {});
      await loadList(prefs, categoryFilter, 1);
      setPage(1);
    } catch (err: any) {
      setError(err?.message || "同步情报失败");
    } finally {
      setRefreshing(false);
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
    await loadList(prefs, categoryFilter, page);
  };

  const handleAddSubscription = async (payload: { displayName: string; category: string }) => {
    await api.post("/tech-intel/subscriptions", payload);
    const res: any = await api.get("/tech-intel/subscriptions");
    setSubscriptions(Array.isArray(res?.items) ? res.items : []);
    await loadList(prefs, categoryFilter, page);
  };

  const categoryTabs: Array<{ key: CategoryFilter; label: string }> = [
    { key: "all", label: "全部分类" },
    { key: "hardware", label: "硬件厂商" },
    { key: "software_all", label: "虚拟化 / OS / 备份 / 软件" },
  ];

  return (
    <PageContainer>
      <PageHeader
        title={
          <span className="inline-flex items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="icon"
              className="h-8 w-8 shrink-0"
              onClick={() => navigate("/dashboard")}
              aria-label="返回运营总览"
            >
              <ArrowLeft className="h-4 w-4" />
            </Button>
            <ShieldAlert className="h-5 w-5 text-primary" aria-hidden="true" />
            <span>产品与漏洞情报</span>
            {summary?.total ? (
              <span className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums">
                共 {summary.total} 条
              </span>
            ) : null}
          </span>
        }
        subtitle={
          <>
            全量安全通告与 CVE 检索，支持预设视图、表头排序与分页浏览
            {summary?.lastFetchedAt ? ` · 最近同步 ${formatDateTime(summary.lastFetchedAt)}` : ""}
          </>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={handleOpenSubscriptions}>
              <Layers className="h-4 w-4" aria-hidden="true" />
              监控范围
              {summary?.subscriptionCount ? (
                <span className="rounded bg-muted px-1 py-0.5 text-[10px] tabular-nums">
                  {summary.subscriptionCount}
                </span>
              ) : null}
            </Button>
            {canRefresh ? (
              <Button variant="outline" size="sm" className="h-9 gap-1.5" onClick={handleRefresh} disabled={refreshing}>
                <RefreshCw className={`h-4 w-4 ${refreshing ? "animate-spin" : ""}`} aria-hidden="true" />
                {refreshing ? "抓取中…" : "立即同步"}
              </Button>
            ) : null}
          </div>
        }
      />

      <ErrorToast message={error} />

      <Card>
        <CardContent className="space-y-3 p-3.5 sm:p-5">
          {/* 预设切换 + 分类筛选 + 统计摘要 */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <TechIntelPresetButtons preset={prefs.preset} onChange={handlePresetChange} />
              <div className="flex flex-wrap items-center gap-1.5">
                {categoryTabs.map((tab) => {
                  const active = categoryFilter === tab.key;
                  return (
                    <button
                      key={tab.key}
                      type="button"
                      onClick={() => handleCategoryChange(tab.key)}
                      className={`rounded-full px-2.5 py-1 text-xs font-medium transition-colors ${
                        active
                          ? "bg-primary text-primary-foreground"
                          : "bg-muted text-muted-foreground hover:bg-muted/80 hover:text-foreground"
                      }`}
                    >
                      {tab.label}
                    </button>
                  );
                })}
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground tabular-nums">
              {summary && summary.criticalCount > 0 ? (
                <span className="inline-flex items-center gap-1 rounded-full bg-red-100 px-2 py-0.5 font-semibold text-red-700">
                  <Flame className="h-3 w-3" aria-hidden="true" />
                  严重 {summary.criticalCount}
                </span>
              ) : null}
              <span>当前匹配 <strong className="text-foreground">{total}</strong> 条</span>
            </div>
          </div>

          {/* 可点击排序表头 */}
          <TechIntelSortHeader sortBy={prefs.sortBy} sortDir={prefs.sortDir} onSort={handleSortChange} />

          {/* 列表内容 */}
          {loading && !items.length ? (
            <div className="space-y-2.5">
              {Array.from({ length: 6 }).map((_, idx) => (
                <Skeleton key={idx} className="h-16 w-full rounded-lg" />
              ))}
            </div>
          ) : items.length === 0 ? (
            <EmptyState
              title="当前筛选下暂无命中的产品或漏洞情报"
              description="可切换预设视图或分类筛选查看更多记录。"
            />
          ) : (
            <div className="space-y-2">
              {items.map((item) => {
                const sev = SEVERITY_PILL[item.severity] || SEVERITY_PILL.info;
                const badgeText = item.cvssScore != null ? `${sev.label} ${item.cvssScore.toFixed(1)}` : sev.label;
                const topCustomers = item.affectedCustomers.slice(0, 3).map((c) => c.customerName).join("、");
                const isPossible = item.impactLevel === "possible_software" || item.matchScope === "order_software";
                const isBaseline = item.impactLevel === "software_baseline" || item.matchScope === "software_product";
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => setSelectedItem(item)}
                    className={`flex w-full items-start gap-2.5 rounded-lg border bg-popover px-3 py-2.5 text-left text-sm transition-colors hover:border-primary/40 hover:bg-accent/30 sm:gap-3 sm:px-4 ${sev.border}`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 sm:gap-2">
                        <span className={`shrink-0 rounded px-1.5 py-0.5 text-[10px] font-semibold tabular-nums ${sev.cls}`}>
                          {badgeText}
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
                          <span
                            className={`max-w-[280px] truncate rounded px-1.5 py-0.5 text-[10px] font-semibold sm:max-w-[400px] ${
                              isPossible ? "bg-violet-100/90 text-violet-900" : "bg-amber-100/90 text-amber-900"
                            }`}
                          >
                            {isPossible ? `可能影响 ${item.affectedCustomerCount} 客户（待确认版本）` : `影响 ${item.affectedCustomerCount} 客户`}
                            {topCustomers ? `：${topCustomers}${item.affectedCustomerCount > 3 ? " 等" : ""}` : ""}
                          </span>
                        ) : isBaseline ? (
                          <span className="shrink-0 rounded bg-indigo-50 px-1.5 py-0.5 text-[10px] font-medium text-indigo-700">
                            产品级订阅 · 待确认版本
                          </span>
                        ) : null}
                        <span className="ml-auto shrink-0 text-[11px] text-muted-foreground sm:text-xs tabular-nums">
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

          {/* 分页栏 */}
          {total > PAGE_SIZE ? (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/70 pt-3 text-xs text-muted-foreground">
              <span className="tabular-nums">
                第 <strong className="text-foreground">{page}</strong> / {totalPages} 页 · 每页 {PAGE_SIZE} 条 · 共 {total} 条
              </span>
              <div className="flex items-center gap-2">
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="intel-page-prev"
                  className="h-8 gap-1 px-2.5 text-xs"
                  disabled={page <= 1 || loading}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  上一页
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  data-testid="intel-page-next"
                  className="h-8 gap-1 px-2.5 text-xs"
                  disabled={page >= totalPages || loading}
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                >
                  下一页
                  <ChevronRight className="h-3.5 w-3.5" />
                </Button>
              </div>
            </div>
          ) : null}
        </CardContent>
      </Card>

      <TechIntelDetailDrawer
        item={selectedItem}
        onClose={() => setSelectedItem(null)}
      />
      <TechIntelSubscriptionsDrawer
        open={subscriptionsOpen}
        onClose={() => setSubscriptionsOpen(false)}
        subscriptions={subscriptions}
        sourceHealth={sourceHealth}
        loading={subscriptionsLoading}
        canManage={canManageSubscriptions}
        onReview={handleReviewSubscription}
        onAdd={handleAddSubscription}
      />
    </PageContainer>
  );
}
