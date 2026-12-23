import { useCallback, useEffect, useState } from "react";
import { ArrowRight, Database, RefreshCw, Search, Sparkles } from "lucide-react";
import { api } from "@/services/api";
import { useAuth } from "@/contexts/AuthContext";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { toast } from "sonner";
import ErpAlignDrawer from "@/components/ErpAlignDrawer";

/**
 * ERP 速查（M1 业务化版，徐 2026-12-21：要能业务联动，不是孤立查询器）。
 * - 四 tab 全中文字段；采购/出货为「主单+明细」明细级镜像（含料号/品名/数量/单价）
 * - 库存默认仅看有货（零库存 21k 行没意义）；料号一键查采购/出货历史；出货一键查客户档案
 */

type TabKey = "customers" | "inventory" | "purchase" | "shipment" | "employees" | "outbox";

const TABS: Array<{ key: TabKey; label: string; hint: string }> = [
  { key: "customers", label: "查客户", hint: "全量 ERP 客户（876 家），可按需引入 OMS；点出货里的客户编号可联动查回这里" },
  { key: "inventory", label: "查库存", hint: "默认仅显示有库存的料件；点料号可一键查它的采购/出货历史" },
  { key: "purchase", label: "查采购", hint: "采购明细级：单号/供应商/料号/数量/单价/到货情况" },
  { key: "shipment", label: "查出货", hint: "出货明细级：单号/客户/料号/数量/单价；点客户编号联动查客户" },
];
const EMP_TAB = { key: "employees" as TabKey, label: "员工工号", hint: "COM_SEC 员工镜像 ↔ OMS 用户姓名自动匹配：唯一匹配自动绑定，多候选/无匹配在此手工处理" };
const OUTBOX_TAB = { key: "outbox" as TabKey, label: "同步队列", hint: "ERP 链路中断时提交成功的回写任务在此排队，恢复自动重试回填；连续失败可人工重放" };

const STATUS_DOT: Record<string, string> = {
  green: "bg-emerald-500", yellow: "bg-amber-500", red: "bg-rose-500", disabled: "bg-muted-foreground/40",
};
const TABLE_LABEL: Record<string, string> = {
  erp_raw_customers: "客户", erp_raw_inventory: "库存", erp_raw_purchase: "采购", erp_raw_shipment: "出货", erp_raw_employees: "员工",
};

function fmtDate(v: any) {
  if (!v) return "-";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString("zh-CN");
}
function fmtTime(v?: string | null) {
  if (!v) return "-";
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleString("zh-CN", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
function fmtMoney(v: any) {
  const n = Number(v);
  return Number.isFinite(n) && v !== null && v !== undefined ? n.toLocaleString("zh-CN", { maximumFractionDigits: 2 }) : "-";
}
function fmtQty(v: any) {
  const n = Number(v);
  return Number.isFinite(n) ? String(n) : "-";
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
  const [health, setHealth] = useState<any[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [loading, setLoading] = useState(false);
  const [alignOpen, setAlignOpen] = useState(false);
  const [onlyInStock, setOnlyInStock] = useState(true);
  const [importingNo, setImportingNo] = useState<string | null>(null);
  // 员工工号匹配（仅 canManage 可见此 tab）
  const [empData, setEmpData] = useState<any>(null);
  const [empLoading, setEmpLoading] = useState(false);
  const [empInputs, setEmpInputs] = useState<Record<number, string>>({});
  const [empSaving, setEmpSaving] = useState<number | null>(null);
  const tabs = canManage ? [...TABS, EMP_TAB, OUTBOX_TAB] : TABS;
  // ERP 待同步队列（仅 canManage 可见此 tab）
  const [outbox, setOutbox] = useState<{ items: any[]; stats: Record<string, number> }>({ items: [], stats: {} });
  const [outboxLoading, setOutboxLoading] = useState(false);
  const [outboxBusy, setOutboxBusy] = useState<number | "all" | null>(null);
  const loadOutbox = useCallback(async () => {
    setOutboxLoading(true);
    try {
      const res: any = await api.get("/erp/outbox");
      setOutbox({ items: Array.isArray(res?.items) ? res.items : [], stats: res?.stats || {} });
    } catch {
      setOutbox({ items: [], stats: {} });
    } finally {
      setOutboxLoading(false);
    }
  }, []);
  const replayOutbox = async (id: number | "all") => {
    setOutboxBusy(id);
    try {
      const res: any = id === "all" ? await api.post("/erp/outbox/replay-failed", {}) : await api.post(`/erp/outbox/${id}/replay`, {});
      toast.success(id === "all" ? `已重放 ${res?.replayed ?? 0} 个失败任务，约 30 秒内自动重试` : "已重放，约 30 秒内自动重试");
      await loadOutbox();
    } catch (err: any) {
      toast.error(err?.message || "重放失败");
    } finally {
      setOutboxBusy(null);
    }
  };
  useEffect(() => { if (tab === "outbox") void loadOutbox(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  const loadHealth = useCallback(async () => {
    try {
      const res: any = await api.get("/erp/health");
      setHealth(res?.tables || []);
      setEnabled(res?.enabled !== false);
    } catch { setHealth([]); }
  }, []);

  const loadItems = useCallback(async (target: TabKey, kw: string, pageNo = 1, inStock = true) => {
    setLoading(true);
    try {
      const params = new URLSearchParams();
      if (kw) params.set("keyword", kw);
      params.set("page", String(pageNo));
      if (target === "inventory" && inStock) params.set("onlyInStock", "1");
      const res: any = await api.get(`/erp/${target}?${params.toString()}`);
      setItems(Array.isArray(res?.items) ? res.items : []);
      setTotal(Number(res?.total || 0));
      setPage(Number(res?.page || pageNo));
      setPageSize(Number(res?.pageSize || 50));
    } catch (err: any) {
      toast.error(err?.message || "查询失败");
      setItems([]);
    } finally { setLoading(false); }
  }, []);

  useEffect(() => { void loadHealth(); }, [loadHealth]);

  const loadEmpMatch = useCallback(async () => {
    setEmpLoading(true);
    try {
      const res: any = await api.get("/erp/employee-match");
      setEmpData(res);
    } catch (err: any) {
      toast.error(err?.message || "加载工号匹配失败");
      setEmpData(null);
    } finally { setEmpLoading(false); }
  }, []);

  useEffect(() => { if (tab === "employees") void loadEmpMatch(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);
  // tab 切换保留关键字（联动查询需要），库存沿用有货过滤；员工工号 tab 走独立加载
  useEffect(() => { if (tab !== "employees") void loadItems(tab, keyword, 1, onlyInStock); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [tab]);

  /** 业务联动：带关键字跳目标 tab（料号→采购/出货历史；客户编号→客户档案） */
  const goLinked = (target: TabKey, kw: string) => {
    setKeyword(kw);
    setTab(target);
    void loadItems(target, kw, 1, onlyInStock);
  };

  const handleImport = async (cusNo: string) => {
    setImportingNo(cusNo);
    try {
      const res: any = await api.post("/erp/customers/import", { cusNo });
      toast.success(`已引入为 OMS 客户（${res?.code || cusNo}）`);
    } catch (err: any) { toast.error(err?.message || "引入失败"); }
    finally { setImportingNo(null); }
  };

  const handleBind = async (userId: number, empno: string) => {
    setEmpSaving(userId);
    try {
      await api.post("/erp/employee-match/bind", { userId, empno });
      toast.success(empno ? `已绑定工号 ${empno}` : "已解绑");
      setEmpInputs((prev) => ({ ...prev, [userId]: "" }));
      await loadEmpMatch();
    } catch (err: any) { toast.error(err?.message || "绑定失败"); }
    finally { setEmpSaving(null); }
  };

  const worstStatus = health.some((t) => t.status === "red") ? "red" : health.some((t) => t.status === "yellow") ? "yellow" : "green";
  const activeTab = tabs.find((t) => t.key === tab)!;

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
          <Button variant="outline" size="sm" className="gap-1" onClick={() => { void loadHealth(); if (tab === "employees") void loadEmpMatch(); else void loadItems(tab, keyword, page, onlyInStock); }}>
            <RefreshCw className="h-3.5 w-3.5" />刷新
          </Button>
        </div>
      </div>

      <div className="rounded-lg border bg-card px-3 py-2">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
          {health.map((t) => (
            <span key={t.table} className="inline-flex items-center gap-1.5" title={t.lastRun?.errorMessage || ""}>
              <span className={`inline-block h-2 w-2 rounded-full ${STATUS_DOT[t.status]}`} />
              {TABLE_LABEL[t.table] || t.table}
              <span className="text-muted-foreground">{t.rows} 行 · 截至 {fmtTime(t.lastSyncedAt)}</span>
            </span>
          ))}
          {!enabled ? <span className="text-muted-foreground">采集器未启用，展示既有镜像数据</span> : null}
        </div>
        {worstStatus !== "green" && enabled ? (
          <div className={`mt-2 rounded px-2 py-1 text-xs ${worstStatus === "red" ? "bg-red-50 text-red-700" : "bg-amber-50 text-amber-800"}`}>
            {worstStatus === "red" ? "部分数据源同步失败，以下数据可能过时，报货前请再核实 ERP。" : "部分数据源超过 2 个同步周期未更新，数据可能略旧。"}
          </div>
        ) : null}
      </div>

      <div className="flex gap-1 rounded-lg border bg-card p-1">
        {tabs.map((t) => (
          <button key={t.key} type="button" data-testid={`erp-tab-${t.key}`} onClick={() => setTab(t.key)}
            className={`flex-1 rounded-md px-3 py-2 text-sm font-medium transition-colors ${tab === t.key ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-accent"}`}>
            {t.label}
          </button>
        ))}
      </div>

      {tab !== "employees" && tab !== "outbox" ? (
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void loadItems(tab, keyword, 1, onlyInStock); }}>
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input value={keyword} onChange={(e) => setKeyword(e.target.value)}
            placeholder={tab === "customers" ? "客户名称或编号…" : "料号/品名/单号关键字…"} className="pl-9" />
        </div>
        {tab === "inventory" ? (
          <label className="flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border px-2.5 text-xs">
            <input type="checkbox" checked={onlyInStock} onChange={(e) => { setOnlyInStock(e.target.checked); void loadItems(tab, keyword, 1, e.target.checked); }} />
            仅看有货
          </label>
        ) : null}
        <Button type="submit" disabled={loading}>{loading ? "查询中…" : "查询"}</Button>
      </form>
      ) : null}

      {tab === "employees" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border bg-card px-3 py-2 text-xs">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <span>镜像员工 <b>{empData?.employeeRows ?? "-"}</b> 行（截至 {fmtTime(empData?.dataAsOf)}）</span>
              <span className="text-emerald-700">已绑定 <b>{empData?.summary?.bound ?? "-"}</b></span>
              <span className="text-primary">待人工处理 <b>{(empData?.summary?.multiple ?? 0) + (empData?.summary?.none ?? 0)}</b></span>
              <span className="text-amber-700">多候选 <b>{empData?.summary?.multiple ?? "-"}</b></span>
              <span className="text-muted-foreground">无匹配 <b>{empData?.summary?.none ?? "-"}</b></span>
              {(empData?.summary?.boundUnknown ?? 0) > 0 ? <span className="text-rose-600">已绑但镜像查无 <b>{empData.summary.boundUnknown}</b></span> : null}
            </div>
            <div className="text-muted-foreground">唯一匹配已自动绑定；多候选/无匹配请在右侧手工选择或填工号</div>
          </div>
          <div className="overflow-x-auto rounded-lg border">
            <table className="w-full text-sm">
              <thead className="bg-table-header text-xs"><tr>
                <th className="px-3 py-2 text-left font-medium">OMS 账号</th><th className="px-3 py-2 text-left font-medium">姓名</th>
                <th className="px-3 py-2 text-left font-medium">角色</th><th className="px-3 py-2 text-left font-medium">ERP 工号</th>
                <th className="px-3 py-2 text-left font-medium">匹配状态 / 候选</th><th className="px-3 py-2 text-left font-medium">操作</th>
              </tr></thead>
              <tbody>
                {(empData?.items || []).map((it: any) => (
                  <tr key={it.id} className="border-t hover:bg-table-row-hover">
                    <td className="px-3 py-2 font-mono text-xs">{it.username}</td>
                    <td className="px-3 py-2">{it.realName}</td>
                    <td className="px-3 py-2 text-xs text-muted-foreground">{it.role}</td>
                    <td className={`px-3 py-2 font-mono text-xs ${it.erpEmpno ? "font-semibold text-emerald-700" : "text-muted-foreground"}`}>
                      {it.erpEmpno || "-"}
                      {it.matchStatus === "bound" && it.boundEmp ? <span className="ml-1 font-sans text-[10px] font-normal text-muted-foreground">{it.boundEmp.name}·{it.boundEmp.deptName || it.boundEmp.deptNo || ""}</span> : null}
                    </td>
                    <td className="px-3 py-2 text-xs">
                      {it.matchStatus === "bound" ? <span className="text-emerald-700">已绑定</span> : null}
                      {it.matchStatus === "bound_unknown" ? <span className="text-rose-600">已绑 {it.erpEmpno}，但 COM_SEC 镜像查无此工号</span> : null}
                      {it.matchStatus === "unique" ? (
                        <span className="text-primary">唯一匹配：{it.candidates[0].empno} {it.candidates[0].name}（{it.candidates[0].deptName || it.candidates[0].deptNo || "-"}）</span>
                      ) : null}
                      {it.matchStatus === "multiple" ? (
                        <span className="text-amber-700">
                          {it.candidates.length} 个候选：
                          <select className="ml-1 rounded border px-1 py-0.5 text-xs" value={empInputs[it.id] || ""} onChange={(e) => setEmpInputs((prev) => ({ ...prev, [it.id]: e.target.value }))}>
                            <option value="">选择工号…</option>
                            {it.candidates.map((c: any) => <option key={c.empno} value={c.empno}>{c.empno} {c.name}（{c.deptName || c.deptNo || "-"}）</option>)}
                          </select>
                        </span>
                      ) : null}
                      {it.matchStatus === "none" ? <span className="text-muted-foreground">ERP 无同名员工</span> : null}
                    </td>
                    <td className="px-3 py-2">
                      {it.matchStatus === "unique" ? (
                        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={empSaving === it.id} onClick={() => void handleBind(it.id, it.candidates[0].empno)}>绑定</Button>
                      ) : null}
                      {it.matchStatus === "multiple" ? (
                        <Button size="sm" variant="outline" className="h-7 text-xs" disabled={empSaving === it.id || !empInputs[it.id]} onClick={() => void handleBind(it.id, empInputs[it.id])}>绑定</Button>
                      ) : null}
                      {it.matchStatus === "none" ? (
                        <span className="flex items-center gap-1">
                          <Input value={empInputs[it.id] || ""} onChange={(e) => setEmpInputs((prev) => ({ ...prev, [it.id]: e.target.value.toUpperCase() }))} placeholder="手填工号" className="h-7 w-24 text-xs" />
                          <Button size="sm" variant="outline" className="h-7 text-xs" disabled={empSaving === it.id || !empInputs[it.id]} onClick={() => void handleBind(it.id, empInputs[it.id])}>绑定</Button>
                        </span>
                      ) : null}
                      {(it.matchStatus === "bound" || it.matchStatus === "bound_unknown") ? (
                        <Button size="sm" variant="ghost" className="h-7 text-xs text-muted-foreground" disabled={empSaving === it.id} onClick={() => void handleBind(it.id, "")}>解绑</Button>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {empLoading ? <div className="py-6 text-center text-sm text-muted-foreground">加载中…</div> : null}
          </div>
        </div>
      ) : null}

      {tab === "customers" ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-sm">
            <thead className="bg-table-header text-xs"><tr>
              <th className="px-3 py-2 text-left font-medium">编号</th><th className="px-3 py-2 text-left font-medium">客户全称</th>
              <th className="px-3 py-2 text-left font-medium">地址</th><th className="px-3 py-2 text-left font-medium">联系人</th>
              <th className="px-3 py-2 text-left font-medium">电话</th>{canManage ? <th className="px-3 py-2 text-left font-medium">操作</th> : null}
            </tr></thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.cusNo} className="border-t hover:bg-table-row-hover">
                  <td className="px-3 py-2 font-mono text-xs">{item.cusNo}</td>
                  <td className="max-w-[260px] truncate px-3 py-2" title={item.cusName}>{item.cusName}</td>
                  <td className="max-w-[220px] truncate px-3 py-2 text-xs text-muted-foreground" title={item.raw?.CUS_ADD1}>{item.raw?.CUS_ADD1 || "-"}</td>
                  <td className="px-3 py-2 text-xs">{item.raw?.CUS_CONN || "-"}</td>
                  <td className="px-3 py-2 text-xs">{item.raw?.CUS_TEL1 || "-"}</td>
                  {canManage ? (
                    <td className="px-3 py-2"><Button size="sm" variant="outline" className="h-7 text-xs" disabled={importingNo === item.cusNo} onClick={() => void handleImport(item.cusNo)}>{importingNo === item.cusNo ? "引入中…" : "引入 OMS"}</Button></td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "inventory" ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="bg-table-header"><tr>
              <th className="px-2 py-2 text-left font-medium">料号 / 联动</th><th className="px-2 py-2 text-left font-medium">品名</th>
              <th className="px-2 py-2 text-left font-medium">规格</th><th className="px-2 py-2 text-left font-medium">仓库</th>
              <th className="px-2 py-2 text-right font-medium">库存</th><th className="px-2 py-2 text-right font-medium">已分配</th>
              <th className="px-2 py-2 text-right font-medium">可用</th><th className="px-2 py-2 text-right font-medium">最近采购价</th>
            </tr></thead>
            <tbody>
              {items.map((item) => {
                const r = item.raw || {};
                const qty = Number(r.INV_QTY || 0), alloc = Number(r.INV_ALLOCATE || 0);
                return (
                  <tr key={item.id} className="border-t hover:bg-table-row-hover">
                    <td className="px-2 py-1.5">
                      <div className="font-mono text-[11px]">{r.INV_ITEM_NBR}</div>
                      <div className="mt-0.5 flex gap-1">
                        <button type="button" className="inline-flex items-center gap-0.5 text-[10px] text-primary hover:underline" onClick={() => goLinked("purchase", r.INV_ITEM_NBR)}>采购<ArrowRight className="h-2.5 w-2.5" /></button>
                        <button type="button" className="inline-flex items-center gap-0.5 text-[10px] text-primary hover:underline" onClick={() => goLinked("shipment", r.INV_ITEM_NBR)}>出货<ArrowRight className="h-2.5 w-2.5" /></button>
                      </div>
                    </td>
                    <td className="max-w-[200px] truncate px-2 py-1.5" title={r.INV_ITEM_DESC}>{r.INV_ITEM_DESC || "-"}</td>
                    <td className="max-w-[140px] truncate px-2 py-1.5 text-muted-foreground" title={r.INV_ITEM_SPEC}>{r.INV_ITEM_SPEC || "-"}</td>
                    <td className="px-2 py-1.5">{r.INV_WHS_NBR || "-"}</td>
                    <td className={`px-2 py-1.5 text-right font-semibold ${qty > 0 ? "text-emerald-700" : ""}`}>{fmtQty(r.INV_QTY)}</td>
                    <td className="px-2 py-1.5 text-right">{fmtQty(r.INV_ALLOCATE)}</td>
                    <td className="px-2 py-1.5 text-right font-medium">{fmtQty(qty - alloc)}</td>
                    <td className="px-2 py-1.5 text-right">{fmtMoney(r.INV_LAST_PRICE)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "purchase" ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="bg-table-header"><tr>
              <th className="px-2 py-2 text-left font-medium">采购单号</th><th className="px-2 py-2 text-left font-medium">采购日期</th>
              <th className="px-2 py-2 text-left font-medium">供应商</th><th className="px-2 py-2 text-left font-medium">料号</th>
              <th className="px-2 py-2 text-left font-medium">品名</th><th className="px-2 py-2 text-right font-medium">数量</th>
              <th className="px-2 py-2 text-right font-medium">单价</th><th className="px-2 py-2 text-right font-medium">已到货</th>
              <th className="px-2 py-2 text-left font-medium">到货日期</th><th className="px-2 py-2 text-left font-medium">状态</th>
            </tr></thead>
            <tbody>
              {items.map((item) => {
                const r = item.raw || {};
                const qty = Number(r.PUR_ITEM_QTY || 0), received = Number(r.PUR_REV_QTY || 0);
                return (
                  <tr key={item.id} className="border-t hover:bg-table-row-hover">
                    <td className="px-2 py-1.5 font-mono text-[11px]">{r.PUR_PO_NBR}</td>
                    <td className="px-2 py-1.5">{fmtDate(r.PUR_INDATE)}</td>
                    <td className="px-2 py-1.5">{r.PUR_VEN_NBR || "-"}</td>
                    <td className="max-w-[140px] truncate px-2 py-1.5 font-mono text-[11px]" title={r.PUR_ITEM_NBR}>{r.PUR_ITEM_NBR}</td>
                    <td className="max-w-[180px] truncate px-2 py-1.5" title={r.INV_ITEM_DESC}>{r.INV_ITEM_DESC || "-"}</td>
                    <td className="px-2 py-1.5 text-right">{fmtQty(r.PUR_ITEM_QTY)}</td>
                    <td className="px-2 py-1.5 text-right">{fmtMoney(r.PUR_ITEM_PRICE)}</td>
                    <td className={`px-2 py-1.5 text-right ${received >= qty && qty > 0 ? "text-emerald-700" : "text-amber-700"}`}>{fmtQty(r.PUR_REV_QTY)}</td>
                    <td className="px-2 py-1.5">{fmtDate(r.PUR_REV_DATE)}</td>
                    <td className="px-2 py-1.5">{r.PUR_CLOSE === "Y" ? "已关闭" : received >= qty && qty > 0 ? "已到货" : "在途"}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab === "shipment" ? (
        <div className="overflow-x-auto rounded-lg border">
          <table className="w-full text-xs">
            <thead className="bg-table-header"><tr>
              <th className="px-2 py-2 text-left font-medium">单号</th><th className="px-2 py-2 text-left font-medium">日期</th>
              <th className="px-2 py-2 text-left font-medium">客户编号</th><th className="px-2 py-2 text-left font-medium">送货客户</th>
              <th className="px-2 py-2 text-left font-medium">料号</th><th className="px-2 py-2 text-left font-medium">品名</th>
              <th className="px-2 py-2 text-right font-medium">数量</th><th className="px-2 py-2 text-right font-medium">单价</th>
            </tr></thead>
            <tbody>
              {items.map((item) => {
                const r = item.raw || {};
                return (
                  <tr key={item.id} className="border-t hover:bg-table-row-hover">
                    <td className="px-2 py-1.5 font-mono text-[11px]">{r.NOT_NBR}</td>
                    <td className="px-2 py-1.5">{fmtDate(r.KEYIN_DATE)}</td>
                    <td className="px-2 py-1.5">
                      {r.CUS_NBR ? (
                        <button type="button" className="font-mono text-[11px] text-primary hover:underline" onClick={() => goLinked("customers", r.CUS_NBR)}>{r.CUS_NBR}</button>
                      ) : "-"}
                    </td>
                    <td className="max-w-[200px] truncate px-2 py-1.5" title={r.SEND_FN}>{r.SEND_FN || "-"}</td>
                    <td className="max-w-[140px] truncate px-2 py-1.5 font-mono text-[11px]" title={r.ITEM_NBR}>{r.ITEM_NBR || "-"}</td>
                    <td className="max-w-[180px] truncate px-2 py-1.5" title={r.INV_ITEM_DESC}>{r.INV_ITEM_DESC || "-"}</td>
                    <td className="px-2 py-1.5 text-right">{fmtQty(r.QTY)}</td>
                    <td className="px-2 py-1.5 text-right">{fmtMoney(r.PRICE)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : null}

      {tab !== "employees" && tab !== "outbox" && !items.length && !loading ? <div className="py-6 text-center text-sm text-muted-foreground">无数据{tab === "inventory" && onlyInStock ? "（当前仅显示有货料件，可取消勾选看全部）" : "，请调整关键字"}</div> : null}

      {tab !== "employees" && tab !== "outbox" ? (
      <div className="flex items-center justify-between text-xs text-muted-foreground">
        <span>共 {total} 条 · 第 {page} / {Math.max(1, Math.ceil(total / pageSize))} 页</span>
        <div className="flex gap-1.5">
          <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page <= 1 || loading} onClick={() => void loadItems(tab, keyword, page - 1, onlyInStock)}>上一页</Button>
          <Button variant="outline" size="sm" className="h-7 text-xs" disabled={page * pageSize >= total || loading} onClick={() => void loadItems(tab, keyword, page + 1, onlyInStock)}>下一页</Button>
        </div>
      </div>
      ) : null}

      {tab === "outbox" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {(["pending", "running", "success", "failed"] as const).map((s) => (
              <span key={s} className={`rounded-md border px-2 py-1 font-medium ${s === "failed" && (outbox.stats.failed || 0) > 0 ? "border-rose-200 bg-rose-50 text-rose-700" : s === "pending" && (outbox.stats.pending || 0) > 0 ? "border-sky-200 bg-sky-50 text-sky-700" : "text-muted-foreground"}`}>
                {{ pending: "待同步", running: "同步中", success: "已同步", failed: "失败" }[s]} {outbox.stats[s] || 0}
              </span>
            ))}
            <span className="flex-1" />
            {(outbox.stats.failed || 0) > 0 ? (
              <Button variant="outline" size="sm" className="h-7 text-xs" disabled={outboxBusy !== null} onClick={() => void replayOutbox("all")}>
                {outboxBusy === "all" ? "重放中…" : `重放全部失败（${outbox.stats.failed}）`}
              </Button>
            ) : null}
            <Button variant="outline" size="sm" className="h-7 text-xs" disabled={outboxLoading} onClick={() => void loadOutbox()}>刷新</Button>
          </div>
          {!outbox.items.length && !outboxLoading ? (
            <div className="py-6 text-center text-sm text-muted-foreground">暂无同步任务（ERP 链路中断时提交成功的回写任务会在此排队）</div>
          ) : (
            <div className="overflow-x-auto rounded-lg border">
              <table className="w-full text-xs">
                <thead><tr className="border-b bg-muted/50 text-left">
                  <th className="px-3 py-2 font-medium">任务</th><th className="px-3 py-2 font-medium">单据</th>
                  <th className="px-3 py-2 font-medium">状态</th><th className="px-3 py-2 font-medium">次数</th>
                  <th className="px-3 py-2 font-medium">下次重试</th><th className="px-3 py-2 font-medium">结果/错误</th>
                  <th className="px-3 py-2 font-medium">操作</th>
                </tr></thead>
                <tbody>
                  {outbox.items.map((it: any) => (
                    <tr key={it.id} className="border-b last:border-0">
                      <td className="px-3 py-2 font-mono">#{it.id} {{ cal_complete: "完工回写", ctl_generate: "控制号", ctl_void: "作废同步" }[it.taskType as string] || it.taskType}</td>
                      <td className="px-3 py-2">{it.taskType === "cal_complete" ? `工单 #${it.refId}` : `MR #${it.refId}`}</td>
                      <td className="px-3 py-2">
                        <span className={`rounded border px-1.5 py-0.5 ${it.status === "failed" ? "border-rose-200 bg-rose-50 text-rose-700" : it.status === "success" ? "border-emerald-200 bg-emerald-50 text-emerald-700" : it.status === "running" ? "border-amber-200 bg-amber-50 text-amber-700" : "border-sky-200 bg-sky-50 text-sky-700"}`}>
                          {{ pending: "待同步", running: "同步中", success: "已同步", failed: "失败" }[it.status as string] || it.status}
                        </span>
                      </td>
                      <td className="px-3 py-2">{it.attempts}/{it.maxAttempts}</td>
                      <td className="px-3 py-2 whitespace-nowrap">{it.status === "pending" && it.nextRetryAt ? new Date(it.nextRetryAt).toLocaleString("zh-CN", { hour12: false }) : "-"}</td>
                      <td className="max-w-[260px] truncate px-3 py-2" title={it.lastError || ""}>{it.resultRef ? `单号 ${it.resultRef}` : it.lastError || "-"}</td>
                      <td className="px-3 py-2">
                        {it.status === "failed" ? (
                          <Button variant="outline" size="sm" className="h-7 text-xs" disabled={outboxBusy !== null} onClick={() => void replayOutbox(it.id)}>
                            {outboxBusy === it.id ? "…" : "重放"}
                          </Button>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : null}

      {tab !== "outbox" ? (
      <ErpAlignDrawer open={alignOpen} onClose={() => setAlignOpen(false)} />
      ) : null}
    </div>
  );
}
