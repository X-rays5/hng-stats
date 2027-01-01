import * as React from "react";
import { cn } from "@/lib/utils";

export function StatGrid({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <div
      className={cn(
        "hng-stagger grid gap-px border-2 border-[var(--border-hard)] bg-[var(--border-hard)] shadow-[4px_4px_0_var(--shadow-hard)]",
        className,
      )}
    >
      {children}
    </div>
  );
}
