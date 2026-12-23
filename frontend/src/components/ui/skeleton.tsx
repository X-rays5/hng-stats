import * as React from "react";
import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <div
      className={cn("animate-pulse border-2 border-[var(--border)] bg-[var(--surface-muted)]", className)}
      {...props}
    />
  );
}

export { Skeleton };
