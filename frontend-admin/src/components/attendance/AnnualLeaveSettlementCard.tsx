import { useCallback, useEffect, useState } from "react";
import { ArrowRight, CalendarClock, RefreshCw, TrendingUp } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { EmptyState } from "@/components/EmptyState";
import { ResponsiveCard, ResponsiveList } from "@/components/ResponsiveList";
import { SkeletonList } from "@/components/Skeleton";
import { formatDate, formatDateTime } from "@/lib/format";
import { api } from "@/services/api";
import { days, roleLabel } from "@/pages/attendance-shared";

interface SettlementCarryoverItem {
  employeeId: number;
  employeeName: string;
  username?: string;
  role?: string;
  schemeCode: string;
  schemeLabel: string;
  hireDate: string | null;
  annualLeaveEntitled: boolean;
  annualLeaveEntitledActive: boolean;
  annualLeaveEntitledEffectiveDate: string | null;
  annualLeaveEntitledNote: string;
  annualLeaveCarryoverMode: "normal" | "zero";
  annualLeaveCarryoverModeActive: "normal" | "zero";
  annualLeaveCarryoverEffectiveDate: string | null;
  annualLeaveCarryoverNote: string;
  balanceDays: number;
  priorBalanceDays: number;
  priorExpiredDays: number;
  remainingDays: number;
  rate: number;
  entitledDays?: number | null;
  carryoverCapDays?: number | null;
  resultDays: number;
  mode: "normal" | "zero" | "no_entitlement";
  settled: boolean;
}

interface NextYearTierUpgradeItem {
  employeeId: number;
  employeeName: string;
  username?: string;
  role?: string;
  hireDate: string | null;
  effectiveDate: string;
  currentTierYears: number;
  currentDays: number;
  nextTierYears: number;
  nextDays: number;
  deltaDays: number;
  schemeCode: string;
  schemeLabel: string;
  skippedNoEntitlement: boolean;
  annualLeaveEntitledNote?: string;
}

interface SettlementLogItem {
  id: number;
  employeeId: number;
  employeeName: string;
  action: string;
  settlementYear: number | null;
  delta: number;
  note: string;
  createdAt: string;
  createdByName: string;
}

interface SettlementPreviewPayload {
  year: number;
  nextYear: number;
  summary: {
    employeeCount: number;
    carryoverCount: number;
    zeroedCount: number;
    noEntitlementCount: number;
    totalBalanceDays: number;
    totalPriorExpiredDays: number;
    totalResultDays: number;
    nextYearUpgradeCount: number;
    nextYearUpgradeTotalCount: number;
    nextYearUpgradeDeltaDays: number;
  };
  carryoverItems: SettlementCarryoverItem[];
  nextYearUpgrades: NextYearTierUpgradeItem[];
  recentLogs: SettlementLogItem[];
}

const LOG_ACTION_LABELS: Record<string, string> = {
  annual_grant: "年度自动发放",
  tier_upgrade: "跨档自动补差",
  vintage_expire: "往年未用完作废",
  year_end_carryover: "年末折算结转",
};

/** 区块小标题（jian 验收反馈：同一卡片内三段上下排布一次全展示，不再切换视图） */
function SectionHeading({ title, count }: { title: string; count: number }) {
  return (
    <div className="flex items-center justify-between gap-2 border-b bg-muted/10 px-4 py-2.5">
      <h3 className="text-sm font-medium">{title}</h3>
      <span className="text-xs tabular-nums text-muted-foreground">{count} 条</span>
    </div>
  );
}

/** 年末结转与次年跨档预告（spec 023）：并入现有「员工与余额」页签，同一卡片内依次展示年末结转预览、次年跨档名单与自动发放对账记录 */
export function AnnualLeaveSettlementCard({ refreshKey }: { refreshKey: number }) {
  const [data, setData] = useState<SettlementPreviewPayload | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const payload = await api.get("/attendance/annual-leave-settlement-preview");
      setData(payload as SettlementPreviewPayload);
    } catch {
      // 预览失败不影响主余额控制台使用
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load, refreshKey]);

  const year = data?.year ?? new Date().getFullYear();
  const nextYear = data?.nextYear ?? year + 1;
  const upgrades = data?.nextYearUpgrades || [];
  const carryoverItems = (data?.carryoverItems || []).filter(
    (item) => item.balanceDays > 0 || item.mode !== "normal" || item.settled,
  );
  const recentLogs = data?.recentLogs || [];

  return (
    <Card className="gap-0 overflow-hidden">
      <CardHeader className="border-b bg-muted/20 max-md:px-4 max-md:py-3.5 [.border-b]:max-md:pb-3.5">
        <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between md:gap-4">
          <div className="flex items-start gap-2">
            <CalendarClock className="mt-0.5 size-4 shrink-0 text-primary" />
            <div>
              <CardTitle className="text-base md:text-lg">年末结转与次年跨档预告</CardTitle>
              <CardDescription className="text-xs md:text-sm">
                {year}-12-31 晚先作废往年未用完特休再按折算率结转（清零规则直接归零）；{nextYear}-01-01 自动按档位发放并在年资跨档时自动补差留痕
              </CardDescription>
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {data ? (
              <>
                <Badge variant="secondary">
                  <TrendingUp className="mr-1 size-3" />
                  {nextYear} 跨档 {data.summary.nextYearUpgradeCount} 人（+{days(data.summary.nextYearUpgradeDeltaDays)} 天）
                </Badge>
                <Badge variant="secondary">
                  {year} 预计结转 {days(data.summary.totalResultDays)} 天
                  {data.summary.totalPriorExpiredDays > 0 ? ` · 往年作废 ${days(data.summary.totalPriorExpiredDays)} 天` : ""}
                </Badge>
              </>
            ) : null}
            <Button variant="ghost" size="sm" className="h-8 text-muted-foreground hover:text-foreground" onClick={load} disabled={loading}>
              <RefreshCw className={`size-3.5 ${loading ? "animate-spin" : ""}`} />刷新
            </Button>
          </div>
        </div>
      </CardHeader>

      <CardContent className="p-0">
        {loading && !data ? (
          <div className="p-4">
            <SkeletonList rows={3} columns={5} />
          </div>
        ) : (
          <div className="divide-y">
            <section>
              <SectionHeading title={`${year} 年末结转预览`} count={carryoverItems.length} />
              {carryoverItems.length === 0 ? (
                <div className="p-6">
                  <EmptyState title={`${year} 年暂无待结转特休`} description="当前在职假勤员工特休余额均为 0" />
                </div>
              ) : (
                <ResponsiveList
                  items={carryoverItems}
                  keyExtractor={(item) => String(item.employeeId)}
                  breakpoint="lg"
                  renderCard={(item) => (
                    <ResponsiveCard
                      title={(
                        <span className="flex items-center gap-1.5">
                          <span>{item.employeeName}</span>
                          <span className="text-xs font-normal text-muted-foreground">{item.schemeLabel}</span>
                        </span>
                      )}
                      status={item.mode === "no_entitlement"
                        ? <Badge variant="outline">无特休权益</Badge>
                        : item.mode === "zero"
                          ? <Badge variant="warning">年末清零 → 0 天</Badge>
                          : item.settled
                            ? <Badge variant="secondary">已结算</Badge>
                            : <Badge variant="secondary">结转 ≈ {days(item.resultDays)} 天</Badge>}
                      fields={[
                        { label: "当前余额", value: `${days(item.balanceDays)} 天` },
                        ...(item.mode === "normal" && item.priorExpiredDays > 0
                          ? [{ label: "往年作废", value: `-${days(item.priorExpiredDays)} 天` }]
                          : []),
                        ...(item.mode === "normal"
                          ? [{ label: "当年待折算", value: item.carryoverCapDays !== null && item.carryoverCapDays !== undefined ? `${days(item.remainingDays)} 天（封顶 ${days(item.carryoverCapDays)} 天）` : `${days(item.remainingDays)} 天 × ${item.rate}` }]
                          : []),
                      ]}
                    />
                  )}
                >
                  <div className="overflow-x-auto">
                    <Table className="min-w-[820px]">
                      <TableHeader className="bg-muted/20 text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                        <TableRow>
                          <TableHead className="pl-4">员工</TableHead>
                          <TableHead>级别 / 规则</TableHead>
                          <TableHead className="text-right">当前余额</TableHead>
                          <TableHead className="text-right">往年作废</TableHead>
                          <TableHead className="text-right">当年折算基数</TableHead>
                          <TableHead className="pr-4 text-right">预计结转次年</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {carryoverItems.map((item) => (
                          <TableRow key={item.employeeId} className={item.mode === "no_entitlement" ? "opacity-60" : ""}>
                            <TableCell className="pl-4">
                              <div className="flex items-baseline gap-1.5">
                                <span className="font-medium">{item.employeeName}</span>
                                <span className="text-xs text-muted-foreground">{roleLabel(item.role)}</span>
                              </div>
                            </TableCell>
                            <TableCell>
                              <div className="flex flex-wrap items-center gap-1.5">
                                <span>{item.schemeLabel}</span>
                                {item.mode === "no_entitlement" ? (
                                  <Badge variant="outline" title={item.annualLeaveEntitledNote || undefined}>无特休权益</Badge>
                                ) : item.mode === "zero" ? (
                                  <Badge variant="warning" title={item.annualLeaveCarryoverNote || undefined}>特殊规则·清零</Badge>
                                ) : item.carryoverCapDays !== null && item.carryoverCapDays !== undefined ? (
                                  <span className="text-xs text-muted-foreground">上限 {days(item.carryoverCapDays)} 天</span>
                                ) : (
                                  <span className="text-xs text-muted-foreground">× {item.rate}</span>
                                )}
                              </div>
                            </TableCell>
                            <TableCell className="text-right tabular-nums">{days(item.balanceDays)} 天</TableCell>
                            <TableCell className="text-right tabular-nums">
                              {item.mode === "normal" && item.priorExpiredDays > 0 ? (
                                <span className="font-medium text-amber-600">-{days(item.priorExpiredDays)} 天</span>
                              ) : (
                                <span className="text-muted-foreground">-</span>
                              )}
                            </TableCell>
                            <TableCell className="text-right tabular-nums">
                              {item.mode === "normal" ? `${days(item.remainingDays)} 天` : <span className="text-muted-foreground">-</span>}
                            </TableCell>
                            <TableCell className="pr-4 text-right tabular-nums">
                              {item.mode === "no_entitlement" ? (
                                <span className="text-xs text-muted-foreground">跳过</span>
                              ) : item.settled ? (
                                <Badge variant="secondary">已结算</Badge>
                              ) : item.mode === "zero" ? (
                                <span className="font-medium text-amber-600">0 天（清零）</span>
                              ) : (
                                <span className="font-semibold">{days(item.resultDays)} 天</span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </ResponsiveList>
              )}
            </section>

            <section>
              <SectionHeading title={`${nextYear} 次年跨档预告`} count={upgrades.length} />
              {upgrades.length === 0 ? (
                <div className="p-6">
                  <EmptyState
                    title={`${nextYear} 年暂无跨档升级员工`}
                    description="所有在职且参与假勤员工次年档位天数与今年一致"
                  />
                </div>
              ) : (
                <ResponsiveList
                  items={upgrades}
                  keyExtractor={(item) => String(item.employeeId)}
                  breakpoint="lg"
                  renderCard={(item) => (
                    <ResponsiveCard
                      title={(
                        <span className="flex items-center gap-1.5">
                          <span>{item.employeeName}</span>
                          <span className="text-xs font-normal text-muted-foreground">{item.schemeLabel}</span>
                        </span>
                      )}
                      status={item.skippedNoEntitlement
                        ? <Badge variant="outline">无特休权益·跳过</Badge>
                        : <Badge variant="success">+{days(item.deltaDays)} 天</Badge>}
                      subtitle={`入职 ${formatDate(item.hireDate)} · 跨档日 ${item.effectiveDate}`}
                      fields={[
                        { label: "现档", value: `满 ${item.currentTierYears} 年 · ${days(item.currentDays)} 天` },
                        { label: "新档", value: `满 ${item.nextTierYears} 年 · ${days(item.nextDays)} 天` },
                      ]}
                    />
                  )}
                >
                  <div className="overflow-x-auto">
                    <Table className="min-w-[760px]">
                      <TableHeader className="bg-muted/20 text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                        <TableRow>
                          <TableHead className="pl-4">员工</TableHead>
                          <TableHead>特休级别 / 入职</TableHead>
                          <TableHead>跨档生效日</TableHead>
                          <TableHead>现档 → 新档</TableHead>
                          <TableHead className="pr-4 text-right">自动增加</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {upgrades.map((item) => (
                          <TableRow key={item.employeeId} className={item.skippedNoEntitlement ? "opacity-60" : ""}>
                            <TableCell className="pl-4">
                              <div className="flex items-baseline gap-1.5">
                                <span className="font-medium">{item.employeeName}</span>
                                <span className="text-xs text-muted-foreground">{roleLabel(item.role)}</span>
                              </div>
                            </TableCell>
                            <TableCell className="tabular-nums">
                              <div>{item.schemeLabel}</div>
                              <div className="text-xs text-muted-foreground">{formatDate(item.hireDate)} 入职</div>
                            </TableCell>
                            <TableCell className="tabular-nums text-muted-foreground">{item.effectiveDate}</TableCell>
                            <TableCell className="tabular-nums">
                              <span className="inline-flex items-center gap-1.5">
                                <span className="text-muted-foreground">满 {item.currentTierYears} 年 · {days(item.currentDays)} 天</span>
                                <ArrowRight className="size-3.5 text-muted-foreground" />
                                <span className="font-medium text-foreground">满 {item.nextTierYears} 年 · {days(item.nextDays)} 天</span>
                              </span>
                            </TableCell>
                            <TableCell className="pr-4 text-right tabular-nums">
                              {item.skippedNoEntitlement ? (
                                <Badge variant="outline" title={item.annualLeaveEntitledNote || "已设为无特休权益"}>无特休权益 · 跳过</Badge>
                              ) : (
                                <span className="font-semibold text-emerald-600">+{days(item.deltaDays)} 天</span>
                              )}
                            </TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </ResponsiveList>
              )}
            </section>

            <section>
              <SectionHeading title="最近发放 / 结转记录" count={recentLogs.length} />
              {recentLogs.length === 0 ? (
                <div className="p-6">
                  <EmptyState title="暂无自动发放或年末结转记录" description="自动发放、跨档补差或年末结转实际执行后，会在这里留下对账明细" />
                </div>
              ) : (
                <ResponsiveList
                  items={recentLogs}
                  keyExtractor={(item) => String(item.id)}
                  breakpoint="lg"
                  renderCard={(item) => (
                    <ResponsiveCard
                      title={`${item.employeeName} · ${LOG_ACTION_LABELS[item.action] || item.action}`}
                      status={(
                        <span className={`font-semibold tabular-nums ${item.delta > 0 ? "text-emerald-600" : "text-red-600"}`}>
                          {item.delta > 0 ? `+${days(item.delta)}` : days(item.delta)} 天
                        </span>
                      )}
                      subtitle={item.note || undefined}
                      fields={[
                        { label: "时间", value: formatDateTime(item.createdAt) },
                        { label: "操作人", value: item.createdByName || "系统自动" },
                      ]}
                    />
                  )}
                >
                  <div className="overflow-x-auto">
                    <Table className="min-w-[780px]">
                      <TableHeader className="bg-muted/20 text-xs text-muted-foreground [&_th]:font-medium [&_th]:text-muted-foreground">
                        <TableRow>
                          <TableHead className="w-[1%] whitespace-nowrap pl-4">时间</TableHead>
                          <TableHead className="w-[1%] whitespace-nowrap">员工</TableHead>
                          <TableHead className="w-[1%] whitespace-nowrap">类型</TableHead>
                          <TableHead className="w-[1%] whitespace-nowrap text-right">变动</TableHead>
                          <TableHead>对账说明</TableHead>
                          <TableHead className="w-[1%] whitespace-nowrap pr-4">操作人</TableHead>
                        </TableRow>
                      </TableHeader>
                      <TableBody>
                        {recentLogs.map((item) => (
                          <TableRow key={item.id}>
                            <TableCell className="w-[1%] whitespace-nowrap pl-4 tabular-nums text-muted-foreground">{formatDateTime(item.createdAt)}</TableCell>
                            <TableCell className="w-[1%] whitespace-nowrap font-medium">{item.employeeName}</TableCell>
                            <TableCell className="w-[1%] whitespace-nowrap">
                              <Badge variant="outline">{LOG_ACTION_LABELS[item.action] || item.action}</Badge>
                            </TableCell>
                            <TableCell className={`w-[1%] whitespace-nowrap text-right font-semibold tabular-nums ${item.delta > 0 ? "text-emerald-600" : "text-red-600"}`}>
                              {item.delta > 0 ? `+${days(item.delta)}` : days(item.delta)} 天
                            </TableCell>
                            <TableCell className="min-w-[240px] whitespace-normal text-xs text-muted-foreground">{item.note || "-"}</TableCell>
                            <TableCell className="w-[1%] whitespace-nowrap pr-4 text-muted-foreground">{item.createdByName || "系统自动"}</TableCell>
                          </TableRow>
                        ))}
                      </TableBody>
                    </Table>
                  </div>
                </ResponsiveList>
              )}
            </section>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
