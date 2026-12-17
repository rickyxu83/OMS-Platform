/**
 * ServiceReport 页独立 UI 组件层（自 6200 行单文件拆出）：
 * 签名板/全屏签名、Markdown 工具栏文本域、字段壳、原生日期时间控件、分区容器等。
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type * as React from "react";
import { CheckCircle, Eye, FileText, PenLine, RotateCcw, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { DatePicker } from "@/components/ui/date-picker";
import { cropSignatureDataUrl } from "@/lib/signature-crop";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MarkdownContent } from "@/lib/markdown";
import type { MarkdownAction } from "./types";
import { MARKDOWN_TOOLS } from "./constants";
import { splitInputDateTime, displayText, inputToday } from "./utils";

export interface TimeInputProps {
  label: string;
  time: string;
  onTimeChange: (time: string) => void;
  minuteStep?: 5 | 30;
  heightClass?: string;
  className?: string;
  wrapperClassName?: string;
}

// 时/分双列选项：小时 00–23，分钟默认 5 分钟步进（考勤调休支持 30 分钟步进）
const HOUR_OPTIONS = Array.from({ length: 24 }, (_, index) => String(index).padStart(2, "0"));
const MINUTE_OPTIONS_5 = Array.from({ length: 12 }, (_, index) => String(index * 5).padStart(2, "0"));
const MINUTE_OPTIONS_30 = ["00", "30"];
const TIME_OPTION_HEIGHT = 32; // 与选项按钮 h-8 对应
const DEFAULT_HOUR_INDEX = 8; // 空值打开时小时列默认定位到 08

export function NativeTimeInput({ label, time, onTimeChange, minuteStep = 5, heightClass = "h-9", className = "", wrapperClassName = "" }: TimeInputProps) {
  const minuteOptions = minuteStep === 30 ? MINUTE_OPTIONS_30 : MINUTE_OPTIONS_5;
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const hourListRef = useRef<HTMLDivElement | null>(null);
  const minuteListRef = useRef<HTMLDivElement | null>(null);
  const currentTime = time.slice(0, 5);
  const currentHour = currentTime ? currentTime.slice(0, 2) : "";
  const currentMinute = currentTime ? currentTime.slice(3, 5) : "";

  // Safari 桌面版的 time 输入框没有原生时间选择弹层（date 有日历、time 只有分段键盘输入，
  // showPicker() 对 time 是静默空操作）；iPad 上 Apple Pencil 点时间框原生滚轮也不弹（实测反馈）。
  // 因此鼠标/手写笔点击统一走自绘下拉；手指触摸（iPhone）保留系统原生滚轮选择器。
  function handlePointerDown(event: React.PointerEvent<HTMLInputElement>) {
    if (event.pointerType === "touch") return;
    // 阻止 Chrome 时钟图标的原生弹层，以及 iPad Pencil 点击的原生聚焦行为，避免双弹层
    event.preventDefault();
    if (event.pointerType === "mouse") {
      // 桌面保留键盘输入能力；Pencil 场景不能手动 focus（iPad 上 focus 会触发原生控件/随手写）
      event.currentTarget.focus({ preventScroll: true });
    }
    setOpen(true);
  }

  useEffect(() => {
    if (!open) return;
    function onDocPointerDown(event: PointerEvent) {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) setOpen(false);
    }
    function onKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") setOpen(false);
    }
    document.addEventListener("pointerdown", onDocPointerDown, true);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onDocPointerDown, true);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  // 打开瞬间两列分别滚到当前值（空值小时列滚到 08），不跟随输入变化打断用户滚动
  useEffect(() => {
    if (!open) return;
    const hourIndex = HOUR_OPTIONS.indexOf(currentHour);
    const minuteIndex = minuteOptions.indexOf(currentMinute);
    if (hourListRef.current) {
      const target = hourIndex >= 0 ? hourIndex : DEFAULT_HOUR_INDEX;
      hourListRef.current.scrollTop = Math.max(0, target - 2) * TIME_OPTION_HEIGHT;
    }
    if (minuteListRef.current && minuteIndex > 0) {
      minuteListRef.current.scrollTop = Math.max(0, minuteIndex - 2) * TIME_OPTION_HEIGHT;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // 点时列保持打开方便接着选分；点分列完成选择并关闭
  function selectHour(hour: string) {
    onTimeChange(`${hour}:${currentMinute || "00"}`);
  }

  function selectMinute(minute: string) {
    onTimeChange(`${currentHour || "08"}:${minute}`);
    setOpen(false);
  }

  return (
    <div ref={rootRef} className={`relative min-w-0 ${className}`}>
      <div
        className={`flex ${heightClass} w-full min-w-0 items-center overflow-hidden rounded-md border border-input bg-card dark:bg-input-background shadow-sm transition-colors hover:border-ring/60 focus-within:border-primary focus-within:ring-2 focus-within:ring-primary/20 ${wrapperClassName}`}
      >
        <input
          aria-label={`${label}时间`}
          type="time"
          data-compact-date="true"
          step={minuteStep * 60}
          value={time}
          onChange={(event) => onTimeChange(event.target.value)}
          onPointerDown={handlePointerDown}
          className="h-full w-full min-w-0 max-w-full cursor-pointer border-0 bg-transparent px-2.5 py-1 text-base text-slate-900 shadow-none [color-scheme:light] focus-visible:outline-none md:text-sm"
        />
      </div>
      {open ? (
        <div className="absolute right-0 top-full z-50 mt-1 flex w-44 overflow-hidden rounded-md border bg-popover text-sm text-popover-foreground shadow-md sm:left-0 sm:right-auto">
          <div className="w-1/2 border-r border-border/60">
            <div className="border-b border-border/60 py-1 text-center text-xs font-medium text-muted-foreground">时</div>
            <div ref={hourListRef} className="max-h-48 overflow-auto p-1">
              {HOUR_OPTIONS.map((hour) => (
                <button
                  key={hour}
                  type="button"
                  onClick={() => selectHour(hour)}
                  className={`flex h-8 w-full items-center justify-center rounded-sm tabular-nums hover:bg-accent hover:text-accent-foreground ${hour === currentHour ? "bg-primary/10 font-semibold text-primary" : ""}`}
                >
                  {hour}
                </button>
              ))}
            </div>
          </div>
          <div className="w-1/2">
            <div className="border-b border-border/60 py-1 text-center text-xs font-medium text-muted-foreground">分</div>
            <div ref={minuteListRef} className="max-h-48 overflow-auto p-1">
              {minuteOptions.map((minute) => (
                <button
                  key={minute}
                  type="button"
                  onClick={() => selectMinute(minute)}
                  className={`flex h-8 w-full items-center justify-center rounded-sm tabular-nums hover:bg-accent hover:text-accent-foreground ${minute === currentMinute ? "bg-primary/10 font-semibold text-primary" : ""}`}
                >
                  {minute}
                </button>
              ))}
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
export function SignaturePad({
  value,
  onChange,
  className = "",
  canvasClassName = "h-36",
  actionsClassName = "",
  rotated,
}: {
  value: string;
  onChange: (value: string) => void;
  className?: string;
  canvasClassName?: string;
  actionsClassName?: string;
  // 画布是否处于 CSS 90° 旋转展示态：调用方（横屏全屏签名弹窗）明确知道自己的
  // 布局状态，显式传入比 getBoundingClientRect 几何嗅探可靠（动画/亚像素/方向翻转都不受干扰）
  rotated?: boolean;
}) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPointRef = useRef<{ x: number; y: number } | null>(null);
  // 画布当前像素对应的 value：笔迹结束回传的 value 与本画布内容一致，重绘时跳过
  // （否则会把裁剪图（仅笔迹包围盒，远小于画布）拉伸铺满画布——“第一笔变很大”的根因）
  const drawnValueRef = useRef("");
  // 异步图片回画令牌：value 变化（尤其是清空）后，旧图片的 onload 不得再回画，避免“清除后残影复活”
  const drawTokenRef = useRef(0);

  function canvasCssSize(canvas: HTMLCanvasElement) {
    const rect = canvas.getBoundingClientRect();
    return {
      width: Math.max(1, canvas.clientWidth || rect.width),
      height: Math.max(1, canvas.clientHeight || rect.height),
    };
  }

  function clampPoint(value: number, min: number, max: number) {
    return Math.max(min, Math.min(max, value));
  }

  // 竖屏手机打开「横屏全屏签名」时，弹窗整体被 CSS rotate-90 旋转，
  // 画布视觉尺寸与布局尺寸互换，落笔坐标必须做反向映射（墨迹跟手）。
  // 注意：映射跟手后位图本身就是用户视角的正像，导出/回显绝不能再旋转——
  // 2026-09-21 实测实证：此前导出 +90°「转正」方向反了，存库签名全部侧躺 90°。
  function isQuarterRotated(canvas: HTMLCanvasElement) {
    // 调用方显式声明优先（弹窗知道自己是否加了 rotate-90）；未声明才几何嗅探兜底
    if (typeof rotated === "boolean") return rotated;
    const rect = canvas.getBoundingClientRect();
    const { width, height } = canvasCssSize(canvas);
    const hasTransformedBounds = Math.abs(rect.width - width) > 2 || Math.abs(rect.height - height) > 2;
    return hasTransformedBounds && Math.abs(rect.width - height) < 2 && Math.abs(rect.height - width) < 2;
  }

  function transformedCanvasPoint(canvas: HTMLCanvasElement, clientX: number, clientY: number) {
    const rect = canvas.getBoundingClientRect();
    const { width, height } = canvasCssSize(canvas);
    const rectWidth = Math.max(1, rect.width);
    const rectHeight = Math.max(1, rect.height);
    const getBoxQuads = (canvas as HTMLCanvasElement & {
      getBoxQuads?: () => Array<{
        p1: { x: number; y: number };
        p2: { x: number; y: number };
        p4: { x: number; y: number };
      }>;
    }).getBoxQuads;
    const quad = getBoxQuads?.call(canvas)?.[0];
    if (quad) {
      const xAxis = { x: quad.p2.x - quad.p1.x, y: quad.p2.y - quad.p1.y };
      const yAxis = { x: quad.p4.x - quad.p1.x, y: quad.p4.y - quad.p1.y };
      const pointer = { x: clientX - quad.p1.x, y: clientY - quad.p1.y };
      const determinant = xAxis.x * yAxis.y - xAxis.y * yAxis.x;
      if (Math.abs(determinant) > 0.001) {
        const xRatio = (pointer.x * yAxis.y - pointer.y * yAxis.x) / determinant;
        const yRatio = (xAxis.x * pointer.y - xAxis.y * pointer.x) / determinant;
        return {
          x: clampPoint(xRatio * width, 0, width),
          y: clampPoint(yRatio * height, 0, height),
        };
      }
    }

    const hasTransformedBounds = Math.abs(rectWidth - width) > 2 || Math.abs(rectHeight - height) > 2;
    const quarterRotated = typeof rotated === "boolean"
      ? rotated
      : hasTransformedBounds && Math.abs(rectWidth - height) < 2 && Math.abs(rectHeight - width) < 2;
    if (quarterRotated) {
      const relativeX = clientX - rect.left;
      const relativeY = clientY - rect.top;
      return {
        x: clampPoint((relativeY / rectHeight) * width, 0, width),
        y: clampPoint(height - (relativeX / rectWidth) * height, 0, height),
      };
    }

    return {
      x: clampPoint(((clientX - rect.left) / rectWidth) * width, 0, width),
      y: clampPoint(((clientY - rect.top) / rectHeight) * height, 0, height),
    };
  }

  const setupCanvas = useCallback(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const token = ++drawTokenRef.current;
    const { width, height } = canvasCssSize(canvas);
    const ratio = window.devicePixelRatio || 1;
    const snapshot = value;
    const targetW = Math.max(1, Math.round(width * ratio));
    const targetH = Math.max(1, Math.round(height * ratio));
    // 尺寸没变且当前显示正是这份 value（笔迹回传触发的重绘）：像素已正确，直接跳过
    if (canvas.width === targetW && canvas.height === targetH && drawnValueRef.current === value) return;
    canvas.width = targetW;
    canvas.height = targetH;
    const context = canvas.getContext("2d");
    if (!context) return;
    const styles = window.getComputedStyle(document.documentElement);
    const backgroundColor = styles.getPropertyValue("--card").trim() || styles.getPropertyValue("--background").trim() || "#ffffff";
    const foregroundColor = styles.getPropertyValue("--foreground").trim() || "#111827";
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.fillStyle = backgroundColor;
    context.fillRect(0, 0, width, height);
    context.lineCap = "round";
    context.lineJoin = "round";
    context.lineWidth = 2;
    context.strokeStyle = foregroundColor;
    if (!snapshot) {
      // 空签名是同步绘制，直接标记“已显示”
      drawnValueRef.current = "";
      return;
    }
    // 图片回画是异步的：onload 真正画上之前不得标记 drawnValueRef，否则布局抖动
    // （关闭全屏弹窗/进出 Fullscreen/软键盘）触发的下一次 setupCanvas 会误判“已显示”
    // 提前返回，而本次 onload 又因 drawToken 失效被丢弃——画布空白但提交有数据
    // （2026-09-04 横屏签名保存后预览空白根因）。onerror 兜底防止坏图反复重试。
    drawnValueRef.current = "";
    const markDrawn = () => {
      drawnValueRef.current = snapshot;
    };
    const image = new Image();
    image.onload = () => {
      if (drawTokenRef.current !== token) return;
      // 裁剪图是设备像素：换回 CSS 尺寸（÷ratio）后只缩不放，绝不上采样——恢复/重绘不再放大笔迹。
      // 位图即用户视角正像，不做任何旋转（含 CSS rotate-90 旋转态，反向映射已保证所见即所得）
      const naturalW = image.width / ratio;
      const naturalH = image.height / ratio;
      const scale = Math.min(1, width / naturalW, height / naturalH);
      const drawWidth = naturalW * scale;
      const drawHeight = naturalH * scale;
      context.drawImage(image, (width - drawWidth) / 2, (height - drawHeight) / 2, drawWidth, drawHeight);
      markDrawn();
    };
    image.onerror = () => {
      if (drawTokenRef.current === token) markDrawn();
    };
    image.src = snapshot;
  }, [value]);

  useEffect(() => {
    let frame = 0;
    const scheduleSetup = () => {
      window.cancelAnimationFrame(frame);
      frame = window.requestAnimationFrame(setupCanvas);
    };
    setupCanvas();
    window.addEventListener("resize", scheduleSetup);
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleSetup) : null;
    if (canvasRef.current) observer?.observe(canvasRef.current);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("resize", scheduleSetup);
      observer?.disconnect();
    };
  }, [setupCanvas]);

  function point(event: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    return transformedCanvasPoint(canvas, event.clientX, event.clientY);
  }

  function begin(event: React.PointerEvent<HTMLCanvasElement>) {
    event.preventDefault();
    drawingRef.current = true;
    lastPointRef.current = point(event);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function move(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    event.preventDefault();
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    const last = lastPointRef.current;
    const next = point(event);
    if (!context || !last) return;
    context.beginPath();
    context.moveTo(last.x, last.y);
    context.lineTo(next.x, next.y);
    context.stroke();
    lastPointRef.current = next;
  }

  function end(event: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    drawingRef.current = false;
    lastPointRef.current = null;
    event.currentTarget.releasePointerCapture(event.pointerId);
    const canvas = canvasRef.current;
    let dataUrl = "";
    if (canvas) {
      // 位图即用户视角正像，直接裁剪到笔迹包围盒存储（不做任何旋转）：
      // 签名只含笔迹本身，服务记录/归档 PDF 中渲染大小一致
      dataUrl = cropSignatureDataUrl(canvas);
      if (!dataUrl) dataUrl = canvas.toDataURL("image/png");
    }
    drawnValueRef.current = dataUrl; // 标记本画布已显示此 value，阻止紧随其后的重绘把它拉伸放大
    onChange(dataUrl);
  }

  function clear() {
    onChange("");
    window.requestAnimationFrame(setupCanvas);
  }

  return (
    <div className={`space-y-2 ${className}`}>
      <div className="flex min-h-0 flex-1 overflow-hidden rounded-md border bg-card">
        <canvas
          ref={canvasRef}
          className={`block w-full touch-none ${canvasClassName}`}
          onPointerDown={begin}
          onPointerMove={move}
          onPointerUp={end}
          onPointerCancel={end}
        />
      </div>
      <Button type="button" variant="outline" size="sm" className={actionsClassName} onClick={clear}>
        <RotateCcw className="h-4 w-4" />
        清除签名
      </Button>
    </div>
  );
}

export function FullscreenSignatureDialog({
  open,
  value,
  onOpenChange,
  onChange,
}: {
  open: boolean;
  value: string;
  onOpenChange: (open: boolean) => void;
  onChange: (value: string) => void;
}) {
  const [draftValue, setDraftValue] = useState(value);
  const contentRef = useRef<HTMLDivElement | null>(null);
  const [signatureViewport, setSignatureViewport] = useState(() => ({
    touch: typeof window !== "undefined" ? window.matchMedia("(hover: none), (pointer: coarse)").matches : false,
    landscape: typeof window !== "undefined" ? window.matchMedia("(orientation: landscape)").matches : false,
  }));

  useEffect(() => {
    if (open) setDraftValue(value);
  }, [open, value]);

  // 触屏设备打开全屏签名时，尝试进入浏览器 Fullscreen 并锁定横屏：
  // CSS 伪全屏下用户再把手机横过来，浏览器会重新露出地址栏/标签栏压缩可视面积；
  // Fullscreen 状态下浏览器 chrome 隐藏，且 Android 会自动旋转到横屏、无需手动翻转。
  // iOS Safari/微信不支持元素级 Fullscreen，请求失败静默降级为现有 CSS 全屏方案。
  useEffect(() => {
    if (!open || !signatureViewport.touch) return;
    const el = contentRef.current as (HTMLDivElement & { webkitRequestFullscreen?: () => Promise<void> | void }) | null;
    // TS 内置 ScreenOrientation 类型缺 lock/unlock（Screen Orientation API 二阶段方法），显式扩展
    const orientation = screen.orientation as (ScreenOrientation & {
      lock?: (orientation: "landscape") => Promise<void>;
      unlock?: () => void;
    }) | undefined;
    const requestFullscreen = el?.requestFullscreen || el?.webkitRequestFullscreen;
    if (requestFullscreen) {
      try {
        Promise.resolve(requestFullscreen.call(el))
          .then(() => orientation?.lock?.("landscape"))
          .catch(() => {});
      } catch { /* 不支持时静默降级 */ }
    }
    return () => {
      try { orientation?.unlock?.(); } catch { /* 不支持时忽略 */ }
      if (document.fullscreenElement) {
        document.exitFullscreen().catch(() => {});
      }
    };
  }, [open, signatureViewport.touch]);

  useEffect(() => {
    const touchMedia = window.matchMedia("(hover: none), (pointer: coarse)");
    const landscapeMedia = window.matchMedia("(orientation: landscape)");
    const updateLayout = () => setSignatureViewport({
      touch: touchMedia.matches,
      landscape: landscapeMedia.matches,
    });
    updateLayout();
    touchMedia.addEventListener("change", updateLayout);
    landscapeMedia.addEventListener("change", updateLayout);
    window.addEventListener("resize", updateLayout);
    return () => {
      touchMedia.removeEventListener("change", updateLayout);
      landscapeMedia.removeEventListener("change", updateLayout);
      window.removeEventListener("resize", updateLayout);
    };
  }, []);

  const dialogClassName = signatureViewport.touch
    ? signatureViewport.landscape
      ? "!fixed !inset-0 !left-0 !top-0 !h-screen supports-[height:100dvh]:!h-[100dvh] !max-h-none !w-screen supports-[width:100dvw]:!w-[100dvw] !max-w-none !translate-x-0 !translate-y-0 overflow-hidden rounded-none border-0 p-3 shadow-none sm:!max-w-none"
      : "h-[100vw] supports-[height:100dvw]:h-[100dvw] max-h-none w-[100vh] supports-[width:100dvh]:w-[100dvh] max-w-none rotate-90 overflow-hidden rounded-none border-0 p-3"
    : "h-[90vh] supports-[height:100dvh]:h-[90dvh] max-h-none w-[90vw] max-w-none overflow-hidden rounded-lg border p-4";

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        ref={contentRef}
        className={dialogClassName}
        onOpenAutoFocus={(event) => event.preventDefault()}
      >
        <div className="flex h-full min-h-0 flex-col gap-3">
          <DialogHeader className="shrink-0 text-left">
            <DialogTitle className="text-base">横屏全屏签名</DialogTitle>
            <DialogDescription>请客户在横向区域内完成签名。</DialogDescription>
          </DialogHeader>
          <SignaturePad
            value={draftValue}
            onChange={setDraftValue}
            className="flex min-h-0 flex-1 flex-col"
            canvasClassName="h-full flex-1"
            actionsClassName="hidden"
            rotated={signatureViewport.touch && !signatureViewport.landscape}
          />
          <DialogFooter className="shrink-0 flex-row justify-end">
            <Button type="button" variant="outline" onClick={() => setDraftValue("")}>
              <RotateCcw className="h-4 w-4" />
              清除
            </Button>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
              取消
            </Button>
            <Button
              type="button"
              onClick={() => {
                onChange(draftValue);
                onOpenChange(false);
              }}
            >
              保存签名
            </Button>
          </DialogFooter>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function InlineError({ message }: { message: string }) {
  if (!message) return null;
  return (
    <div className="rounded-md border border-destructive/30 bg-destructive/10 px-3 py-2 text-sm text-destructive">
      {message}
    </div>
  );
}

export function hasPreviewValue(value?: string | number | null) {
  return String(value ?? "").trim() !== "";
}

export function ReportPreviewField({ label, value, className = "" }: { label: string; value?: string | number | null; className?: string }) {
  return (
    <div className={`min-w-0 ${className}`}>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className="mt-1 break-words text-sm leading-6 text-foreground">{displayText(value)}</div>
    </div>
  );
}

export function ReportPreviewBlock({ label, value, markdown = false }: { label: string; value?: string | number | null; markdown?: boolean }) {
  const displayValue = displayText(value);
  return (
    <div>
      <div className="text-xs text-muted-foreground">{label}</div>
      <div className={`mt-1 rounded-lg border bg-muted/25 px-3 py-2 text-sm leading-6 text-foreground ${markdown ? "" : "whitespace-pre-wrap"}`}>
        {markdown && displayValue !== "-" ? <MarkdownContent content={displayValue} /> : displayValue}
      </div>
    </div>
  );
}



export interface MarkdownReplacement {
  text: string;
  /** 插入文本内的光标/选区起止偏移 */
  selectionStart: number;
  selectionEnd: number;
}

export function markdownReplacement(action: MarkdownAction, selected: string): MarkdownReplacement {
  const value = selected || "";
  const at = (text: string, offset: number): MarkdownReplacement => ({ text, selectionStart: offset, selectionEnd: offset });
  if (action === "heading") return at(`## ${value}`, 3 + value.length);
  if (action === "bold") return at(`**${value}**`, value ? 2 + value.length + 2 : 2);
  if (action === "inlineCode") return at(`\`${value}\``, value ? 1 + value.length + 1 : 1);
  if (action === "codeBlock") return at(`\`\`\`\n${value}\n\`\`\``, value ? 4 + value.length + 4 : 4);
  if (action === "link") return at(`[${value}]()`, value ? 1 + value.length + 2 : 1);
  if (action === "quote") {
    const lines = value ? value.split("\n") : [""];
    const text = lines.map((line) => `> ${line}`).join("\n");
    return at(text, text.length);
  }
  if (action === "divider") return at("---", 3);
  if (action === "numbered") {
    const lines = value ? value.split("\n") : [""];
    const text = lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
    return at(text, text.length);
  }
  const lines = value ? value.split("\n") : [""];
  const text = lines.map((line) => `- ${line}`).join("\n");
  return at(text, text.length);
}

export function MarkdownTextarea({
  value,
  onChange,
  rows = 6,
}: {
  value: string;
  onChange: (value: string) => void;
  rows?: number;
}) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [mode, setMode] = useState<"edit" | "preview">("edit");

  function applyMarkdown(action: MarkdownAction) {
    const textarea = textareaRef.current;
    const start = textarea?.selectionStart ?? value.length;
    const end = textarea?.selectionEnd ?? value.length;
    const selected = value.slice(start, end);
    const replacement = markdownReplacement(action, selected);
    const next = `${value.slice(0, start)}${replacement.text}${value.slice(end)}`;
    onChange(next);
    window.requestAnimationFrame(() => {
      const current = textareaRef.current;
      if (!current) return;
      current.focus();
      current.setSelectionRange(start + replacement.selectionStart, start + replacement.selectionEnd);
    });
  }

  return (
    <div className="w-full min-w-0 max-w-full overflow-hidden rounded-lg border bg-background shadow-sm focus-within:border-primary/60 focus-within:ring-[3px] focus-within:ring-primary/15">
      <div className="flex min-w-0 items-center justify-between gap-1 border-b bg-muted/30 px-1.5 py-1 sm:flex-wrap sm:p-1.5">
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden sm:flex-wrap sm:gap-1">
          {MARKDOWN_TOOLS.map((tool) => {
            const Icon = tool.icon;
            return (
              <Button
                key={tool.action}
                type="button"
                variant="ghost"
                size="icon"
                className="h-7 w-7 !min-h-0 !min-w-0 shrink-0 rounded-md text-muted-foreground hover:text-foreground sm:h-8 sm:w-8"
                title={tool.label}
                aria-label={tool.label}
                disabled={mode === "preview"}
                onClick={() => applyMarkdown(tool.action)}
              >
                <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
              </Button>
            );
          })}
        </div>
        <div className="ml-1 flex shrink-0 items-center gap-0.5 sm:ml-auto sm:gap-1">
          <Button
            type="button"
            variant={mode === "edit" ? "secondary" : "ghost"}
            size="sm"
            className="h-7 !min-h-0 gap-1 px-2 text-xs sm:h-8"
            onClick={() => setMode("edit")}
          >
            <PenLine className="h-3.5 w-3.5" />
            编辑
          </Button>
          <Button
            type="button"
            variant={mode === "preview" ? "secondary" : "ghost"}
            size="sm"
            className="h-7 !min-h-0 gap-1 px-2 text-xs sm:h-8"
            onClick={() => setMode("preview")}
          >
            <Eye className="h-3.5 w-3.5" />
            预览
          </Button>
        </div>
      </div>
      {mode === "edit" ? (
        <Textarea
          ref={textareaRef}
          rows={rows}
          value={value}
          onChange={(event) => onChange(event.target.value)}
          placeholder="支持 Markdown 源码，可直接粘贴"
          className="min-h-[128px] resize-y rounded-none border-0 shadow-none hover:bg-card focus-visible:border-transparent focus-visible:ring-0 sm:min-h-[180px]"
        />
      ) : (
        <div className="max-h-[360px] min-h-[128px] overflow-y-auto bg-card px-3 py-2 sm:min-h-[180px]">
          {value.trim() ? (
            <MarkdownContent content={value} />
          ) : (
            <span className="text-sm text-muted-foreground">暂无内容</span>
          )}
        </div>
      )}
    </div>
  );
}

/** 工单填写专用 Field：仅填写态（预览态统一走 ReportPreviewField）。与 MR 的 Field（双模）是有意分化，勿合并。 */
export function Field({
  label,
  children,
  required = false,
  action,
}: {
  label: string;
  children: React.ReactNode;
  required?: boolean;
  action?: React.ReactNode;
}) {
  return (
    <div className="min-w-0 space-y-1.5 sm:space-y-2">
      <div className="flex min-h-5 items-center justify-between gap-2">
        <Label className="block text-sm font-medium text-foreground">
          {required ? <span className="mr-0.5 text-destructive">*</span> : null}{label}
        </Label>
        {action ? <div className="shrink-0">{action}</div> : null}
      </div>
      {children}
    </div>
  );
}

export function FieldClearButton({ label, onClear }: { label: string; onClear: () => void }) {
  return (
    <button
      type="button"
      onClick={onClear}
      aria-label={`清空${label}`}
      className="-my-1 inline-flex items-center gap-0.5 rounded-md px-1.5 py-1 text-xs font-medium text-muted-foreground transition-colors hover:bg-muted hover:text-foreground active:bg-muted"
    >
      <X className="h-3.5 w-3.5" />
      清空
    </button>
  );
}

export function DateTimeFieldControl({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
}) {
  const { date, time } = splitInputDateTime(value);
  const [draftDate, setDraftDate] = useState(date || inputToday());

  useEffect(() => {
    setDraftDate(date || inputToday());
  }, [date]);

  function setDate(nextDate: string) {
    const effectiveDate = nextDate || inputToday();
    setDraftDate(effectiveDate);
    if (time) onChange(`${effectiveDate}T${time}`);
  }

  function setTime(nextTime: string) {
    if (!nextTime) {
      onChange("");
      return;
    }
    onChange(`${draftDate || inputToday()}T${nextTime}`);
  }

  return (
    <div className="grid w-full min-w-0 grid-cols-[minmax(0,1.25fr)_minmax(0,1fr)] items-center gap-2 sm:gap-3">
      <DatePicker
        value={draftDate}
        onChange={setDate}
        clearable={false}
        ariaLabel={`${label}日期`}
        className="min-w-0"
        triggerClassName="h-[42px] rounded-lg border-border bg-input-background shadow-none hover:border-primary/40 focus-within:bg-background"
      />
      <NativeTimeInput
        label={label}
        time={time}
        onTimeChange={setTime}
        heightClass="h-[42px]"
        className="min-w-0"
        wrapperClassName="rounded-lg border-border bg-input-background shadow-none hover:border-primary/40 focus-within:bg-background"
      />
    </div>
  );
}

export function DenseField({ label, children, className = "" }: { label: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={className}>
      <Label className="mb-1.5 block text-[11px] font-semibold uppercase tracking-[0.08em] text-muted-foreground md:hidden">
        {label}
      </Label>
      {children}
    </div>
  );
}

export function ReportSection({
  title,
  icon: Icon,
  step: _step,
  tag,
  action,
  sectionId,
  children,
}: {
  title: string;
  icon?: typeof FileText;
  step?: number;
  tag?: string;
  action?: React.ReactNode;
  /** 分区导航锚点（渲染为 report-section-{sectionId}），供 SectionNav 跳转与激活跟踪 */
  sectionId?: string;
  children: React.ReactNode;
}) {
  return (
    <section id={sectionId ? `report-section-${sectionId}` : undefined} className="min-w-0 max-w-full scroll-mt-20 rounded-xl border bg-card shadow-xs sm:scroll-mt-24 sm:rounded-lg sm:shadow-sm">
      <div className="flex min-h-[44px] items-center justify-between gap-2.5 px-3 py-2 sm:min-h-[64px] sm:gap-3 sm:px-5 sm:py-4">
        <div className="flex min-w-0 items-center gap-2.5 sm:gap-3">
          {Icon ? (
            <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-primary/10 text-primary sm:h-8 sm:w-8">
              <Icon className="h-3.5 w-3.5 sm:h-4 sm:w-4" />
            </span>
          ) : null}
          <div className="min-w-0">
            <h2 title={title} className="truncate text-[15px] font-semibold text-foreground sm:text-base">{title}</h2>
            {tag ? <div className="mt-0.5 hidden text-xs text-muted-foreground sm:block">{tag}</div> : null}
          </div>
        </div>
        {action ? <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">{action}</div> : null}
      </div>
      <div className="min-w-0 border-t border-border/70">{children}</div>
    </section>
  );
}

