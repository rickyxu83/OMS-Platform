import { useCallback, useEffect, useMemo, useState } from "react";
import { Check, Play, ThumbsUp, X } from "lucide-react";
import { api } from "@/services/api";
import { Button } from "@/components/ui/button";
import {
  DetailDrawer,
  DetailDrawerBody,
  DetailDrawerContent,
  DetailDrawerDescription,
  DetailDrawerFooter,
  DetailDrawerHeader,
  DetailDrawerTitle,
} from "@/components/ui/detail-drawer";
import { toast } from "sonner";

/**
 * ERP 客户对齐抽屉（M1 v2，徐 2026-12-21：普通用户必须能直接判断）。
 * 同一 OMS 客户的多个 ERP 候选并排展示完整业务档案（状态/应收/最近业务/税号/地址），
 * 差异字段高亮，系统按规则给「推荐」徽章与理由，普通用户照推荐确认即可。
 */

interface AlignItem {
  id: number;
  erpCustomerNo: string;
  erpName: string;
  omsCustomerId: number | null;
  omsName: string | null;
  omsAddress: string | null;
  matchType: "exact" | "fuzzy" | "none";
  score: number | null;
  erpAddress: string | null;
  erpRaw: Record<string, any> | null;
}

/** 候选评分与理由（普通用户口径：在用/有应收/最近有业务/新税号） */
function evaluateCandidate(item: AlignItem): { score: number; reasons: string[]; statusLabel: string; inUse: boolean } {
  const raw = item.erpRaw || {};
  const reasons: string[] = [];
  let score = 0;
  const inUse = String(raw.CUS_STATUS ?? "") === "1";
  const statusLabel = !raw.CUS_STATUS ? "未知" : inUse ? "在用" : "停用/旧档";
  if (inUse) { score += 50; reasons.push("在用"); }
  const arAmt = Number(raw.CUS_AR_AMT || 0);
  if (arAmt > 0) { score += 20; reasons.push(`应收 ¥${arAmt.toLocaleString()}`); }
  const lastDate = raw.CUS_LASTD ? new Date(raw.CUS_LASTD) : null;
  if (lastDate && !Number.isNaN(lastDate.getTime()) && Date.now() - lastDate.getTime() < 730 * 86400000) {
    score += 20;
    reasons.push(`最近业务 ${lastDate.getFullYear()}-${String(lastDate.getMonth() + 1).padStart(2, "0")}`);
  }
  if (/^[0-9A-Z]{18}$/.test(String(raw.CUS_TAXNO || ""))) { score += 10; reasons.push("新版 18 位税号"); }
  return { score, reasons, statusLabel, inUse };
}

function formatDate(value: any) {
  if (!value) return "-";
  const d = new Date(value);
  return Number.isNaN(d.getTime()) ? "-" : d.toLocaleDateString("zh-CN");
}

function formatMoney(value: any) {
  const n = Number(value || 0);
  return n > 0 ? `¥${n.toLocaleString()}` : "-";
}

export default function ErpAlignDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [items, setItems] = useState<AlignItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [running, setRunning] = useState(false);
  const [busyId, setBusyId] = useState<number | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res: any = await api.get("/erp/align?status=pending");
      setItems(Array.isArray(res?.items) ? res.items : []);
    } catch {
      setItems([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { if (open) void load(); }, [open, load]);

  /** 按 OMS 候选分组：同组即同一 OMS 客户的多个 ERP 候选，并排对照 */
  const groups = useMemo(() => {
    const map = new Map<string, AlignItem[]>();
    for (const item of items) {
      const key = String(item.omsCustomerId ?? `erp-${item.erpCustomerNo}`);
      if (!map.has(key)) map.set(key, []);
      map.get(key)!.push(item);
    }
    return [...map.values()].map((members) => {
      const evaluated = members.map((m) => ({ item: m, eval: evaluateCandidate(m) }));
      const best = Math.max(...evaluated.map((e) => e.eval.score));
      const bestCount = evaluated.filter((e) => e.eval.score === best && best > 0).length;
      return evaluated.map((e) => ({ ...e, recommended: bestCount === 1 && e.eval.score === best && best > 0 }));
    });
  }, [items]);

  const runAlign = async () => {
    setRunning(true);
    try {
      const res: any = await api.post("/erp/align/run", {});
      toast.success(`对齐完成：共 ${res.total} 家待对齐，自动绑定 ${res.autoBound}、模糊待确认 ${res.fuzzy}、无匹配 ${res.noMatch}、一对多挂起 ${res.suspended}`);
      await load();
    } catch (err: any) {
      toast.error(err?.message || "对齐分析失败");
    } finally {
      setRunning(false);
    }
  };

  const review = async (id: number, action: "confirm" | "reject") => {
    setBusyId(id);
    try {
      await api.post(`/erp/align/${id}`, { action });
      toast.success(action === "confirm" ? "已确认绑定" : "已拒绝（永久跳过该组合）");
      await load();
    } catch (err: any) {
      toast.error(err?.message || "操作失败");
    } finally {
      setBusyId(null);
    }
  };

  /** 组内某字段是否存在差异（差异字段高亮提示） */
  const fieldDiffers = (members: Array<{ item: AlignItem }>, getter: (item: AlignItem) => any) => {
    if (members.length < 2) return false;
    const values = new Set(members.map((m) => String(getter(m.item) ?? "")));
    return values.size > 1;
  };

  return (
    <DetailDrawer open={open} onOpenChange={(o) => !o && onClose()}>
      <DetailDrawerContent size="md">
        <DetailDrawerHeader>
          <DetailDrawerTitle>ERP 客户对齐（待确认 {items.length} 项）</DetailDrawerTitle>
          <DetailDrawerDescription>
            对照两侧档案判断同一家：看状态（在用/停用）、应收余额、最近业务日期、税号与地址；差异字段已标色，系统会给「推荐」及理由，照推荐确认即可。
          </DetailDrawerDescription>
        </DetailDrawerHeader>
        <DetailDrawerBody>
          <div className="px-4 py-3">
            <Button size="sm" className="gap-1" disabled={running} onClick={() => void runAlign()}>
              <Play className="h-3.5 w-3.5" />{running ? "分析中…" : "运行首次对齐分析"}
            </Button>
          </div>
          <div className="space-y-3 px-4 pb-4">
            {groups.map((members, gi) => {
              const first = members[0].item;
              const statusDiff = fieldDiffers(members, (i) => i.erpRaw?.CUS_STATUS);
              const arDiff = fieldDiffers(members, (i) => Number(i.erpRaw?.CUS_AR_AMT || 0));
              const lastDiff = fieldDiffers(members, (i) => i.erpRaw?.CUS_LASTD);
              const taxDiff = fieldDiffers(members, (i) => i.erpRaw?.CUS_TAXNO);
              return (
                <div key={gi} className="rounded-lg border">
                  {/* 组头：OMS 侧档案 */}
                  <div className="border-b bg-muted/30 px-3 py-2">
                    <div className="text-[11px] text-muted-foreground">OMS 客户</div>
                    <div className="text-sm font-medium">{first.omsName || "（未指定 OMS 客户）"}</div>
                    {first.omsAddress ? <div className="mt-0.5 text-[11px] text-muted-foreground">{first.omsAddress}</div> : null}
                  </div>
                  {/* 组内 ERP 候选：完整档案并排对照 */}
                  <div className={`grid gap-2 p-2 ${members.length > 1 ? "sm:grid-cols-2" : ""}`}>
                    {members.map(({ item, eval: ev, recommended }) => (
                      <div key={item.id} className={`rounded-lg border px-3 py-2 ${recommended ? "border-emerald-400 bg-emerald-50/40" : ""}`}>
                        <div className="flex items-center justify-between gap-2">
                          <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${ev.inUse ? "bg-emerald-100 text-emerald-800" : "bg-muted text-muted-foreground"}`}>
                            {ev.statusLabel}
                          </span>
                          {recommended ? (
                            <span className="inline-flex items-center gap-1 rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-medium text-white">
                              <ThumbsUp className="h-3 w-3" />推荐
                            </span>
                          ) : null}
                        </div>
                        <div className="mt-1 text-sm font-medium">{item.erpName}</div>
                        <div className="font-mono text-[11px] text-muted-foreground">{item.erpCustomerNo}</div>
                        <div className="mt-1.5 space-y-1 text-[11px]">
                          <div className="flex gap-2"><span className="w-16 shrink-0 text-muted-foreground">简称</span><span>{item.erpRaw?.CUS_SN || "-"}</span></div>
                          <div className={`flex gap-2 ${taxDiff ? "font-semibold text-primary" : ""}`}><span className="w-16 shrink-0 text-muted-foreground">税号</span><span className="break-all">{item.erpRaw?.CUS_TAXNO || "-"}</span></div>
                          <div className={`flex gap-2 ${arDiff ? "font-semibold text-primary" : ""}`}><span className="w-16 shrink-0 text-muted-foreground">应收余额</span><span>{formatMoney(item.erpRaw?.CUS_AR_AMT)}</span></div>
                          <div className={`flex gap-2 ${lastDiff ? "font-semibold text-primary" : ""}`}><span className="w-16 shrink-0 text-muted-foreground">最近业务</span><span>{formatDate(item.erpRaw?.CUS_LASTD)}</span></div>
                          <div className="flex gap-2"><span className="w-16 shrink-0 text-muted-foreground">建档日期</span><span>{formatDate(item.erpRaw?.CREATE_DATE)}</span></div>
                          <div className="flex gap-2"><span className="w-16 shrink-0 text-muted-foreground">地址</span><span className="break-all">{item.erpAddress || "（ERP 无地址）"}</span></div>
                          {statusDiff ? <div className="text-[10px] text-muted-foreground">（状态在同组候选间不同，优先选在用档）</div> : null}
                        </div>
                        {recommended && ev.reasons.length ? (
                          <div className="mt-1.5 rounded bg-emerald-100/70 px-2 py-1 text-[11px] text-emerald-800">推荐理由：{ev.reasons.join(" · ")}</div>
                        ) : null}
                        <div className="mt-2 flex justify-end gap-1.5">
                          <Button size="sm" variant={recommended ? "default" : "outline"} className="h-7 gap-1 text-xs" disabled={busyId === item.id} onClick={() => void review(item.id, "confirm")}>
                            <Check className="h-3 w-3" />确认绑定
                          </Button>
                          <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-muted-foreground" disabled={busyId === item.id} onClick={() => void review(item.id, "reject")}>
                            <X className="h-3 w-3" />拒绝
                          </Button>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
            {!items.length && !loading ? (
              <div className="py-8 text-center text-sm text-muted-foreground">无待确认项。点上方「运行首次对齐分析」生成清单。</div>
            ) : null}
          </div>
        </DetailDrawerBody>
        <DetailDrawerFooter>
          <Button variant="outline" onClick={onClose}>关闭</Button>
        </DetailDrawerFooter>
      </DetailDrawerContent>
    </DetailDrawer>
  );
}
