import { useEffect, useMemo, useRef, useState } from "react";
import { cn } from "@/lib/utils";

type ParsedPart =
  | { kind: "text"; text: string }
  | {
      kind: "number";
      text: string;
      target: number;
      decimals: number;
      grouped: boolean;
    };

const NUMBER_PATTERN = /-?\d[\d,]*(?:\.\d+)?/g;

function parseValue(value: string): ParsedPart[] {
  const parts: ParsedPart[] = [];
  let cursor = 0;
  for (const match of value.matchAll(NUMBER_PATTERN)) {
    const index = match.index ?? 0;
    if (index > cursor) {
      parts.push({ kind: "text", text: value.slice(cursor, index) });
    }
    const text = match[0];
    const numeric = Number(text.replace(/,/g, ""));
    if (Number.isFinite(numeric)) {
      parts.push({
        kind: "number",
        text,
        target: numeric,
        decimals: text.includes(".") ? (text.split(".")[1]?.length ?? 0) : 0,
        grouped: text.includes(","),
      });
    } else {
      parts.push({ kind: "text", text });
    }
    cursor = index + text.length;
  }
  if (cursor < value.length) {
    parts.push({ kind: "text", text: value.slice(cursor) });
  }
  return parts;
}

function formatNumber(value: number, decimals: number, grouped: boolean): string {
  if (grouped) {
    return value.toLocaleString("en-US", {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals,
    });
  }
  return value.toFixed(decimals);
}

function prefersReducedMotion(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches
  );
}

interface AnimatedValueProps {
  value: string;
  duration?: number;
  delay?: number;
  className?: string;
}

/**
 * Counts every numeric token in a display string up to its target value while
 * preserving prefix/suffix text, separators, and decimal precision. Subsequent
 * updates animate from the currently displayed value to the new one.
 */
export function AnimatedValue({ value, duration = 900, delay = 0, className }: AnimatedValueProps) {
  const parts = useMemo(() => parseValue(value), [value]);
  const targets = useMemo(
    () =>
      parts
        .filter((part): part is Extract<ParsedPart, { kind: "number" }> => part.kind === "number")
        .map((part) => part.target),
    [parts],
  );
  const targetsKey = targets.join("|");
  const [displayValues, setDisplayValues] = useState<number[]>(() =>
    prefersReducedMotion() ? targets : targets.map(() => 0),
  );
  const currentRef = useRef(displayValues);
  currentRef.current = displayValues;

  useEffect(() => {
    const targetValues = targetsKey === "" ? [] : targetsKey.split("|").map(Number);
    if (targetValues.length === 0) {
      setDisplayValues([]);
      return;
    }
    if (prefersReducedMotion()) {
      currentRef.current = targetValues;
      setDisplayValues(targetValues);
      return;
    }
    const current = currentRef.current;
    const from = current.length === targetValues.length ? current : targetValues.map(() => 0);
    if (from.every((entry, index) => entry === targetValues[index])) {
      return;
    }

    let raf = 0;
    let start: number | null = null;
    const timer = window.setTimeout(() => {
      const step = (now: number) => {
        if (start === null) start = now;
        const progress = Math.min(1, (now - start) / duration);
        const eased = 1 - Math.pow(1 - progress, 3);
        const next = targetValues.map(
          (target, index) => from[index] + (target - from[index]) * eased,
        );
        currentRef.current = next;
        setDisplayValues(next);
        if (progress < 1) {
          raf = requestAnimationFrame(step);
        } else {
          currentRef.current = targetValues;
          setDisplayValues(targetValues);
        }
      };
      raf = requestAnimationFrame(step);
    }, delay);

    return () => {
      window.clearTimeout(timer);
      cancelAnimationFrame(raf);
    };
    // targetsKey captures the target values without depending on array identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [targetsKey, duration, delay]);

  if (targets.length === 0) {
    return <span className={className}>{value}</span>;
  }

  let numberIndex = 0;
  return (
    <span className={cn("tabular-nums", className)} aria-label={value}>
      {parts.map((part, index) => {
        if (part.kind === "text") return <span key={index}>{part.text}</span>;
        const current = displayValues[numberIndex] ?? targets[numberIndex] ?? part.target;
        numberIndex += 1;
        return (
          <span key={index} aria-hidden="true">
            {formatNumber(current, part.decimals, part.grouped)}
          </span>
        );
      })}
    </span>
  );
}
