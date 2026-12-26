import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { createPortal } from "react-dom";
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from "lucide-react";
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

const VARIANT: Record<
  NotificationVariant,
  { accent: string; icon: typeof Info; iconClass: string }
> = {
  error: { accent: "border-l-[var(--error)]", icon: XCircle, iconClass: "text-[var(--error)]" },
  warning: {
    accent: "border-l-[var(--warning)]",
    icon: AlertTriangle,
    iconClass: "text-[var(--warning)]",
  },
  success: {
    accent: "border-l-[var(--success)]",
    icon: CheckCircle2,
    iconClass: "text-[var(--success)]",
  },
  default: { accent: "border-l-[var(--accent)]", icon: Info, iconClass: "text-[var(--accent)]" },
};

function NotificationCard({
  item,
  onDismiss,
}: {
  item: NotificationItem;
  onDismiss: (id: string) => void;
}) {
  const meta = VARIANT[item.variant];
  const Icon = meta.icon;

  useEffect(() => {
    if (item.variant === "error") return;
    const timer = window.setTimeout(() => onDismiss(item.id), 9000);
    return () => window.clearTimeout(timer);
  }, [item.id, item.message, item.title, item.variant, onDismiss]);

  return (
    <div
      role={item.variant === "error" ? "alert" : "status"}
      className={cn(
        "hng-toast-in pointer-events-auto flex items-start gap-3 border-2 border-l-[5px] border-[var(--border-hard)] bg-[var(--surface-raised)] px-3.5 py-3 shadow-[4px_4px_0_var(--shadow-hard)]",
        meta.accent,
      )}
    >
      <Icon className={cn("mt-0.5 h-4 w-4 shrink-0", meta.iconClass)} aria-hidden="true" />
      <div className="min-w-0 flex-1">
        <div className="font-mono text-[11px] font-black uppercase tracking-[0.07em] text-[var(--text)]">
          {item.title}
        </div>
        <div className="mt-1 break-words text-[12px] leading-snug text-[var(--text-secondary)]">
          {item.message}
        </div>
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(item.id)}
        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text)] transition-colors hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
      >
        <X className="h-3.5 w-3.5" />
      </button>
    </div>
  );
}

export function NotificationProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<NotificationItem[]>([]);
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    const updatePortalTarget = () => {
      const fullscreenElement = document.fullscreenElement;
      setPortalTarget(
        fullscreenElement instanceof HTMLElement ? fullscreenElement : document.body,
      );
    };
    updatePortalTarget();
    document.addEventListener("fullscreenchange", updatePortalTarget);
    return () => document.removeEventListener("fullscreenchange", updatePortalTarget);
  }, []);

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

  const toastStack = (
    <div className="pointer-events-none fixed right-3 bottom-3 z-[120] flex w-[min(400px,calc(100vw-1.5rem))] flex-col gap-2 sm:right-5 sm:bottom-5">
      {items.map((item) => (
        <NotificationCard key={item.id} item={item} onDismiss={dismiss} />
      ))}
    </div>
  );

  return (
    <NotificationContext.Provider value={value}>
      {children}
      {portalTarget
        ? createPortal(toastStack, portalTarget)
        : null}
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
