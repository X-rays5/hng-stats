import { useEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { cn } from "@/lib/utils";

interface CopyButtonProps {
  value: string;
  /** Accessible/tooltip name, e.g. "town name Aurich". Defaults to the value. */
  label?: string;
  className?: string;
  iconClassName?: string;
}

async function writeClipboard(value: string): Promise<void> {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(value);
      return;
    } catch {
      // Fall back to execCommand when the Clipboard API is denied/unavailable.
    }
  }
  const area = document.createElement("textarea");
  area.value = value;
  area.setAttribute("readonly", "");
  area.style.position = "fixed";
  area.style.opacity = "0";
  document.body.appendChild(area);
  try {
    area.select();
    const ok = document.execCommand("copy");
    if (!ok) throw new Error("Copy command failed");
  } finally {
    area.remove();
  }
}

/** Small icon button that copies a value and briefly confirms with a check mark. */
export function CopyButton({ value, label, className, iconClassName }: CopyButtonProps) {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);
  const name = label ?? value;

  useEffect(
    () => () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    },
    [],
  );

  const copy = async () => {
    try {
      await writeClipboard(value);
      setCopied(true);
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1600);
    } catch {
      setCopied(false);
    }
  };

  return (
    <button
      type="button"
      onClick={(event) => {
        event.stopPropagation();
        void copy();
      }}
      aria-label={copied ? `Copied ${name}` : `Copy ${name}`}
      title={copied ? "Copied!" : `Copy ${name}`}
      className={cn(
        "inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center border-2 border-[var(--border-hard)] bg-[var(--surface)] text-[var(--text-secondary)] shadow-[2px_2px_0_var(--shadow-hard)] transition-[background-color,color,transform,box-shadow] duration-150 ease-out hover:-translate-y-px hover:bg-[var(--accent-soft)] hover:text-[var(--text)] active:translate-x-[1px] active:translate-y-[1px] active:shadow-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus)]",
        copied &&
          "bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]",
        className,
      )}
    >
      {copied ? (
        <Check className={cn("h-3.5 w-3.5", iconClassName)} aria-hidden="true" />
      ) : (
        <Copy className={cn("h-3.5 w-3.5", iconClassName)} aria-hidden="true" />
      )}
    </button>
  );
}
