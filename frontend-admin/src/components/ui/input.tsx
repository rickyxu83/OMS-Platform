import * as React from "react";

import { cn } from "@/lib/utils";

const Input = React.forwardRef<HTMLInputElement, React.ComponentProps<"input">>(
  ({ className, type, ...props }, ref) => {
    const isDateInput = type === "date" || type === "time";
    const isDateTimeInput = type === "datetime-local";
    const isCompactDate = (props as Record<string, unknown>)["data-compact-date"] === "true";

    return (
      <input
        type={type}
        data-slot="input"
        ref={ref}
        className={cn(
          "file:text-foreground placeholder:text-muted-foreground selection:bg-primary selection:text-primary-foreground flex h-9 w-full min-w-0 rounded-md border border-input bg-card dark:bg-input-background px-3 py-1 text-base shadow-sm transition-[background-color,border-color,color,box-shadow] outline-none file:inline-flex file:h-7 file:border-0 file:bg-transparent file:text-sm file:font-medium hover:bg-accent/35 disabled:pointer-events-none disabled:cursor-not-allowed disabled:bg-muted disabled:text-muted-foreground disabled:opacity-70 md:text-sm",
          "focus-visible:border-primary focus-visible:ring-primary/20 focus-visible:ring-[3px]",
          "aria-invalid:ring-destructive/20 dark:aria-invalid:ring-destructive/40 aria-invalid:border-destructive",
          className,
          isDateInput && !isCompactDate && "min-w-full sm:min-w-[11.5rem]",
          isDateTimeInput && !isCompactDate && "min-w-full sm:min-w-[14.5rem]",
        )}
        {...props}
      />
    );
  },
);
Input.displayName = "Input";

export { Input };
