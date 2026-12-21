import { useCallback, useEffect, useMemo, useState } from "react";
import { Database, RefreshCw, Search, Sparkles } from "lucide-react";
import { api } from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import ErpAlignDrawer from "@/components/ErpAlignDrawer";

/**
 * ERP 速查（M1，spec v2）：客户/库存/采购/出货四 tab 只读镜像层查询。
 * 数据来自 erp_raw_*（采集器定时镜像 Oracle9i），健康灯与数据截至显式展示，绝不用过时数据静默误导。
 */

type HealthTable = {
  table: string;
  status: "green" | "yellow" | "red" | "disabled";
  rows: number;
  lastSyncedAt: string | null;
  lastRun: { lastRunAt: string; fetched: number; changed: number; errors: number; errorMessage?: string | null } | null;
};

const TABS = [
  { key: "customers", label: "查客户", hint: "全量 ERP 客户（约 876 家），可按需引入 OMS" },
  { key: "inventory", label: "查库存", hint: "料号/品名模糊查：现库存、仓库、已分配、最近采购价" },
  { key: "purchase", label: "查采购", hint: "采购单主/明细镜像（在途与历史）" },
  { key: "shipment", label: "查出货", hint: "出货/退货通知单镜像（客户、送货、明细）" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

const STATUS_DOT: Record<string, string> = {
  green: "bg-emerald-500",
  yellow: "bg-amber-500",
  red: "bg-rose-500",
  disabled: "bg-muted-foreground/40",
};

const TABLE_LABEL: Record<string, string> = {
  erp_raw_customers: "客户",
  erp_raw_inventory: "库存",
  erp_raw_purchase: "采购",
  erp_raw_shipment: "出货",
};

function formatTime(value?: string | null) {
  if (!value) return "-";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** 通用 raw 动态列表格（采购/出货等实列未完全固定的镜像）：取字段并集前 10 列 */
function RawTable({ items }: { items: any[] }) {
  const columns = useMemo(() => {
    const keys: string[] = [];
    for (const item of items.slice(0, 20)) {
      for (const key of Object.keys(item.raw || {})) {
        if (!keys.includes(key)) keys.push(key);
        if (keys.length >= 10) break;
      }
      if (keys.length >= 10) break;
    }
    return keys;
  }, [items]);
  if (!items.length) return <div className="py-8 text-center text-sm text-muted-foreground">无数据</div>;
  return (
    <div className="overflow-x-auto rounded-lg border">
      <table className="w-full text-xs">
        <thead className="bg-table-header">
          <tr>
            <th className="px-2 py-2 text-left font-medium">业务键</th>
            {columns.map((c) => <th key={c} className="px-2 py-2 text-left font-medium">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} className="border-t hover:bg-table-row-hover">
              <td className="px-2 py-1.5 font-mono text-[11px]">{item.businessKey}</td>
              {columns.map((c) => (
                <td key={c} className="max-w-[220px] truncate px-2 py-1.5" title={String(item.raw?.[c] ?? "")}>
                  {String(item.raw?.[c] ?? "")}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export default function ErpExplorer() {
  const { user } = useAuth();
  const canManage = ["admin", "operations_director"].includes(String(user?.role || ""));
  const [tab, setTab] = useState<TabKey>("customers");
  const [keyword, setKeyword] = useState("");
  const [items, setItems] = useState<any[]>([]);
  const [page, setPage] = useState(1);
  const [total, setTotal] = useState(0);
  const [pageSize, setPageSize] = useState(50);
  const [health, setHealth] = useState<HealthTable[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [alignOpen, setAlignOpen] = useState(false);
  const [importingNo, setImportingNo] = useState<string | null>(null);

  const loadHealth = useCallback(async () => {
    try {
      const res: any = await api.get("/erp/health");
      setHealth(res?.tables || []);
      setEnabled(res?.enabled !== false);
    } catch {
      setHealth([]);
    }
  }, []);

  const loadItems = useCallback(async (target: TabKey, kw: string, pageNo = 1) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (kw) params.set("keyword", kw);
      params.set("page", String(pageNo));
      const res: any = await api.get(`/erp/${target}?${params.toString()}`);
      setItems(Array.isArray(res?.items) ? res.items : []);
      setTotal(Number(res?.total || 0));
      setPage(Number(res?.page || pageNo));
      setPageSize(Number(res?.pageSize || 50));
    } catch (err: any) {
      toast.error(err?.message || "查询失败");
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void loadHealth(); }, [loadHealth]);
  useEffect(() => { void loadItems(tab, "", 1); }, [tab, loadItems]);

  const handleImport = async (cusNo: string) => {
    setImportingNo(cusNo);
    try {
      const res: any = await api.post("/erp/customers/import", { cusNo });
      toast.success(`已引入为 OMS 客户（${res?.code || cusNo}）`);
    } catch (err: any) {
      toast.error(err?.message || "引入失败");
    } finally {
      setImportingNo(null);
    }
  };

  const worstStatus = health.some((t) => t.status === "red") ? "red" : health.some((t) => t.status === "yellow") ? "yellow" : "green";
  const activeTab = TABS.find((t) => t.key === tab)!;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="flex items-center gap-2 text-lg font-semibold"><Database className="h-5 w-5 text-primary" />ERP 速查</h1>
          <p className="mt-0.5 text-xs text-muted-foreground">{activeTab.hint}</p>
        </div>
        <div className="flex items-center gap-2">
          {canManage ? (
            <Button variant="outline" size="sm" className="gap-1" onClick={() => setAlignOpen(true)}>
              <Sparkles className="h-3.5 w-3.5" />客户对齐管理
            </Button>
          ) : null}
          <Button variant="outline" size="sm" className="gap-1" onClick={() => { void loadHealth(); void loadItems(tab, keyword, page); }}>
            <RefreshCw className="h-3.5 w-3.5" />刷新
          </Button>
        </div>
      </div>

      {/* 健康灯条：每表状态 + 数据截至；黄/红显式横幅（不静默误导报货） */}
      <div className="rounded-lg border bg-card px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {health.map((t) => (
            <span key={t.table} className="inline-flex items-center gap-1.5" title={t.lastRun?.errorMessage || ""}>
              <span className={`inline-block h-2 w-2 rounded-full ${STATUS_DOT[t.status]}`} />
              {TABLE_LABEL[t.table] || t.table}
              <span className="text-muted-foreground">{t.rows} 行 · 截至 {formatTime(t.lastSyncedAt)}</span>
            </span>
          ))}
          {!enabled ? <span className="text-muted-foreground">采集器未启用（ERP_SYNC_ENABLED=false），展示既有镜像数据</span> : null}
        </div>
        {worstStatus !== "green" && enabled ? (
          <div className={`mt-2 rounded px-2 py-1 text-xs ${worstStatus === "red" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
            {worstStatus === "red" ? "部分数据源同步失败，以下数据可能过时，报货前请再核实 ERP。" : "部分数据源超过 2 个同步周期未更新，数据可能略旧。"}
          </div>
        ) : null}
      </div>

      {/* 四 tab */}
      <div className="flex gap-1 rounded-lg border bg-card p-1">
        {TABS.map((t) => (
          <button
            key={t.key}
            type="button"
            data-testid={`erp-tab-${t.key}`}
            onClick={() => setTab(t.key)}
            className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${tab === t.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent"}`}
          >
            {t.label}
          </button>
        ))}
      </div>

      <form
        className="flex gap-2"
        onSubmit={(e) => { e.preventDefault(); void loadItems(tab, keyword, 1); }}
      >
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={keyword}
            onChange={(e) => setKeyword(e.target.value)}
            placeholder={tab === "customers" ? "客户名称或编号…" : "料号/品名/单号关键字…"}
            className="pl-9"
          />
        </div>
        <Button type="submit" disabled={loading}>{loading ? "查询中…" : "查询"}</Button>
      </form>

      {tab === "customers" ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-table-header text-xs">
              <tr>
                <th className="px-3 py-2 text-left font-medium">编号</th>
                <th className="px-3 py-2 text-left font-medium">客户全称</th>
                <th className="px-3 py-2 text-left font-medium">地址</th>
                <th className="px-3 py-2 text-left font-medium">联系人</th>
                <th className="px-3 py-2 text-left font-medium">电话</th>
                {canManage ? <th className="px-3 py-2 text-left font-medium">操作</th> : null}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.cusNo} className="border-t hover:bg-table-row-hover">
                  <td className="px-3 py-2 font-mono text-xs">{item.cusNo}</td>
                  <td className="max-w-[260px] truncate px-3 py-2" title={item.cusName}>{item.cusName}</td>
                  <td className="max-w-[220px] truncate px-3 py-2 text-xs text-muted-foreground" title={item.raw?.CUS_ADD1}>{item.raw?.CUS_ADD1 || "-"}</td>
                  <td className="px-3 py-2 text-xs">{item.raw?.CUS_CONN || "-"}</td>
                  <td className="px-3 py-2 text-xs">{item.raw?.CUS_TEL1 || "-"}</td>
                  {canManage ? (
                    <td className="px-3 py-2">
                      <Button size="sm" variant="outline" className="h-7 text-xs" disabled={importingNo === item.cusNo} onClick={() => void handleImport(item.cusNo)}>
                        {importingNo === item.cusNo ? "引入中…" : "引入 OMS"}
                      </Button>
                    </td>
                  ) : null}
                </tr>
              ))}
              {!items.length && !loading ? (
                <tr><td colSpan={6} className="py-8 text-center text-sm text-muted-foreground">无数据，请调整关键字</td></tr>
              ) : null}
            </tbody>
          </table>
        </div>
      ) : (
        <RawTable items={items} />
      )}

      {/* 分页条：每页 50 条，显示总数 */}
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>共 {total} 条 · 第 {page} / {Math.max(1, Math.ceil(total / pageSize))} 页</span>
        <div className="flex gap-1.5">
          <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page <= 1 || loading} onClick={() => void loadItems(tab, keyword, page - 1)}>上一页</Button>
          <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page * pageSize >= total || loading} onClick={() => void loadItems(tab, keyword, page + 1)}>下一页</Button>
        </div>
      </div>

      <ErpAlignDrawer open={alignOpen} onClose={() => setAlignOpen(false)} />
    </div>
  );
}
