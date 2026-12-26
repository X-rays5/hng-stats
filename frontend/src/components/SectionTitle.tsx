import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** Section eyebrow with a trailing rule, optionally with right-aligned actions. */
export function SectionTitle({
  children,
  actions,
  className,
}: {
  children: ReactNode;
  actions?: ReactNode;
  className?: string;
}) {
  if (actions) {
    return (
      <div className={cn("flex flex-wrap items-center justify-between gap-3", className)}>
        <div className="hng-section-title min-w-[140px] flex-1">{children}</div>
        {actions}
      </div>
    );
  }
  return <div className={cn("hng-section-title", className)}>{children}</div>;
}
