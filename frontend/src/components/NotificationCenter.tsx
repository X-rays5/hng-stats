import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { cn } from "@/lib/utils";

export type NotificationVariant = "error" | "warning" | "success" | "default";

export interface NotificationInput {
  key?: string;
  title: string;
  message: string;
  variant?: NotificationVariant;
}

interface NotificationItem extends Required<Pick<NotificationInput, "title" | "message">> {
  id: string;
  variant: NotificationVariant;
}

interface NotificationContextValue {
  notify: (input: NotificationInput) => void;
  dismiss: (key: string) => void;
}

const NotificationContext = createContext<NotificationContextValue | null>(null);

const VARIANT_CLASS: Record<NotificationVariant, string> = {
  error: "border-l-[6px] border-l-[var(--error)]",
  warning: "border-l-[6px] border-l-[var(--warning)]",
  success: "border-l-[6px] border-l-[var(--success)]",
  default: "border-l-[6px] border-l-[var(--accent)]",
};

const TITLE_CLASS: Record<NotificationVariant, string> = {
  error: "text-[var(--error)]",
  warning: "text-[var(--warning)]",
  success: "text-[var(--success)]",
  default: "text-[var(--text)]",
};

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<NotificationItem[]>([]);

  const dismiss = useCallback((key: string) => {
    setItems((current) => current.filter((item) => item.id !== key));
  }, []);

  const notify = useCallback((input: NotificationInput) => {
    const id = input.key ?? `${input.title}:${input.message}`;
    setItems((current) => {
      const next: NotificationItem = {
        id,
        title: input.title,
        message: input.message,
        variant: input.variant ?? "error",
      };
      return [next, ...current.filter((item) => item.id !== id)].slice(0, 6);
    });
  }, []);

  const value = useMemo(() => ({ notify, dismiss }), [dismiss, notify]);

  return (
    <NotificationContext.Provider value={value}>
      {children}
      <div
        aria-live="polite"
        className="pointer-events-none fixed top-[116px] right-3 z-[60] flex w-[min(380px,calc(100vw-1.5rem))] flex-col gap-2 sm:top-20 sm:right-5"
      >
        {items.map((item) => (
          <div
            key={item.id}
            role={item.variant === "error" ? "alert" : "status"}
            className={cn(
              "hng-enter pointer-events-auto flex items-start gap-3 border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3.5 py-3 shadow-[4px_4px_0_var(--shadow-hard)]",
              VARIANT_CLASS[item.variant],
            )}
          >
            <div className="min-w-0 flex-1">
              <div className={cn("font-mono text-[10px] font-black uppercase tracking-[0.1em]", TITLE_CLASS[item.variant])}>
                {item.title}
              </div>
              <div className="mt-1 break-words font-sans text-[12px] leading-snug text-[var(--text-secondary)]">
                {item.message}
              </div>
            </div>
            <button
              type="button"
              aria-label="Dismiss notification"
              onClick={() => dismiss(item.id)}
              className="flex h-6 w-6 shrink-0 items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] font-mono text-[12px] font-black leading-none text-[var(--text)] transition-colors hover:bg-[var(--invert-bg)] hover:text-[var(--invert-fg)]"
            >
              ×
            </button>
          </div>
        ))}
      </div>
    </NotificationContext.Provider>
  );
}

export function useNotifications(): NotificationContextValue {
  const context = useContext(NotificationContext);
  if (!context) {
    throw new Error("useNotifications must be used inside NotificationProvider");
  }
  return context;
}
