import type { ReactNode } from "react";
import { AlertTriangle, Inbox } from "lucide-react";
import { cn } from "@/lib/utils";

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: ReactNode;
  tone?: "default" | "error" | "warning";
  className?: string;
}

export function EmptyState({
  title,
  description,
  action,
  tone = "default",
  className,
}: EmptyStateProps) {
  const Icon = tone === "default" ? Inbox : AlertTriangle;
  const iconClass =
    tone === "error"
      ? "text-[var(--error)]"
      : tone === "warning"
        ? "text-[var(--warning)]"
        : "text-[var(--text-muted)]";
  return (
    <div className={cn("hng-empty", className)} role={tone === "error" ? "alert" : "status"}>
      <Icon className={cn("h-6 w-6", iconClass)} aria-hidden="true" />
      <div className="font-mono text-[12px] font-black uppercase tracking-[0.06em] text-[var(--text)]">
        {title}
      </div>
      {description ? (
        <p className="max-w-lg text-[12px] leading-relaxed text-[var(--text-secondary)]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}
