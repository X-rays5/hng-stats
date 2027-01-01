import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

interface PageHeaderProps {
  eyebrow: string;
  title: string;
  description?: string;
  actions?: ReactNode;
  children?: ReactNode;
  className?: string;
}

export function PageHeader({
  eyebrow,
  title,
  description,
  actions,
  children,
  className,
}: PageHeaderProps) {
  return (
    <header
      className={cn(
        "relative overflow-hidden border-2 border-[var(--border-hard)] bg-[var(--surface)] shadow-[4px_4px_0_var(--shadow-hard)]",
        className,
      )}
    >
      <div
        className="hng-accent-bar absolute inset-y-0 left-0 w-1.5 bg-[var(--accent)]"
        aria-hidden="true"
      />
      <div className="flex flex-col gap-4 py-5 pr-5 pl-6 sm:flex-row sm:items-end sm:justify-between sm:py-6 sm:pr-6 sm:pl-7">
        <div className="min-w-0 max-w-3xl">
          <div className="hng-eyebrow">{eyebrow}</div>
          <h1 className="mt-2 font-sans text-[26px] leading-[1.05] font-black tracking-[-0.04em] text-[var(--text)] uppercase sm:text-[32px]">
            {title}
          </h1>
          {description ? (
            <p className="mt-2 max-w-2xl text-[13px] leading-relaxed text-[var(--text-secondary)] sm:text-sm">
              {description}
            </p>
          ) : null}
          {children}
        </div>
        {actions ? (
          <div className="flex min-w-0 max-w-full shrink-0 flex-wrap items-center gap-2 sm:justify-end">
            {actions}
          </div>
        ) : null}
      </div>
    </header>
  );
}
