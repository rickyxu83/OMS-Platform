import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center justify-center rounded-md border px-2 py-0.5 text-xs font-medium w-fit whitespace-nowrap shrink-0 [&>svg]:size-3 gap-1 [&>svg]:pointer-events-none focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px] aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive transition-[color,box-shadow] overflow-hidden",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground [a&]:hover:bg-primary/90",
        secondary:
          "border-border/80 bg-muted text-muted-foreground [a&]:hover:bg-muted/80",
        draft:
          "border-border bg-muted/70 text-muted-foreground [a&]:hover:bg-muted",
        destructive:
          "border-destructive-border bg-destructive-soft text-destructive-text [a&]:hover:bg-destructive/15 focus-visible:ring-destructive/20 dark:focus-visible:ring-destructive/40",
        outline:
          "border-border bg-card text-foreground [a&]:hover:bg-accent [a&]:hover:text-accent-foreground",
        success:
          "border-success-border bg-success-soft text-success-text [a&]:hover:bg-success/15",
        warning:
          "border-warning-border bg-warning-soft text-warning-text [a&]:hover:bg-warning/15",
        info:
          "border-info-border bg-info-soft text-info-text [a&]:hover:bg-info/15",
        purple:
          "border-transparent bg-purple-600 text-white shadow hover:bg-purple-500",
        rose:
          "border-transparent bg-rose-600 text-white shadow hover:bg-rose-500",
        cyan:
          "border-transparent bg-cyan-600 text-white shadow hover:bg-cyan-500",
        teal:
          "border-transparent bg-teal-600 text-white shadow hover:bg-teal-500",
        orange:
          "border-transparent bg-orange-600 text-white shadow hover:bg-orange-500",
        lime:
          "border-transparent bg-lime-600 text-white shadow hover:bg-lime-500",
        fuchsia:
          "border-transparent bg-fuchsia-600 text-white shadow hover:bg-fuchsia-500",
        indigo:
          "border-transparent bg-indigo-600 text-white shadow hover:bg-indigo-500",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

const Badge = React.forwardRef<
  HTMLSpanElement,
  React.ComponentProps<"span"> &
    VariantProps<typeof badgeVariants> & { asChild?: boolean }
>(({ className, variant, asChild = false, ...props }, ref) => {
  const Comp = asChild ? Slot : "span";

  return (
    <Comp
      data-slot="badge"
      data-badge-variant={variant || "default"}
      ref={ref}
      className={cn(badgeVariants({ variant }), className)}
      {...props}
    />
  );
});
Badge.displayName = "Badge";

export { Badge, badgeVariants };
