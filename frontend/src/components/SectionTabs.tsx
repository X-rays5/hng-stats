import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { cn } from "@/lib/utils";

export interface SectionTabOption<T extends string> {
  value: T;
  label: ReactNode;
}

interface SectionTabsProps<T extends string> {
  value: T;
  options: ReadonlyArray<SectionTabOption<T>>;
  onChange: (value: T) => void;
  ariaLabel: string;
  className?: string;
  itemClassName?: string;
}

/** Horizontal single-select tab strip shared by War, Advisor, and Status filters. */
export function SectionTabs<T extends string>({
  value,
  options,
  onChange,
  ariaLabel,
  className,
  itemClassName,
}: SectionTabsProps<T>) {
  const containerRef = useRef<HTMLDivElement>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const itemRefs = useRef(new Map<T, HTMLButtonElement>());
  const [indicator, setIndicator] = useState<{ left: number; width: number } | null>(null);

  const updateIndicator = useCallback(() => {
    const wrap = groupRef.current;
    const active = itemRefs.current.get(value);
    if (!wrap || !active) return;
    const wrapRect = wrap.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    const next = {
      left: activeRect.left - wrapRect.left,
      width: activeRect.width,
    };
    setIndicator((previous) =>
      previous &&
      Math.abs(previous.left - next.left) < 0.5 &&
      Math.abs(previous.width - next.width) < 0.5
        ? previous
        : next,
    );
  }, [value]);

  useLayoutEffect(() => {
    updateIndicator();
  }, [updateIndicator, options]);

  useEffect(() => {
    const wrap = groupRef.current;
    const active = itemRefs.current.get(value);
    const observer = new ResizeObserver(updateIndicator);
    if (wrap) observer.observe(wrap);
    if (active) observer.observe(active);
    window.addEventListener("resize", updateIndicator);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", updateIndicator);
    };
  }, [updateIndicator, value, options]);

  useEffect(() => {
    const container = containerRef.current;
    const active = itemRefs.current.get(value);
    if (!container || !active) return;
    const containerRect = container.getBoundingClientRect();
    const activeRect = active.getBoundingClientRect();
    if (activeRect.left < containerRect.left) {
      container.scrollTo({
        left: container.scrollLeft + (activeRect.left - containerRect.left) - 8,
        behavior: "smooth",
      });
    } else if (activeRect.right > containerRect.right) {
      container.scrollTo({
        left: container.scrollLeft + (activeRect.right - containerRect.right) + 8,
        behavior: "smooth",
      });
    }
  }, [value]);

  return (
    <div
      ref={containerRef}
      className={cn("max-w-full overflow-x-auto overscroll-x-contain", className)}
    >
      <div ref={groupRef} className="relative w-max">
        {indicator ? (
          <span
            aria-hidden="true"
            className="pointer-events-none absolute top-0 bottom-0 z-0 border-2 border-[var(--border-hard)] bg-[var(--accent)] transition-[transform,width] duration-300 ease-[cubic-bezier(0.22,1,0.36,1)] will-change-transform motion-reduce:transition-none"
            style={{
              width: indicator.width,
              transform: `translateX(${indicator.left}px)`,
            }}
          />
        ) : null}
        <ToggleGroup
          type="single"
          value={value}
          className="relative z-10 w-max"
          onValueChange={(next) => {
            if (next) onChange(next as T);
          }}
          aria-label={ariaLabel}
        >
          {options.map((option) => (
            <ToggleGroupItem
              key={option.value}
              value={option.value}
              ref={(node) => {
                if (node) itemRefs.current.set(option.value, node);
                else itemRefs.current.delete(option.value);
              }}
              className={cn(
                "relative z-10 data-[state=on]:bg-transparent data-[state=on]:text-[var(--accent-fg)] data-[state=on]:hover:bg-transparent data-[state=on]:hover:text-[var(--accent-fg)]",
                "h-10 px-3 sm:px-4",
                itemClassName,
              )}
            >
              {option.label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>
    </div>
  );
}
