"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { cn } from "@/lib/utils";

const TABS = [
  { href: "/cash-movements", label: "Caja" },
  { href: "/cash-movements/resumen", label: "Resumen" },
  { href: "/daily-closes", label: "Cierres" },
];

export function CajaTabs() {
  const pathname = usePathname();
  return (
    <nav aria-label="Secciones de Caja" className="no-print mb-5 grid max-w-xl grid-cols-3 gap-1 rounded-xl border border-carbon-700 bg-carbon-900 p-1">
      {TABS.map((tab) => {
        const active = pathname === tab.href;
        return (
          <Link
            key={tab.href}
            href={tab.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "rounded-lg px-3 py-2 text-center text-sm font-medium transition-colors",
              active ? "bg-carbon-700 text-white" : "text-carbon-300 hover:bg-carbon-800 hover:text-white"
            )}
          >
            {tab.label}
          </Link>
        );
      })}
    </nav>
  );
}
