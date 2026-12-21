import { useEffect, useState } from "react";
import { Link2, Link2Off } from "lucide-react";
import { api } from "@/services/api";

/**
 * 客户详情「ERP 档案对照」区块（M1 spec v2）：
 * 绑定只做映射不覆盖 OMS 字段；并排展示 ERP 镜像档案供人工对照，改名/改地址走人工确认。
 */
export default function ErpCustomerPanel({ omsCustomerId, omsName }: { omsCustomerId: number | string; omsName?: string }) {
  const [data, setData] = useState<any>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get(`/erp/customer-binding/${omsCustomerId}`)
      .then((res) => { if (!cancelled) setData(res); })
      .catch(() => { if (!cancelled) setData(null); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [omsCustomerId]);

  if (loading) return <div className="px-4 py-3 text-xs text-muted-foreground">ERP 档案读取中…</div>;
  if (!data) return null;

  const raw = data.profile?.raw || null;
  const rows: Array<{ label: string; erp: string | null }> = raw ? [
    { label: "客户全称", erp: data.profile?.cusName || null },
    { label: "简称", erp: raw.CUS_SN || null },
    { label: "地址", erp: raw.CUS_ADD1 || null },
    { label: "联系人", erp: raw.CUS_CONN || null },
    { label: "电话", erp: raw.CUS_TEL1 || null },
    { label: "税号", erp: raw.CUS_TAXNO || null },
  ] : [];

  return (
    <div className="border-t border-border/60 px-4 py-3">
      <div className="mb-2 flex items-center gap-2 text-xs font-semibold text-muted-foreground">
        {data.bound ? <Link2 className="h-3.5 w-3.5 text-primary" /> : <Link2Off className="h-3.5 w-3.5" />}
        ERP 档案对照
        {data.bound ? <span className="font-mono font-normal">（{data.erpCustomerNo}）</span> : null}
      </div>
      {!data.bound ? (
        <div className="text-xs text-muted-foreground">未绑定 ERP 客户。可在「ERP 速查 → 客户对齐管理」中绑定，绑定仅建立映射，不会改动 OMS 现有字段{omsName ? `（${omsName}）` : ""}。</div>
      ) : !raw ? (
        <div className="text-xs text-amber-700">已绑定 {data.erpCustomerNo}，但镜像层暂无该客户档案（等待下次同步）。</div>
      ) : (
        <div className="space-y-1">
          {rows.map((r) => (
            <div key={r.label} className="flex gap-2 text-xs">
              <span className="w-16 shrink-0 text-muted-foreground">{r.label}</span>
              <span className="min-w-0 break-all">{r.erp || "-"}</span>
            </div>
          ))}
          <div className="pt-1 text-[10px] text-muted-foreground">
            ERP 镜像数据截至 {data.profile?.lastSyncedAt ? new Date(data.profile.lastSyncedAt).toLocaleString("zh-CN") : "-"}；如需以 ERP 为准修改 OMS 字段，请人工核对后编辑。
          </div>
        </div>
      )}
    </div>
  );
}
