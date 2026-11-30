import { HTMLAttributes, TdHTMLAttributes, ThHTMLAttributes } from "react";
import { cn } from "@/lib/utils";

// En pantallas angostas la última columna (las acciones) queda fija a la derecha mientras se desliza la tabla
const STICKY_ACTIONS =
  "max-md:[&_tr>*:last-child]:sticky max-md:[&_tr>*:last-child]:right-0 max-md:[&_tr>*:last-child]:bg-carbon-850 max-md:[&_tr>*:last-child]:px-2 max-md:[&_tr>*:last-child]:shadow-[-10px_0_10px_-10px_rgb(0_0_0/0.9)]";

export function Table({ className, stickyActions, ...props }: HTMLAttributes<HTMLTableElement> & { stickyActions?: boolean }) {
  return (
    <div className="overflow-x-auto rounded-xl border border-carbon-700">
      <table className={cn("w-full border-collapse text-sm", stickyActions && STICKY_ACTIONS, className)} {...props} />
    </div>
  );
}

export function Thead({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <thead className={cn("bg-carbon-800/60", className)} {...props} />;
}

export function Tbody({ className, ...props }: HTMLAttributes<HTMLTableSectionElement>) {
  return <tbody className={cn("divide-y divide-carbon-700/70", className)} {...props} />;
}

export function Tr({ className, ...props }: HTMLAttributes<HTMLTableRowElement>) {
  return (
    <tr
      className={cn("transition-colors hover:bg-carbon-800/50", className)}
      {...props}
    />
  );
}

export function Th({ className, ...props }: ThHTMLAttributes<HTMLTableCellElement>) {
  return (
    <th
      className={cn(
        "px-4 py-3 text-left text-xs font-semibold uppercase tracking-wide text-carbon-300",
        className
      )}
      {...props}
    />
  );
}

export function Td({ className, ...props }: TdHTMLAttributes<HTMLTableCellElement>) {
  return (
    <td className={cn("px-4 py-3 text-carbon-100", className)} {...props} />
  );
}
