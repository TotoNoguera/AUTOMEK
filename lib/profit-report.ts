// Egresos de Caja para el reporte de resultados.
//
// La Caja no tiene categorías de movimientos internos (retiros del dueño, pases entre cajas): "Otros gastos" puede
// incluirlos. Por eso no se suman con los del módulo Costos ni se presentan como ganancia: se muestran por separado.
import { round2 } from "./money";

export type ExpenseGroup = "compras" | "gastos" | "sinClasificar";

export const EXPENSE_GROUPS: Record<string, ExpenseGroup> = {
  COMPRA_REPUESTOS: "compras",
  COMPRA_MATERIALES: "compras",
  GASTO_SERVICIOS: "gastos",
  GASTO_MANTENIMIENTO: "gastos",
  GASTO_SUELDOS: "gastos",
  GASTO_ALQUILER: "gastos",
  GASTO_SERVICIOS_UTILES: "gastos",
  GASTO_IMPUESTOS: "gastos",
  COSTO_FIJO_DIARIO: "gastos",
  COSTO_VARIABLE_DIARIO: "gastos",
  GASTO_OTROS: "sinClasificar",
};

export interface ExpenseRow {
  categoria: string;
  monto: number;
  /** En una anulación: el movimiento que compensa, para restar en su misma categoría */
  reversalOf?: { categoria: string } | null;
}

export function summarizeCashExpenses(rows: ExpenseRow[]) {
  const grupos: Record<ExpenseGroup, number> = { compras: 0, gastos: 0, sinClasificar: 0 };
  const categorias: Record<string, number> = {};
  for (const row of rows) {
    const categoria = row.categoria === "REVERSION" ? (row.reversalOf?.categoria ?? "GASTO_OTROS") : row.categoria;
    const group = EXPENSE_GROUPS[categoria] ?? "sinClasificar";
    grupos[group] = round2(grupos[group] + row.monto);
    categorias[categoria] = round2((categorias[categoria] ?? 0) + row.monto);
  }
  return { total: round2(grupos.compras + grupos.gastos + grupos.sinClasificar), grupos, categorias };
}
