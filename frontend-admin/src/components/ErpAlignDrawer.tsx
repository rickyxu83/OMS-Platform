import { useCallback, useEffect, useState } from "react";
import { Check, Play, X } from "lucide-react";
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
 * ERP 客户对齐抽屉（M1）：首次对齐分析（L1 精确自动绑定 / L2 模糊进清单）+ 人工确认/拒绝。
 * 只绑定现有 OMS 客户，不把 ERP 全量客户灌入主列表。
 */
export default function ErpAlignDrawer({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [items, setItems] = useState<any[]>([]);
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

  return (
    <DetailDrawer open={open} onOpenChange={(o) => !o && onClose()}>
      <DetailDrawerContent size="md">
        <DetailDrawerHeader>
          <DetailDrawerTitle>ERP 客户对齐（待确认 {items.length} 项）</DetailDrawerTitle>
          <DetailDrawerDescription>
            仅对 OMS 现有客户做绑定；L1 名称完全一致自动绑定，模糊/一对多需人工确认；拒绝的组合永久跳过。
          </DetailDrawerDescription>
        </DetailDrawerHeader>
        <DetailDrawerBody>
          <div className="px-4 py-3">
            <Button size="sm" className="gap-1" disabled={running} onClick={() => void runAlign()}>
              <Play className="h-3.5 w-3.5" />{running ? "分析中…" : "运行首次对齐分析"}
            </Button>
          </div>
          <div className="space-y-2 px-4 pb-4">
            {items.map((item) => (
              <div key={item.id} className="rounded-lg border px-3 py-2">
                <div className="flex items-center justify-between gap-2">
                  <span className={`rounded px-1.5 py-0.5 text-[10px] font-medium ${item.matchType === "exact" ? "bg-blue-100 text-blue-800" : "bg-amber-100 text-amber-800"}`}>
                    {item.matchType === "exact" ? "精确·一对多" : "模糊候选"}
                  </span>
                  <span className="text-[10px] text-muted-foreground">评分 {item.score ?? "-"}</span>
                </div>
                <div className="mt-1.5 grid grid-cols-1 gap-1 text-xs sm:grid-cols-2">
                  <div>
                    <div className="text-muted-foreground">ERP 侧</div>
                    <div className="font-medium">{item.erpName}</div>
                    <div className="font-mono text-[11px] text-muted-foreground">{item.erpCustomerNo}</div>
                    <div className="mt-0.5 break-all text-[11px] text-muted-foreground" title={item.erpAddress || ""}>{item.erpAddress || "（ERP 无地址）"}</div>
                  </div>
                  <div>
                    <div className="text-muted-foreground">OMS 候选</div>
                    <div className="font-medium">{item.omsName || "-"}</div>
                    <div className="truncate text-[11px] text-muted-foreground">{item.omsAddress || ""}</div>
                  </div>
                </div>
                <div className="mt-2 flex justify-end gap-1.5">
                  <Button size="sm" variant="outline" className="h-7 gap-1 text-xs" disabled={busyId === item.id} onClick={() => void review(item.id, "confirm")}>
                    <Check className="h-3 w-3" />确认绑定
                  </Button>
                  <Button size="sm" variant="ghost" className="h-7 gap-1 text-xs text-muted-foreground" disabled={busyId === item.id} onClick={() => void review(item.id, "reject")}>
                    <X className="h-3 w-3" />拒绝
                  </Button>
                </div>
              </div>
            ))}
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
