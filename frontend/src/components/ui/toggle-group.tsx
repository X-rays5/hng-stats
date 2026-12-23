import * as React from "react";
import * as ToggleGroupPrimitive from "@radix-ui/react-toggle-group";
import { cn } from "@/lib/utils";

const ToggleGroup = React.forwardRef<
  React.ComponentRef<typeof ToggleGroupPrimitive.Root>,
  React.ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Root>
>(({ className, children, ...props }, ref) => (
  <ToggleGroupPrimitive.Root ref={ref} className={cn("flex items-center", className)} {...props}>
    {children}
  </ToggleGroupPrimitive.Root>
));
ToggleGroup.displayName = ToggleGroupPrimitive.Root.displayName;

const ToggleGroupItem = React.forwardRef<
  React.ComponentRef<typeof ToggleGroupPrimitive.Item>,
  React.ComponentPropsWithoutRef<typeof ToggleGroupPrimitive.Item>
>(({ className, children, ...props }, ref) => (
  <ToggleGroupPrimitive.Item
    ref={ref}
    className={cn(
      "-ml-[2px] inline-flex h-8 shrink-0 items-center justify-center whitespace-nowrap border-2 border-[var(--border-hard)] bg-[var(--surface)] px-3 font-mono text-[10px] font-bold uppercase tracking-[0.08em] text-[var(--text)] transition-[background-color,color,box-shadow,transform] duration-150 ease-out first:ml-0 hover:bg-[var(--invert-bg)] hover:text-[var(--invert-fg)] hover:-translate-y-px focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] data-[state=on]:bg-[var(--accent)] data-[state=on]:text-[var(--accent-fg)] data-[state=on]:hover:bg-[var(--accent)] data-[state=on]:hover:text-[var(--accent-fg)] rounded-none",
      className,
    )}
    {...props}
  >
    {children}
  </ToggleGroupPrimitive.Item>
));
ToggleGroupItem.displayName = ToggleGroupPrimitive.Item.displayName;

export { ToggleGroup, ToggleGroupItem };
