"use client";

import * as React from "react";
import * as DialogPrimitive from "@radix-ui/react-dialog";
import { XIcon } from "lucide-react";

import { cn } from "@/lib/utils";
import { usePenClick } from "@/lib/pen-click";

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />;
}

function DialogTrigger({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Trigger>) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />;
}

function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />;
}

function DialogClose({
  onClick,
  onPointerUp,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  // Apple Pencil 兜底：pen 点按不派发 click 时由 pointerup 合成一次（见 lib/pen-click.ts）
  const penHandlers = usePenClick<HTMLButtonElement>({ onClick, onPointerUp });
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} {...penHandlers} />;
}

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(
      "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/45 backdrop-blur-[1px] duration-200",
      className,
    )}
    {...props}
  />
));
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName;

export type DialogVariant = "default" | "form" | "confirm";

export interface DialogContentProps
  extends React.ComponentPropsWithoutRef<typeof DialogPrimitive.Content> {
  /**
   * 弹窗形态：
   * - default：通用居中弹窗
   * - form：编辑/新建表单（桌面/平板居中，手机端 <768px 底部滑出 sheet + 安全区适配）
   * - confirm：小型确认/原因弹窗（全端居中紧凑卡片，移动端按钮 ≥44px）
   */
  variant?: DialogVariant;
}

const DialogContent = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Content>,
  DialogContentProps
>(({ className, children, variant = "default", ...props }, ref) => {
  // 内置关闭按钮：Apple Pencil 兜底（见 lib/pen-click.ts）
  const closePenHandlers = usePenClick<HTMLButtonElement>({});
  const variantClasses =
    variant === "form"
      ? cn(
          // 手机端：底部弹出表单 sheet，单手可达、不挤占左右边距，上下均预留系统安全区
          "max-md:inset-x-0 max-md:bottom-0 max-md:top-auto max-md:left-0 max-md:translate-x-0 max-md:translate-y-0 max-md:max-w-none max-md:rounded-t-2xl max-md:rounded-b-none max-md:border-x-0 max-md:border-b-0 max-md:max-h-[min(92vh,calc(100vh-max(1.25rem,env(safe-area-inset-top,0px))))] max-md:supports-[height:100dvh]:max-h-[min(92dvh,calc(100dvh-max(1.25rem,env(safe-area-inset-top,0px))))] max-md:pb-[max(1rem,env(safe-area-inset-bottom,0px))]",
          "max-md:data-[state=open]:slide-in-from-bottom max-md:data-[state=closed]:slide-out-to-bottom",
          // 平板与桌面端：居中弹窗
          "md:top-[50%] md:left-[50%] md:translate-x-[-50%] md:translate-y-[-50%] md:max-h-[calc(100vh-2.5rem)] md:supports-[height:100dvh]:max-h-[calc(100dvh-2.5rem)] md:max-w-lg md:rounded-2xl",
          "md:data-[state=closed]:zoom-out-95 md:data-[state=open]:zoom-in-95",
        )
      : variant === "confirm"
        ? "top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] max-h-[calc(100vh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] supports-[height:100dvh]:max-h-[calc(100dvh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] max-w-[calc(100%-1.5rem)] rounded-2xl sm:max-w-[440px] data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95"
        : "top-[50%] left-[50%] translate-x-[-50%] translate-y-[-50%] max-h-[calc(100vh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] supports-[height:100dvh]:max-h-[calc(100dvh-2rem-env(safe-area-inset-top,0px)-env(safe-area-inset-bottom,0px))] max-w-[calc(100%-1.5rem)] rounded-xl sm:max-w-lg sm:rounded-2xl data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95";

  return (
  <DialogPortal>
    <DialogOverlay />
    <DialogPrimitive.Content
      ref={ref}
      data-slot="dialog-content"
      data-variant={variant}
      className={cn(
        "bg-popover text-popover-foreground border-border/80 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed z-50 grid w-full gap-4 overflow-y-auto overscroll-contain border p-4 shadow-2xl duration-200 sm:p-6",
        variantClasses,
        className,
      )}
      {...props}
    >
      {variant === "form" ? (
        <div aria-hidden="true" className="flex shrink-0 justify-center pt-1 md:hidden">
          <span className="h-1.5 w-10 rounded-full bg-muted-foreground/30" />
        </div>
      ) : null}
      {children}
      <DialogPrimitive.Close
        {...closePenHandlers}
        aria-label="关闭"
        className="ring-offset-background focus:ring-ring data-[state=open]:bg-accent data-[state=open]:text-muted-foreground absolute top-2.5 right-2.5 flex h-10 w-10 items-center justify-center rounded-full text-muted-foreground opacity-80 transition-colors hover:bg-muted hover:text-foreground hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none sm:top-3.5 sm:right-3.5 sm:h-8 sm:w-8 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
      >
        <XIcon />
        <span className="sr-only">Close</span>
      </DialogPrimitive.Close>
    </DialogPrimitive.Content>
  </DialogPortal>
  );
});
DialogContent.displayName = DialogPrimitive.Content.displayName;

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-1.5 pr-9 text-left", className)}
      {...props}
    />
  );
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end [&_button]:min-h-[44px] sm:[&_button]:min-h-[36px]",
        className,
      )}
      {...props}
    />
  );
}

function DialogTitle({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title>) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn("text-lg leading-none font-semibold", className)}
      {...props}
    />
  );
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
};
