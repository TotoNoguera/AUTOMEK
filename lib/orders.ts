// Reglas de integridad de las órdenes de trabajo. Se usan dentro de una transacción que ya bloqueó la orden.
import type { Prisma } from "@prisma/client";
import { logAudit } from "./audit";
import { BusinessError } from "./cash";
import { round2 } from "./money";
import { excessWorsens } from "./order-rules";

type Tx = Prisma.TransactionClient;

export const CANCELLED_MESSAGE = "La orden está anulada: no admite cambios ni cobros.";

export function assertNotCancelled(order: { anuladaAt: Date | null }) {
  if (order.anuladaAt) throw new BusinessError(CANCELLED_MESSAGE, 409);
}

const pesos = (n: number) => `$${n.toLocaleString("es-AR", { maximumFractionDigits: 2 })}`;

/** Lo cobrado de una orden: pagos vigentes, incluidos señas y cargos a cuenta corriente. */
export async function paidAmount(tx: Tx, workOrderId: string): Promise<number> {
  const sum = await tx.payment.aggregate({ where: { workOrderId, status: "PAGADO" }, _sum: { monto: true } });
  return round2(sum._sum.monto ?? 0);
}

/** Frena cualquier cambio de total que deje dinero cobrado sin respaldo en la orden. */
export async function assertTotalCoversPayments(tx: Tx, workOrderId: string, previousTotal: number, newTotal: number) {
  const paid = await paidAmount(tx, workOrderId);
  if (excessWorsens({ paid, previousTotal, newTotal })) {
    throw new BusinessError(
      `El total quedaría en ${pesos(newTotal)}, por debajo de lo ya cobrado (${pesos(paid)}). Para corregirlo, primero anulá el cobro en la sección Pagos (la devolución queda registrada en Caja) y después volvé a cobrar el importe correcto.`,
      409
    );
  }
}

/**
 * Una orden con dinero (aunque esté anulado) o nacida de un turno o presupuesto conserva su cliente: los pagos, las
 * señas y la cuenta corriente pertenecen a esa persona.
 */
export async function assertClientCanChange(tx: Tx, order: { id: string; quoteId: string | null }) {
  const [payments, movements, schedules] = await Promise.all([
    tx.payment.count({ where: { workOrderId: order.id } }),
    tx.cashMovement.count({ where: { workOrderId: order.id } }),
    tx.schedule.count({ where: { workOrderId: order.id } }),
  ]);
  if (payments + movements + schedules > 0 || order.quoteId) {
    throw new BusinessError(
      "No se puede cambiar el cliente de esta orden porque tiene pagos registrados o viene de un turno o presupuesto. Si se cargó al cliente equivocado, anulá los cobros, anulá la orden y creá una nueva.",
      409
    );
  }
}

const ORDER_FIELDS = ["clientId", "vehicleId", "motivoIngreso", "diagnostico", "observaciones", "kmIngreso", "kmEgreso", "total"] as const;

interface AuditableOrder {
  clientId: string;
  vehicleId: string;
  motivoIngreso: string;
  diagnostico: string | null;
  observaciones: string | null;
  kmIngreso: number | null;
  kmEgreso: number | null;
  total: number;
  items: Array<{ productId: string | null; descripcion: string; cantidad: unknown; precioUnitario: number }>;
}

/** Foto de lo que se audita de una orden (los trabajos ordenados para poder comparar). */
export function orderSnapshot(order: AuditableOrder) {
  const items = order.items
    .map((i) => ({ productId: i.productId, descripcion: i.descripcion, cantidad: Number(i.cantidad), precioUnitario: i.precioUnitario }))
    .sort((a, b) => `${a.descripcion}|${a.precioUnitario}|${a.cantidad}`.localeCompare(`${b.descripcion}|${b.precioUnitario}|${b.cantidad}`));
  return { ...Object.fromEntries(ORDER_FIELDS.map((f) => [f, order[f] ?? null])), items } as Record<string, unknown>;
}

/** Registra antes y después, solo si algo cambió. */
export async function auditOrderChange(
  tx: Tx,
  actor: { tallerId: string; userId: string },
  orderId: string,
  before: Record<string, unknown>,
  after: Record<string, unknown>,
  descripcion: string
) {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  await logAudit(tx, { ...actor, accion: "WORK_ORDER_UPDATED", entityType: "WORK_ORDER", entityId: orderId, descripcion, oldValue: before, newValue: after });
}
