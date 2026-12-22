import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const alertVariants = cva(
  "flex items-start gap-3 border px-4 py-3 font-mono text-xs leading-relaxed rounded-none shadow-none",
  {
    variants: {
      variant: {
        default: "border-[var(--border-strong)] bg-[var(--surface)] text-[var(--text)]",
        success: "border-[var(--success)] bg-transparent text-[var(--success)]",
        warning: "border-[var(--warning)] bg-transparent text-[var(--warning)]",
        error: "border-[var(--error)] bg-transparent text-[var(--error)]",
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
