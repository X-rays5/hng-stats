import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "flex items-start gap-3 border px-4 py-3 font-mono text-xs leading-relaxed rounded-none shadow-none",
  {
    variants: {
      variant: {
        default: "border-[var(--border-strong)] bg-[var(--surface-muted)] text-[var(--text)]",
        success: "alert-success",
        warning: "alert-warning",
        error: "alert-error",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface AlertProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof alertVariants> {}

const Alert = React.forwardRef<HTMLDivElement, AlertProps>(({ className, variant, ...props }, ref) => (
  <div ref={ref} role="alert" className={cn(alertVariants({ variant }), className)} {...props} />
));
Alert.displayName = "Alert";

export { Alert, alertVariants };
