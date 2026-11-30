import { round2 } from "./money";

/** Cuánto hay cobrado por encima del total de la orden (0 si no hay sobrante). */
const excess = (paid: number, total: number) => Math.max(0, round2(paid - total));

/**
 * true si un cambio de total dejaría (o agrandaría) dinero cobrado por encima del total. Un sobrante que ya existía
 * (por ejemplo, una seña mayor que el total al convertir el turno) se puede mantener o reducir, nunca aumentar.
 */
export function excessWorsens({ paid, previousTotal, newTotal }: { paid: number; previousTotal: number; newTotal: number }): boolean {
  return excess(paid, newTotal) > excess(paid, previousTotal) + 0.004;
}
