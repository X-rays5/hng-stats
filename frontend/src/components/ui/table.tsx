import * as React from "react";
import { cn } from "@/lib/utils";

const TableWrap = React.forwardRef<HTMLDivElement, React.HTMLAttributes<HTMLDivElement>>(
  ({ className, ...props }, ref) => (
    <div ref={ref} className={cn("hng-table-wrap", className)} {...props} />
  ),
);
TableWrap.displayName = "TableWrap";

const Table = React.forwardRef<HTMLTableElement, React.TableHTMLAttributes<HTMLTableElement>>(
  ({ className, ...props }, ref) => (
    <table ref={ref} className={cn("hng-table", className)} {...props} />
  ),
);
Table.displayName = "Table";

const THead = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => <thead ref={ref} className={className} {...props} />);
THead.displayName = "THead";

const TBody = React.forwardRef<
  HTMLTableSectionElement,
  React.HTMLAttributes<HTMLTableSectionElement>
>(({ className, ...props }, ref) => <tbody ref={ref} className={className} {...props} />);
TBody.displayName = "TBody";

const TR = React.forwardRef<HTMLTableRowElement, React.HTMLAttributes<HTMLTableRowElement>>(
  ({ className, ...props }, ref) => <tr ref={ref} className={className} {...props} />,
);
TR.displayName = "TR";

type CellProps = React.TdHTMLAttributes<HTMLTableCellElement>;

const TH = React.forwardRef<HTMLTableCellElement, CellProps>(
  ({ className, scope = "col", ...props }, ref) => (
    <th ref={ref} scope={scope} className={cn(className)} {...props} />
  ),
);
TH.displayName = "TH";

const TD = React.forwardRef<HTMLTableCellElement, CellProps>(({ className, ...props }, ref) => (
  <td ref={ref} className={cn(className)} {...props} />
));
TD.displayName = "TD";

/** Full-width empty / message row for data tables. */
function TableMessage({ colSpan, children }: { colSpan: number; children: React.ReactNode }) {
  return (
    <tr>
      <td
        colSpan={colSpan}
        className="px-4 py-9 text-center font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase"
      >
        {children}
      </td>
    </tr>
  );
}

/** Centered message block for an empty card/table body. */
function TableEmpty({ children }: { children: React.ReactNode }) {
  return (
    <div className="px-4 py-9 text-center font-mono text-[11px] font-bold tracking-[0.04em] text-[var(--text-muted)] uppercase">
      {children}
    </div>
  );
}

export { TableWrap, Table, THead, TBody, TR, TH, TD, TableMessage, TableEmpty };
