import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "hng-enter flex items-start gap-3 rounded-none border-2 border-[var(--border-hard)] px-4 py-3 font-mono text-[11px] font-bold uppercase leading-relaxed tracking-[0.03em] shadow-[3px_3px_0_var(--shadow-hard)]",
  {
    variants: {
      variant: {
        default: "bg-[var(--surface)] text-[var(--text)]",
        success: "alert-success",
        warning: "alert-warning",
        error: "alert-error",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface AlertProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof alertVariants> {}

const Alert = React.forwardRef<HTMLDivElement, AlertProps>(
  ({ className, variant, role, ...props }, ref) => (
    <div
      ref={ref}
      role={role ?? (variant === "error" ? "alert" : "status")}
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  ),
);
Alert.displayName = "Alert";

export { Alert, alertVariants };
