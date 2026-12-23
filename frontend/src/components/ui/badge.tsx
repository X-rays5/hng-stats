import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 border-2 px-2 py-0.5 font-mono text-[10px] font-bold uppercase tracking-[0.08em] rounded-none",
  {
    variants: {
      variant: {
        default: "border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text)]",
        muted: "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]",
        success: "badge-success",
        warning: "badge-warning",
        error: "badge-error",
        accent: "badge-accent",
      },
    },
    defaultVariants: { variant: "default" },
  },
);

export interface BadgeProps extends React.HTMLAttributes<HTMLDivElement>, VariantProps<typeof badgeVariants> {}

function Badge({ className, variant, ...props }: BadgeProps) {
  return <div className={cn(badgeVariants({ variant }), className)} {...props} />;
}

export { Badge, badgeVariants };
