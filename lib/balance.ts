// Saldo de Caja. El saldo se ACUMULA desde el último cierre: no depende de que se cierre cada día.
//
//   saldo = saldo final del último cierre + todos los ingresos − todos los egresos posteriores a ese cierre
//
// Cada cierre nuevo cubre TODO el período abierto (desde el día siguiente al cierre anterior hasta la fecha elegida),
// así ningún día queda afuera. Los cierres anteriores a esta versión cubrían un solo día (sin `fechaDesde`): se
// respetan tal como se guardaron. Las anulaciones son movimientos con monto negativo.
import { addDays, dateStringAR, dayRangeAR } from "./dates";
import { round2 } from "./money";

export interface BalanceMovement {
  tipo: "INGRESO" | "EGRESO";
  monto: number;
  fecha: Date;
}

export interface BalanceClose {
  /** Último día incluido (calendario argentino), guardado a las 00:00 UTC */
  fecha: Date;
  /** Primer día incluido. null en los cierres anteriores, que cubrían solo su día */
  fechaDesde?: Date | null;
  saldoFinal: number;
}

export interface Totals {
  saldoInicial: number;
  ingresos: number;
  egresos: number;
  saldoFinal: number;
}

export interface PeriodSummary extends Totals {
  /** Primer y último día del período (AAAA-MM-DD) */
  desde: string;
  hasta: string;
  /** Días del período que tienen movimientos */
  dias: number;
  /** true si incluye movimientos de días anteriores a `hasta` (si no, el cierre es el de un solo día) */
  incluyeDiasAnteriores: boolean;
}

/** AAAA-MM-DD de una fecha "solo día" guardada a las 00:00 UTC */
export const dateOnly = (value: Date) => value.toISOString().slice(0, 10);

const total = (movements: BalanceMovement[], tipo: BalanceMovement["tipo"]) =>
  round2(movements.filter((m) => m.tipo === tipo).reduce((sum, m) => sum + m.monto, 0));

export function totals(saldoInicial: number, movements: BalanceMovement[]): Totals {
  const ingresos = total(movements, "INGRESO");
  const egresos = total(movements, "EGRESO");
  return { saldoInicial: round2(saldoInicial), ingresos, egresos, saldoFinal: round2(saldoInicial + ingresos - egresos) };
}

/** Último cierre estrictamente anterior al día `date`: es el punto de partida del saldo. */
export function lastCloseBefore<T extends BalanceClose>(closes: T[], date: string): T | null {
  return closes
    .filter((c) => dateOnly(c.fecha) < date)
    .reduce<T | null>((last, c) => (!last || c.fecha > last.fecha ? c : last), null);
}

/** Movimientos posteriores al cierre `anchor` y hasta el final del día `date` inclusive. */
function openMovements(anchor: BalanceClose | null, movements: BalanceMovement[], date: string) {
  const from = anchor ? dayRangeAR(dateOnly(anchor.fecha)).end : null;
  const until = dayRangeAR(date).end;
  return movements.filter((m) => (!from || m.fecha >= from) && m.fecha < until);
}

/** El período abierto que se cerraría con fecha `date`. `anchor` es el último cierre anterior a ese día. */
export function openPeriod(anchor: BalanceClose | null, movements: BalanceMovement[], date: string): PeriodSummary {
  const included = openMovements(anchor, movements, date);
  const days = [...new Set(included.map((m) => dateStringAR(m.fecha)))].sort();
  const desde = anchor ? addDays(dateOnly(anchor.fecha), 1) : (days[0] ?? date);
  const incluyeDiasAnteriores = days.some((d) => d < date);
  return { desde, hasta: date, dias: days.length, incluyeDiasAnteriores, ...totals(anchor?.saldoFinal ?? 0, included) };
}

/** Las tarjetas de un día: saldo acumulado al comenzar, ingresos y egresos de ese día y saldo resultante. */
export function daySummary(anchor: BalanceClose | null, movements: BalanceMovement[], date: string): Totals {
  const included = openMovements(anchor, movements, date);
  const start = dayRangeAR(date).start;
  const before = totals(anchor?.saldoFinal ?? 0, included.filter((m) => m.fecha < start)).saldoFinal;
  return totals(before, included.filter((m) => m.fecha >= start));
}

export interface OmittedDay {
  dia: string;
  movimientos: number;
  neto: number;
}

/**
 * Antecedentes: días con movimientos anteriores al último cierre que ningún cierre incluye. Solo pueden existir por los
 * cierres de un día anteriores a esta versión. No se corrigen solos: requieren confirmación del taller.
 */
export function omittedDays(movements: BalanceMovement[], closes: BalanceClose[]): OmittedDay[] {
  const lastClosed = closes.map((c) => dateOnly(c.fecha)).sort().at(-1);
  if (!lastClosed) return [];
  const covered = (dia: string) =>
    closes.some((c) => dia <= dateOnly(c.fecha) && dia >= dateOnly(c.fechaDesde ?? c.fecha));
  const byDay = new Map<string, BalanceMovement[]>();
  for (const m of movements) {
    const dia = dateStringAR(m.fecha);
    if (dia < lastClosed && !covered(dia)) byDay.set(dia, [...(byDay.get(dia) ?? []), m]);
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([dia, list]) => ({ dia, movimientos: list.length, neto: totals(0, list).saldoFinal }));
}
