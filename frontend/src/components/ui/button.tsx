import * as React from "react";
import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { cn } from "@/lib/utils";

const buttonVariants = cva(
  "inline-flex cursor-pointer items-center justify-center gap-2 whitespace-nowrap rounded-none border-2 border-[var(--border-hard)] font-mono text-[11px] font-bold uppercase tracking-[0.07em] shadow-[2px_2px_0_var(--shadow-hard)] transition-[transform,box-shadow,background-color,color,opacity] duration-150 ease-out hover:-translate-y-px active:translate-x-[2px] active:translate-y-[2px] active:shadow-none disabled:pointer-events-none disabled:opacity-50 disabled:shadow-none",
  {
    variants: {
      variant: {
        default:
          "bg-[var(--accent)] text-[var(--accent-fg)] hover:bg-[var(--accent-strong)] hover:text-[var(--accent-fg)]",
        outline:
          "bg-[var(--surface)] text-[var(--text)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]",
        ghost:
          "border-transparent bg-transparent text-[var(--text-secondary)] shadow-none hover:bg-[var(--surface-muted)] hover:text-[var(--text)]",
      },
      size: {
        default: "h-10 px-3.5",
        sm: "h-8 px-2.5 text-[10px]",
        icon: "h-10 w-10",
      },
    },
    defaultVariants: {
      variant: "outline",
      size: "default",
    },
  },
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>, VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, ...props }, ref) => {
    const Comp = asChild ? Slot : "button";
    return (
      <Comp className={cn(buttonVariants({ variant, size, className }))} ref={ref} {...props} />
    );
  },
);
Button.displayName = "Button";

export { Button, buttonVariants };
