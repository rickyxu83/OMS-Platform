"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { usePenClick } from "@/lib/pen-click";
import { isEmptyDetailValue } from "@/lib/detail-links";

/**
 * 响应式详情浮层组件（基于 Radix Dialog）：
 * - 桌面端/平板端（≥768px）：居中圆角浮卡（740px 单栏 / 940px 左右双栏，最高 85vh），背景微模糊聚焦
 * - 手机端（<768px）：底部滑出近全高 Bottom Sheet，支持顶部手柄下拉手势关闭与安全区适配
 */

interface DetailDrawerContextValue {
  requestClose: () => void;
}

const DetailDrawerContext = React.createContext<DetailDrawerContextValue>({
  requestClose: () => {},
});

function DetailDrawer({
  onOpenChange,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  const requestClose = React.useCallback(() => {
    onOpenChange?.(false);
  }, [onOpenChange]);

  const ctxValue = React.useMemo(() => ({ requestClose }), [requestClose]);

  return (
    <DetailDrawerContext.Provider value={ctxValue}>
      <DialogPrimitive.Root data-slot="detail-drawer" onOpenChange={onOpenChange} {...props} />
    </DetailDrawerContext.Provider>
  );
}

function DetailDrawerTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="detail-drawer-trigger" {...props} />;
}

function DetailDrawerClose({
  onClick,
  onPointerUp,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  const penHandlers = usePenClick<HTMLButtonElement>({ onClick, onPointerUp });
  return <DialogPrimitive.Close data-slot="detail-drawer-close" {...props} {...penHandlers} />;
}

const DetailDrawerOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="detail-drawer-overlay"
    className={cn(
      "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/28 backdrop-blur-[2.5px] duration-200",
      className,
    )}
    {...props}
  />
));
DetailDrawerOverlay.displayName = "DetailDrawerOverlay";

export interface DetailDrawerContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  /** 桌面端宽度档位：md=740px（单栏标准详情），lg=940px（双栏复杂详情） */
  size?: "md" | "lg";
  /** 隐藏右上角内置关闭按钮 */
  hideCloseButton?: boolean;
}

const DetailDrawerContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DetailDrawerContentProps
>(({ className, children, size = "md", hideCloseButton = false, style, ...props }, ref) => {
  const closePenHandlers = usePenClick<HTMLButtonElement>({});
  const { requestClose } = React.useContext(DetailDrawerContext);

  // 手机端下拉手势关闭（仅在顶部手柄区触发，不干扰正文滚动）
  const [dragY, setDragY] = React.useState(0);
  const [dragging, setDragging] = React.useState(false);
  const dragStartYRef = React.useRef<number | null>(null);
  const dragStartTimeRef = React.useRef<number>(0);

  const handleDragPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 && event.pointerType === "mouse") return;
    dragStartYRef.current = event.clientY;
    dragStartTimeRef.current = Date.now();
    setDragging(true);
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };

  const handleDragPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const delta = event.clientY - dragStartYRef.current;
    setDragY(delta > 0 ? Math.min(delta, 360) : 0);
  };

  const finishDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (dragStartYRef.current === null) return;
    const delta = event.clientY - dragStartYRef.current;
    const elapsed = Math.max(1, Date.now() - dragStartTimeRef.current);
    const velocity = delta / elapsed; // px/ms
    dragStartYRef.current = null;
    setDragging(false);
    if (delta > 90 || (delta > 45 && velocity > 0.45)) {
      setDragY(0);
      requestClose();
    } else {
      setDragY(0);
    }
  };

  const widthClass =
    size === "lg"
      ? "md:w-[min(calc(100vw-48px),940px)]"
      : "md:w-[min(calc(100vw-48px),740px)]";

  return (
    <DialogPrimitive.Portal>
      <DetailDrawerOverlay />
      <DialogPrimitive.Content
        ref={ref}
        data-slot="detail-drawer-content"
        style={{
          ...style,
          ...(dragY > 0
            ? {
                transform: `translateY(${dragY}px)`,
                transition: dragging ? "none" : "transform 180ms ease-out",
              }
            : {}),
        }}
        className={cn(
          // 公共基础：浮层使用纯实底 bg-popover，杜绝透出底层表格文字，flex 纵向布局（固定顶/底 + 中间滚动）
          "bg-popover text-popover-foreground fixed z-50 flex flex-col overflow-hidden shadow-2xl outline-none",
          "data-[state=open]:animate-in data-[state=closed]:animate-out duration-200",
          // 手机端（<768px）：底部滑出近全高 Bottom Sheet，顶部严守 safe-area-inset-top 防刘海/灵动岛遮挡
          "max-md:inset-x-0 max-md:bottom-0 max-md:top-auto max-md:h-[92vh] max-md:supports-[height:100dvh]:h-[92dvh] max-md:max-h-[calc(100vh-max(1.25rem,env(safe-area-inset-top,0px)))] max-md:supports-[height:100dvh]:max-h-[calc(100dvh-max(1.25rem,env(safe-area-inset-top,0px)))] max-md:w-full max-md:rounded-t-2xl max-md:border-t max-md:border-border/80",
          "max-md:data-[state=open]:slide-in-from-bottom max-md:data-[state=closed]:slide-out-to-bottom",
          // 桌面/平板端（≥768px）：居中大圆角双栏浮卡，视线居中不转头
          "md:left-1/2 md:top-1/2 md:right-auto md:bottom-auto md:-translate-x-1/2 md:-translate-y-1/2 md:max-h-[85vh] md:supports-[max-height:85dvh]:max-h-[85dvh] md:rounded-[20px] md:border md:border-border/80 md:shadow-[0_28px_72px_rgba(15,23,42,0.22),0_6px_20px_rgba(88,43,139,0.08)]",
          "md:data-[state=open]:fade-in-0 md:data-[state=closed]:fade-out-0 md:data-[state=open]:zoom-in-95 md:data-[state=closed]:zoom-out-95",
          widthClass,
          className,
        )}
        onOpenAutoFocus={(event) => event.preventDefault()}
        {...props}
      >
        {/* 手机端顶部拖拽手柄区（支持下滑关闭） */}
        <div
          aria-hidden="true"
          onPointerDown={handleDragPointerDown}
          onPointerMove={handleDragPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
          className="flex shrink-0 cursor-grab touch-none items-center justify-center pt-2.5 pb-1 active:cursor-grabbing md:hidden"
        >
          <span className="h-1.5 w-10 rounded-full bg-muted-foreground/30" />
        </div>

        {children}

        {!hideCloseButton ? (
          <DialogPrimitive.Close
            {...closePenHandlers}
            aria-label="关闭"
            className="ring-offset-background focus:ring-ring absolute top-2.5 right-2.5 z-10 flex h-11 w-11 items-center justify-center rounded-full border border-transparent text-muted-foreground transition-colors hover:border-border/80 hover:bg-accent hover:text-accent-foreground focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none md:top-3.5 md:right-4 md:h-9 md:w-9 [&_svg]:pointer-events-none [&_svg]:size-4"
          >
            <XIcon />
            <span className="sr-only">关闭</span>
          </DialogPrimitive.Close>
        ) : null}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
});
DetailDrawerContent.displayName = "DetailDrawerContent";

function DetailDrawerHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="detail-drawer-header"
      className={cn(
        "shrink-0 border-b border-border/80 bg-table-header px-4 pt-2 pb-3.5 pr-14 md:px-6 md:py-4 md:pr-14",
        className,
      )}
      {...props}
    />
  );
}

function DetailDrawerTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="detail-drawer-title"
      className={cn("text-base font-semibold tracking-tight text-foreground md:text-lg", className)}
      {...props}
    />
  );
}

function DetailDrawerDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="detail-drawer-description"
      className={cn("mt-1 text-xs leading-relaxed text-muted-foreground md:text-sm", className)}
      {...props}
    />
  );
}

function DetailDrawerBody({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="detail-drawer-body"
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain divide-y divide-border/70 max-md:last:pb-[max(1rem,env(safe-area-inset-bottom,0px))]",
        className,
      )}
      {...props}
    />
  );
}

/**
 * 桌面端左右双栏主体容器（方案 5）：
 * - ≥768px：左主内容区（~61% 实底）+ 右属性侧栏（~39% 轻染色底），双栏各自独立滚动
 * - <768px：自动纵向堆叠为单栏统一滚动，与 Bottom Sheet 完美兼容
 */
function DetailDrawerSplit({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="detail-drawer-split"
      className={cn(
        "min-h-0 flex-1 overflow-y-auto overscroll-contain flex flex-col divide-y divide-border/70",
        "md:grid md:grid-cols-[minmax(0,1.55fr)_minmax(280px,1fr)] md:overflow-hidden md:divide-y-0",
        className,
      )}
      {...props}
    />
  );
}

function DetailDrawerMain({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="detail-drawer-main"
      className={cn(
        "min-w-0 bg-popover divide-y divide-border/70 md:min-h-0 md:overflow-y-auto md:overscroll-contain",
        className,
      )}
      {...props}
    />
  );
}

function DetailDrawerAside({ className, ...props }: React.ComponentProps<"aside">) {
  return (
    <aside
      data-slot="detail-drawer-aside"
      className={cn(
        "min-w-0 bg-table-header/75 divide-y divide-border/70 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:border-l md:border-border/75",
        className,
      )}
      {...props}
    />
  );
}

interface DetailDrawerSectionProps extends Omit<React.ComponentProps<"section">, "title"> {
  title?: React.ReactNode;
  extra?: React.ReactNode;
  /** 轻底色分区（替代套娃卡片边框） */
  tinted?: boolean;
}

function DetailDrawerSection({
  title,
  extra,
  tinted = false,
  className,
  children,
  ...props
}: DetailDrawerSectionProps) {
  return (
    <section
      data-slot="detail-drawer-section"
      className={cn(
        "px-4 py-4 md:px-6",
        tinted && "bg-muted/30 dark:bg-muted/15",
        className,
      )}
      {...props}
    >
      {(title || extra) ? (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title ? (
            <h3 className="text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {title}
            </h3>
          ) : <span />}
          {extra ? <div className="text-xs text-muted-foreground">{extra}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

interface DetailDrawerGridProps extends React.ComponentProps<"dl"> {
  cols?: 1 | 2 | 3;
}

function DetailDrawerGrid({ cols = 2, className, ...props }: DetailDrawerGridProps) {
  return (
    <dl
      data-slot="detail-drawer-grid"
      className={cn(
        "grid gap-x-4 gap-y-3",
        cols === 1
          ? "grid-cols-1"
          : cols === 3
            ? "grid-cols-2 sm:grid-cols-3"
            : "grid-cols-2 sm:grid-cols-2",
        className,
      )}
      {...props}
    />
  );
}

interface DetailDrawerFieldProps {
  label: React.ReactNode;
  value?: React.ReactNode;
  /** 字符串空值判定；设为 true 时即使空值也保留占位 */
  keepEmpty?: boolean;
  /** 横跨整行 */
  fullWidth?: boolean;
  /** 数字/编号等宽展示 */
  tabular?: boolean;
  className?: string;
}

function DetailDrawerField({
  label,
  value,
  keepEmpty = false,
  fullWidth = false,
  tabular = false,
  className,
}: DetailDrawerFieldProps) {
  if (!keepEmpty) {
    if (value === null || value === undefined || value === false) return null;
    if ((typeof value === "string" || typeof value === "number") && isEmptyDetailValue(value)) {
      return null;
    }
  }

  return (
    <div className={cn("min-w-0", fullWidth && "col-span-full", className)}>
      <dt className="text-[11px] font-medium text-muted-foreground">{label}</dt>
      <dd
        className={cn(
          "mt-0.5 break-words text-sm leading-5 text-foreground",
          tabular && "tabular-nums",
        )}
      >
        {value ?? "-"}
      </dd>
    </div>
  );
}

function DetailDrawerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="detail-drawer-footer"
      className={cn(
        "shrink-0 flex flex-wrap items-center justify-end gap-2 border-t border-border/80 bg-popover px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] md:px-6",
        "[&_button]:min-h-[44px] md:[&_button]:min-h-[36px]",
        className,
      )}
      {...props}
    />
  );
}

export {
  DetailDrawer,
  DetailDrawerAside,
  DetailDrawerBody,
  DetailDrawerClose,
  DetailDrawerContent,
  DetailDrawerDescription,
  DetailDrawerField,
  DetailDrawerFooter,
  DetailDrawerGrid,
  DetailDrawerHeader,
  DetailDrawerMain,
  DetailDrawerOverlay,
  DetailDrawerSection,
  DetailDrawerSplit,
  DetailDrawerTitle,
  DetailDrawerTrigger,
};
