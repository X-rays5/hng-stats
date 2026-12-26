import type { ReactNode } from "react";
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
  return (
    <div
      className={cn(
        "max-w-full overflow-x-auto overscroll-x-contain",
        className,
      )}
    >
      <ToggleGroup
        type="single"
        value={value}
        className="w-max"
        onValueChange={(next) => {
          if (next) onChange(next as T);
        }}
        aria-label={ariaLabel}
      >
        {options.map((option) => (
          <ToggleGroupItem
            key={option.value}
            value={option.value}
            className={cn("h-10 px-3 sm:px-4", itemClassName)}
          >
            {option.label}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </div>
  );
}
