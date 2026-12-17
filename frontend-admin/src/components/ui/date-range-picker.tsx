import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { format, parse, setMonth, setYear } from "date-fns";
import { CalendarDays, X } from "lucide-react";
import { DayPicker } from "react-day-picker";
import { zhCN } from "date-fns/locale";
import "react-day-picker/dist/style.css";

interface DateRangePickerProps {
  start: string;
  end: string;
  onChange: (start: string, end: string) => void;
  placeholder?: string;
  ariaLabel?: string;
  /** 移动端紧凑胶囊模式：未选时仅显示「📅 日期」按钮，与搜索框并排占一行 */
  compact?: boolean;
  compactLabel?: string;
}

const YEARS = Array.from({ length: 16 }, (_, i) => 2020 + i);
const MONTHS = ["1月", "2月", "3月", "4月", "5月", "6月", "7月", "8月", "9月", "10月", "11月", "12月"];
const VIEWPORT_GAP = 8;

/** 日期范围选择器 · D 款：桌面侧栏年份 + 月份 12 宫格 + 日历；窄屏自动折叠为顶部横向年份条，防 375px 溢出。 */
export function DateRangePicker({
  start,
  end,
  onChange,
  placeholder = "选择日期范围",
  ariaLabel,
  compact = false,
  compactLabel = "日期",
}: DateRangePickerProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const [panelPos, setPanelPos] = useState<{ top: number; left: number } | null>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const startDate = start ? parse(start, "yyyy-MM-dd", new Date()) : undefined;
  const endDate = end ? parse(end, "yyyy-MM-dd", new Date()) : undefined;
  const [viewMonth, setViewMonth] = useState<Date>(startDate || new Date());

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      const inPanel = t instanceof Element && !!t.closest?.("[data-date-picker-panel]");
      if (ref.current && !ref.current.contains(t) && !inPanel) setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKeyDown);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("resize", onResize);
    };
  }, [open]);

  useEffect(() => {
    if (open && startDate) setViewMonth(startDate);
  }, [open]);

  // 实测弹层宽高并钳制在视口内，防止右侧/底部溢出（含 375px 窄屏与弹窗偏下位置）
  useLayoutEffect(() => {
    if (!open || !panelPos || !panelRef.current) return;
    const rect = panelRef.current.getBoundingClientRect();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const nextLeft = Math.max(VIEWPORT_GAP, Math.min(panelPos.left, vw - rect.width - VIEWPORT_GAP));
    const nextTop = Math.max(VIEWPORT_GAP, Math.min(panelPos.top, vh - rect.height - VIEWPORT_GAP));
    if (nextLeft !== panelPos.left || nextTop !== panelPos.top) {
      setPanelPos({ top: nextTop, left: nextLeft });
    }
  }, [open, panelPos]);

  const toggleOpen = () => {
    if (open) {
      setOpen(false);
      return;
    }
    if (ref.current) {
      const rect = ref.current.getBoundingClientRect();
      const estimatedWidth = window.innerWidth < 640 ? Math.min(312, window.innerWidth - VIEWPORT_GAP * 2) : 380;
      const rightAligned = rect.left + estimatedWidth > window.innerWidth - VIEWPORT_GAP * 2;
      const left = rightAligned
        ? Math.max(VIEWPORT_GAP, rect.right - estimatedWidth)
        : Math.max(VIEWPORT_GAP, rect.left);
      const spaceBelow = window.innerHeight - rect.bottom - VIEWPORT_GAP;
      const top = spaceBelow >= 240 ? rect.bottom + 4 : Math.max(VIEWPORT_GAP, rect.top - 12);
      setPanelPos({ top, left });
    }
    setOpen(true);
  };

  const hasValue = Boolean(start || end);
  const shortDate = (d: string) => (d.length >= 10 ? d.slice(5) : d);
  const label = compact
    ? (start && end ? `${shortDate(start)}~${shortDate(end)}` : start ? `${shortDate(start)}~` : compactLabel)
    : (start && end ? `${start} ~ ${end}` : start ? `${start} ~` : placeholder);
  const viewYear = viewMonth.getFullYear();
  const viewMonthIdx = viewMonth.getMonth();

  return (
    <div ref={ref} className="relative">
      <div
        className={
          compact
            ? `flex h-9 items-center rounded-xl border transition-colors ${
                hasValue
                  ? "border-primary/35 bg-primary/[0.06] text-primary"
                  : "border-border bg-popover text-muted-foreground hover:border-ring/60"
              }`
            : "flex h-9 w-full items-center rounded-md border border-input bg-popover dark:bg-input-background shadow-sm transition-colors hover:border-ring/60 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20"
        }
      >
        <button
          type="button"
          aria-label={ariaLabel || placeholder}
          aria-expanded={open}
          onClick={toggleOpen}
          className={
            compact
              ? `flex h-full items-center gap-1.5 text-left text-xs font-medium tabular-nums focus:outline-none ${hasValue ? "pl-2.5 pr-1" : "px-2.5"}`
              : "flex h-full min-w-0 flex-1 items-center gap-2 px-2.5 text-left text-sm focus:outline-none"
          }
        >
          <CalendarDays className={compact ? `h-3.5 w-3.5 shrink-0 ${hasValue ? "text-primary" : "text-muted-foreground"}` : "h-4 w-4 shrink-0 text-muted-foreground"} />
          <span title={label} className={compact ? " whitespace-nowrap" : hasValue ? "truncate text-foreground" : "truncate text-muted-foreground"}>
            {label}
          </span>
        </button>
        {hasValue ? (
          <button
            type="button"
            aria-label="清空日期范围"
            title="清空日期范围"
            onClick={(e) => {
              e.stopPropagation();
              onChange("", "");
              setOpen(false);
            }}
            className="mr-1 inline-flex h-6 w-6 shrink-0 items-center justify-center rounded text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/30"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        ) : null}
      </div>
      {open ? createPortal(
        <div
          ref={panelRef}
          data-date-picker-panel
          onMouseDown={(e) => e.stopPropagation()}
          onPointerDown={(e) => e.stopPropagation()}
          className="pointer-events-auto fixed z-[100] flex max-h-[calc(100vh-16px)] supports-[height:100dvh]:max-h-[calc(100dvh-16px)] max-w-[calc(100vw-16px)] flex-col overflow-auto rounded-xl border border-border bg-popover text-popover-foreground shadow-xl sm:flex-row sm:overflow-hidden"
          style={panelPos ? { top: panelPos.top, left: panelPos.left } : undefined}
        >
          {/* 年份：窄屏顶部横向滚动条，桌面左侧纵列 */}
          <div className="flex shrink-0 gap-1 overflow-x-auto border-b bg-table-header/70 px-2 py-1.5 text-center text-xs sm:block sm:max-h-[320px] sm:w-[72px] sm:overflow-x-hidden sm:overflow-y-auto sm:border-r sm:border-b-0 sm:px-0 sm:py-2 sm:text-sm">
            {YEARS.map((y) => (
              <button
                key={y}
                type="button"
                onClick={() => setViewMonth(setYear(viewMonth, y))}
                className={`shrink-0 rounded px-2 py-1 transition-colors sm:block sm:w-full sm:rounded-none sm:px-0 sm:py-1.5 ${
                  y === viewYear
                    ? "bg-primary font-semibold text-primary-foreground"
                    : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                }`}
              >
                {y}
              </button>
            ))}
          </div>
          {/* 月份 12 宫格 + 日历 */}
          <div className="p-2.5 sm:p-3">
            <div className="mb-2 grid w-full min-w-[252px] grid-cols-6 gap-1 sm:w-[280px]">
              {MONTHS.map((m, i) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setViewMonth(setMonth(viewMonth, i))}
                  className={`rounded py-1 text-center text-xs transition-colors ${
                    i === viewMonthIdx
                      ? "bg-primary font-semibold text-primary-foreground"
                      : "text-muted-foreground hover:bg-accent hover:text-accent-foreground"
                  }`}
                >
                  {m}
                </button>
              ))}
            </div>
            <DayPicker
              mode="range"
              locale={zhCN}
              month={viewMonth}
              onMonthChange={setViewMonth}
              selected={{ from: startDate, to: endDate }}
              onSelect={(_range, day) => {
                if (!day) return;
                // 选择语义（覆盖 v8 原生“修边界”行为）：无起点或已有完整范围 → 点击=新开始日期；
                // 有开始无结束 → 本次点击闭合范围（自动按早晚排序，允许先点晚再点早）
                if (!startDate || endDate) {
                  onChange(format(day, "yyyy-MM-dd"), "");
                  return;
                }
                const [s, e] = day >= startDate ? [startDate, day] : [day, startDate];
                onChange(format(s, "yyyy-MM-dd"), format(e, "yyyy-MM-dd"));
                setOpen(false);
              }}
              className="rdp-custom"
            />
          </div>
        </div>,
        document.body
      ) : null}
    </div>
  );
}
