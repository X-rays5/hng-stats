import * as React from "react";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const badgeVariants = cva(
  "inline-flex items-center gap-1.5 border px-2 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wider rounded-none",
  {
    variants: {
      variant: {
        default: "border-[var(--border-strong)] bg-transparent text-[var(--text)]",
        muted: "border-[var(--border)] bg-[var(--surface-muted)] text-[var(--text-secondary)]",
        success: "border-[var(--success)] bg-transparent text-[var(--success)]",
        warning: "border-[var(--warning)] bg-transparent text-[var(--warning)]",
        error: "border-[var(--error)] bg-transparent text-[var(--error)]",
        accent: "border-[var(--accent)] bg-transparent text-[var(--accent)]",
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
