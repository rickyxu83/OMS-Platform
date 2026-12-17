"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { usePenClick } from "@/lib/pen-click";
import { isEmptyDetailValue } from "@/lib/detail-links";

/**
 * 响应式详情抽屉组件（基于 Radix Dialog）：
 * - 桌面端（≥1024px）：右侧滑出抽屉（560px / 640px），左侧保留列表上下文
 * - 平板端（768–1023px）：右侧滑出抽屉（约 70vw）
 * - 手机端（<768px）：底部滑出全高/近全高 Bottom Sheet，支持顶部手柄下拉手势关闭与安全区适配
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
      "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/35 backdrop-blur-[1px] duration-200",
      className,
    )}
    {...props}
  />
));
DetailDrawerOverlay.displayName = "DetailDrawerOverlay";

export interface DetailDrawerContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  /** 桌面端宽度档位：md=580px（标准详情），lg=640px（复杂多子表详情） */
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
      ? "md:w-[72vw] md:max-w-[660px] lg:w-[640px] lg:max-w-[52vw]"
      : "md:w-[68vw] md:max-w-[600px] lg:w-[580px] lg:max-w-[48vw]";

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
          // 公共基础：抽屉用 bg-card，与雾灰/深色画布清晰分层，flex 纵向布局（固定顶/底 + 中间滚动）
          "bg-card text-card-foreground fixed z-50 flex flex-col overflow-hidden shadow-2xl outline-none",
          "data-[state=open]:animate-in data-[state=closed]:animate-out duration-200",
          // 手机端（<768px）：底部滑出近全高 Bottom Sheet
          "max-md:inset-x-0 max-md:bottom-0 max-md:top-auto max-md:h-[92vh] max-md:supports-[height:100dvh]:h-[92dvh] max-md:w-full max-md:rounded-t-2xl max-md:border-t max-md:border-border/80",
          "max-md:data-[state=open]:slide-in-from-bottom max-md:data-[state=closed]:slide-out-to-bottom",
          // 平板与桌面端（≥768px）：右侧滑出抽屉
          "md:inset-y-0 md:right-0 md:left-auto md:top-0 md:h-screen md:supports-[height:100dvh]:h-dvh md:rounded-none md:border-l md:border-border/80",
          "md:data-[state=open]:slide-in-from-right md:data-[state=closed]:slide-out-to-right",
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
            className="ring-offset-background focus:ring-ring absolute top-2.5 right-2.5 z-10 flex h-11 w-11 items-center justify-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none md:top-3.5 md:right-4 md:h-9 md:w-9 [&_svg]:pointer-events-none [&_svg]:size-4"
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
        "shrink-0 border-b border-border/80 bg-card/95 px-4 pt-2 pb-3.5 pr-14 backdrop-blur-sm md:px-6 md:py-4 md:pr-14",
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
        "min-h-0 flex-1 overflow-y-auto overscroll-contain divide-y divide-border/70",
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
  cols?: 2 | 3;
}

function DetailDrawerGrid({ cols = 2, className, ...props }: DetailDrawerGridProps) {
  return (
    <dl
      data-slot="detail-drawer-grid"
      className={cn(
        "grid grid-cols-2 gap-x-4 gap-y-3",
        cols === 3 ? "sm:grid-cols-3" : "sm:grid-cols-2",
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
        "shrink-0 flex flex-wrap items-center justify-end gap-2 border-t border-border/80 bg-card/95 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] backdrop-blur-sm md:px-6",
        "[&_button]:min-h-[44px] md:[&_button]:min-h-[36px]",
        className,
      )}
      {...props}
    />
  );
}

export {
  DetailDrawer,
  DetailDrawerBody,
  DetailDrawerClose,
  DetailDrawerContent,
  DetailDrawerDescription,
  DetailDrawerField,
  DetailDrawerFooter,
  DetailDrawerGrid,
  DetailDrawerHeader,
  DetailDrawerOverlay,
  DetailDrawerSection,
  DetailDrawerTitle,
  DetailDrawerTrigger,
};
