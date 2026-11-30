import { cn, formatCurrency } from "@/lib/utils";
import { APP_TIMEZONE } from "@/lib/dates";

export interface TotalesVista {
  ingresos: number;
  egresos: number;
  correcciones: number;
  resultado: number;
}

function Fila({ label, value, className, strong }: { label: string; value: string; className?: string; strong?: boolean }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4">
      <dt className={cn("text-sm", strong ? "font-semibold text-white" : "text-carbon-300")}>{label}</dt>
      <dd className={cn("ml-auto font-bold tabular-nums tracking-tight", strong ? "text-2xl" : "text-lg", className ?? "text-white")}>{value}</dd>
    </div>
  );
}

/** Ingresos, egresos y resultado. El mismo bloque en Caja, la confirmación del cierre, el Resumen y el historial. */
export function Totales({ totales, resultadoLabel = "Resultado" }: { totales: TotalesVista; resultadoLabel?: string }) {
  return (
    <div>
      <dl className="space-y-2">
        <Fila label="Ingresos" value={formatCurrency(totales.ingresos)} className="text-emerald-400" />
        <Fila label="Egresos" value={formatCurrency(totales.egresos)} className="text-red-400" />
        {totales.correcciones !== 0 && <Fila label="Anulaciones de movimientos anteriores" value={formatCurrency(totales.correcciones)} />}
        <div className="border-t border-carbon-700 pt-2">
          <Fila label={resultadoLabel} value={formatCurrency(totales.resultado)} strong />
        </div>
      </dl>
      {totales.resultado < 0 && <p className="mt-1 text-right text-sm font-medium text-amber-400">Salió más de lo que entró</p>}
    </div>
  );
}

export const plural = (n: number) => `${n} ${n === 1 ? "movimiento" : "movimientos"}`;

/** "sáb 28/11/2026, 18:05" en hora argentina. */
export function fechaHora(value: string) {
  return new Date(value).toLocaleString("es-AR", {
    timeZone: APP_TIMEZONE,
    weekday: "short",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
}
