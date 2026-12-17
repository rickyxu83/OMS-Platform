// 客户天眼查资讯抽屉
// 展示缓存的工商资料 + 风险总览 + 舆情；查看 0 消耗，手动刷新走免费额度（risk 1 次 / full 3 次）
import { useCallback, useEffect, useState } from "react";
import { AlertTriangle, ExternalLink, MapPin, Navigation, Phone, RefreshCw, ShieldAlert, ShieldCheck } from "lucide-react";
import {
  DetailDrawer,
  DetailDrawerAside,
  DetailDrawerBody,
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
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { TycLogo } from "@/components/TycLogo";
import { api } from "@/services/api";
import { formatDate } from "@/lib/format";
import { buildAmapSearchUrl, buildTelHref } from "@/lib/detail-links";
import { cn } from "@/lib/utils";
import { toast } from "sonner";

type Profile = {
  companyName?: string | null;
  creditCode?: string | null;
  legalPerson?: string | null;
  registeredCapital?: string | null;
  actualCapital?: string | null;
  foundDate?: string | null;
  businessTerm?: string | null;
  regStatus?: string | null;
  companyType?: string | null;
  industry?: string | null;
  socialStaffNum?: number | null;
  staffRange?: string | null;
  tags?: string | null;
  parentCompany?: string | null;
  regInstitute?: string | null;
  website?: string | null;
  phone?: string | null;
  email?: string | null;
  address?: string | null;
  businessScope?: string | null;
  profileText?: string | null;
  tycUrl?: string | null;
  risk?: { toolRisks?: { level: string; type: string; count: number }[]; warnings?: { level: string; type: string; count: number }[]; fetchedAt?: string } | null;
  changedFields?: string[];
  fetchedAt?: string | null;
};

type NewsItem = { id: number; title: string; url?: string | null; sourceName?: string | null; publishedAt?: string | null };

export function CustomerProfileDialog({
  customerId,
  customerName,
  open,
  onOpenChange,
}: {
  customerId: number | null;
  customerName?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const [profile, setProfile] = useState<Profile | null>(null);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState<null | "risk" | "full">(null);
  const [quotaBlocked, setQuotaBlocked] = useState(false);

  const load = useCallback(async () => {
    if (!customerId) return;
    setLoading(true);
    try {
      const [p, n] = await Promise.all([
        api.get(`/customers/${customerId}/profile`).catch(() => null),
        api.get(`/customers/news?customerId=${customerId}&days=90&limit=5`).catch(() => null),
      ]);
      setProfile(p?.profile || null);
      setNews(n?.items || []);
    } finally {
      setLoading(false);
    }
  }, [customerId]);

  useEffect(() => {
    if (open && customerId) {
      setQuotaBlocked(false);
      load();
    }
    if (!open) {
      setProfile(null);
      setNews([]);
    }
  }, [open, customerId, load]);

  const refresh = async (mode: "risk" | "full") => {
    if (!customerId) return;
    setRefreshing(mode);
    try {
      const res = await api.post(`/customers/${customerId}/profile/refresh`, { mode });
      toast.success(mode === "risk" ? "风险总览已刷新" : "客户资讯已全量刷新");
      if (res?.profile) {
        await load();
      }
    } catch (err: any) {
      const msg = err?.message || "刷新失败";
      if (/额度|quota/i.test(msg)) setQuotaBlocked(true);
      toast.error(msg);
    } finally {
      setRefreshing(null);
    }
  };

  const cf = new Set(profile?.changedFields || []);
  const toolRisks = profile?.risk?.toolRisks || [];
  const warnings = profile?.risk?.warnings || [];
  const hasHighRisk = toolRisks.some((r) => r.level === "高风险");
  const tagList = (profile?.tags || "").split(";").map((s) => s.trim()).filter(Boolean);
  const tycSearchUrl = profile?.tycUrl || `https://www.tianyancha.com/search?key=${encodeURIComponent(customerName || "")}`;
  const phoneHref = buildTelHref(profile?.phone);
  const addressHref = buildAmapSearchUrl(profile?.address, profile?.companyName || customerName);

  const highlightClass = (key: string) =>
    cf.has(key) ? "rounded-md bg-amber-500/10 px-1.5 py-0.5 -mx-1.5 ring-1 ring-amber-500/30" : undefined;

  return (
    <DetailDrawer open={open} onOpenChange={onOpenChange}>
      <DetailDrawerContent size="lg">
        <DetailDrawerHeader>
          <DetailDrawerTitle className="flex items-center gap-2">
            <TycLogo className="h-5 w-5 shrink-0" hasData={!!profile} />
            <span className="truncate">{customerName || "客户资讯"}</span>
          </DetailDrawerTitle>
          <DetailDrawerDescription>
            天眼查企业资讯{profile?.fetchedAt ? ` · 更新于 ${formatDate(profile.fetchedAt)}` : ""}
          </DetailDrawerDescription>
        </DetailDrawerHeader>

        {loading || !profile ? (
          <DetailDrawerBody>
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <span className="btn-loader" aria-hidden="true" />
                加载企业资讯中…
              </div>
            ) : (
              <DetailDrawerSection>
                <div className="rounded-lg border border-dashed border-border px-4 py-8 text-center text-sm text-muted-foreground">
                  暂无缓存数据。点击下方「全量刷新」实时查询（消耗 3 次免费额度）。
                </div>
              </DetailDrawerSection>
            )}
          </DetailDrawerBody>
        ) : (
          <DetailDrawerSplit>
            {/* 左主内容栏：风险总览、经营范围与简介、近期舆情 */}
            <DetailDrawerMain>
              <DetailDrawerSection
                title="风险总览"
                extra={profile.risk?.fetchedAt ? formatDate(profile.risk.fetchedAt) : undefined}
                className={cn(
                  hasHighRisk
                    ? "bg-destructive/5"
                    : toolRisks.length
                      ? "bg-amber-500/5"
                      : "bg-emerald-500/5",
                )}
              >
                <div className="flex items-center gap-2 text-sm font-medium text-foreground">
                  {hasHighRisk ? (
                    <ShieldAlert className="h-4 w-4 shrink-0 text-destructive" />
                  ) : toolRisks.length ? (
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
                  ) : (
                    <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-600 dark:text-emerald-400" />
                  )}
                  <span>
                    {hasHighRisk
                      ? "存在高风险记录，请重点关注"
                      : toolRisks.length
                        ? `共 ${toolRisks.length} 类风险提示`
                        : profile.risk
                          ? "暂无实质风险记录"
                          : "尚未查询过风险，点击下方「刷风险」获取（1 次额度）"}
                  </span>
                </div>
                {toolRisks.length ? (
                  <div className="mt-2.5 flex flex-wrap gap-1.5">
                    {toolRisks.map((r, i) => (
                      <Badge
                        key={i}
                        variant={r.level === "高风险" ? "destructive" : "secondary"}
                        className={r.level === "高风险" ? "" : "bg-amber-500/15 text-amber-800 dark:text-amber-300"}
                      >
                        {r.type} × {r.count}
                      </Badge>
                    ))}
                  </div>
                ) : null}
                {warnings.length ? (
                  <div className="mt-2 text-xs leading-5 text-muted-foreground">
                    预警提醒：{warnings.map((w) => `${w.type}×${w.count}`).join("、")}（多为股东工商变更，供参考）
                  </div>
                ) : null}
              </DetailDrawerSection>

              {(profile.businessScope || profile.profileText) ? (
                <DetailDrawerSection title="经营与简介">
                  <div className="space-y-3 text-xs leading-6 text-muted-foreground">
                    {profile.businessScope ? (
                      <div>
                        <div className="mb-1 text-[11px] font-semibold text-foreground/80">经营范围</div>
                        <p className="rounded-lg border border-border/60 bg-table-header/35 px-3 py-2.5 text-foreground/85">{profile.businessScope}</p>
                      </div>
                    ) : null}
                    {profile.profileText ? (
                      <div>
                        <div className="mb-1 text-[11px] font-semibold text-foreground/80">企业简介</div>
                        <p className="rounded-lg border border-border/60 bg-table-header/35 px-3 py-2.5 text-foreground/85">{profile.profileText}</p>
                      </div>
                    ) : null}
                  </div>
                </DetailDrawerSection>
              ) : null}

              {news.length ? (
                <DetailDrawerSection title={`近期舆情（90 天 · ${news.length}）`}>
                  <div className="divide-y divide-border/60">
                    {news.map((n) => (
                      <div key={n.id} className="py-2 first:pt-0 last:pb-0">
                        {n.url ? (
                          <a href={n.url} target="_blank" rel="noopener noreferrer" className="text-sm font-medium text-primary hover:underline">
                            {n.title}
                          </a>
                        ) : (
                          <div className="text-sm font-medium text-foreground">{n.title}</div>
                        )}
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {n.sourceName || "舆情来源"}{n.publishedAt ? ` · ${formatDate(n.publishedAt)}` : ""}
                        </div>
                      </div>
                    ))}
                  </div>
                </DetailDrawerSection>
              ) : null}
            </DetailDrawerMain>

            {/* 右侧属性栏：工商登记信息与企业标签 */}
            <DetailDrawerAside>
              <DetailDrawerSection title="工商登记信息" className="md:px-5">
                <DetailDrawerGrid cols={2}>
                  <DetailDrawerField label="注册名" value={profile.companyName} fullWidth className={highlightClass("company_name")} />
                  <DetailDrawerField label="统一社会信用代码" value={profile.creditCode} tabular fullWidth />
                  <DetailDrawerField label="法定代表人" value={profile.legalPerson} className={highlightClass("legal_person")} />
                  <DetailDrawerField label="登记状态" value={profile.regStatus} className={highlightClass("reg_status")} />
                  <DetailDrawerField label="注册资本" value={profile.registeredCapital} className={highlightClass("registered_capital")} />
                  <DetailDrawerField label="实缴资本" value={profile.actualCapital} />
                  <DetailDrawerField label="成立日期" value={profile.foundDate} tabular className={highlightClass("found_date")} />
                  <DetailDrawerField label="营业期限" value={profile.businessTerm} />
                  <DetailDrawerField label="企业类型" value={profile.companyType} className={highlightClass("company_type")} />
                  <DetailDrawerField label="所属行业" value={profile.industry} className={highlightClass("industry")} />
                  <DetailDrawerField
                    label="社保人数"
                    value={profile.socialStaffNum != null ? `${profile.socialStaffNum} 人${profile.staffRange ? `（${profile.staffRange}）` : ""}` : null}
                    className={highlightClass("social_staff_num")}
                  />
                  <DetailDrawerField label="母公司 / 集团" value={profile.parentCompany} />
                  <DetailDrawerField label="登记机关" value={profile.regInstitute} fullWidth />
                  {profile.phone ? (
                    <DetailDrawerField
                      label="联系电话"
                      className={highlightClass("phone")}
                      value={
                        phoneHref ? (
                          <a href={phoneHref} className="inline-flex items-center gap-1 font-medium text-primary hover:underline">
                            <Phone className="h-3.5 w-3.5 shrink-0" />
                            <span className="tabular-nums">{profile.phone}</span>
                          </a>
                        ) : profile.phone
                      }
                    />
                  ) : null}
                  <DetailDrawerField label="邮箱" value={profile.email} />
                  {profile.website ? (
                    <DetailDrawerField
                      label="官网"
                      fullWidth
                      value={
                        <a
                          href={profile.website.startsWith("http") ? profile.website : `https://${profile.website}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="text-primary hover:underline"
                        >
                          {profile.website}
                        </a>
                      }
                    />
                  ) : null}
                  {profile.address ? (
                    <DetailDrawerField
                      label="注册地址"
                      fullWidth
                      className={highlightClass("address")}
                      value={
                        addressHref ? (
                          <a
                            href={addressHref}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="group inline-flex items-start gap-1.5 text-foreground hover:text-primary"
                          >
                            <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-primary" />
                            <span className="underline-offset-4 group-hover:underline">{profile.address}</span>
                            <Navigation className="mt-0.5 h-3 w-3 shrink-0 text-muted-foreground group-hover:text-primary" />
                          </a>
                        ) : profile.address
                      }
                    />
                  ) : null}
                </DetailDrawerGrid>

                {tagList.length ? (
                  <div className="mt-3 flex flex-wrap gap-1.5 border-t border-border/60 pt-3">
                    {tagList.map((t) => (
                      <Badge key={t} variant="outline" className="text-xs font-normal">
                        {t}
                      </Badge>
                    ))}
                  </div>
                ) : null}
              </DetailDrawerSection>
            </DetailDrawerAside>
          </DetailDrawerSplit>
        )}

        <DetailDrawerFooter className="justify-between">
          <a href={tycSearchUrl} target="_blank" rel="noopener noreferrer">
            <Button variant="outline" size="sm">
              <ExternalLink className="mr-1.5 h-3.5 w-3.5" />
              官网完整信息
            </Button>
          </a>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {quotaBlocked ? <span className="text-xs text-amber-600 dark:text-amber-400">今日额度已用完</span> : null}
            <Button
              variant="outline"
              size="sm"
              disabled={refreshing !== null || quotaBlocked || !profile}
              onClick={() => refresh("risk")}
              title="只刷新风险总览（1 次免费额度）"
            >
              {refreshing === "risk" ? <span className="btn-loader btn-loader-sm mr-1.5" aria-hidden="true" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
              刷风险（1 次）
            </Button>
            <Button
              size="sm"
              disabled={refreshing !== null || quotaBlocked}
              onClick={() => refresh("full")}
              title="工商登记 + 企业简介 + 风险总览（3 次免费额度）"
            >
              {refreshing === "full" ? <span className="btn-loader btn-loader-sm mr-1.5" aria-hidden="true" /> : <RefreshCw className="mr-1.5 h-3.5 w-3.5" />}
              全量刷新（3 次）
            </Button>
          </div>
        </DetailDrawerFooter>
      </DetailDrawerContent>
    </DetailDrawer>
  );
}
