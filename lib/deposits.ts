// Señas de turnos. Una seña es un Payment común (con su ingreso en Caja) que nace asociado al turno y,
// cuando el turno se convierte, pasa a la orden. El dinero se registra una sola vez.
import type { Prisma } from "@prisma/client";
import { logAudit } from "@/lib/audit";
import { lockSchedule } from "@/lib/cash";

type Tx = Prisma.TransactionClient;

/** Si el movimiento de caja corresponde a una seña, bloquea su turno hasta el fin de la transacción. */
export async function lockDepositSchedule(tx: Tx, movementId: string, tallerId: string) {
  const movement = await tx.cashMovement.findFirst({ where: { id: movementId, tallerId }, select: { paymentId: true } });
  if (!movement?.paymentId) return;
  const payment = await tx.payment.findFirst({ where: { id: movement.paymentId, tallerId }, select: { scheduleId: true } });
  if (payment?.scheduleId) await lockSchedule(tx, payment.scheduleId);
}

/**
 * Vincula a la orden los pagos recibidos por el turno y sus movimientos de caja (incluidas las anulaciones).
 * NO crea pagos ni movimientos y no toca montos ni fechas: Caja y los cierres quedan iguales.
 * El turno ya debe estar bloqueado por la transacción que lo convierte.
 */
export async function transferScheduleDeposits(
  tx: Tx,
  actor: { tallerId: string; userId: string },
  scheduleId: string,
  workOrderId: string
) {
  const payments = await tx.payment.findMany({ where: { scheduleId, tallerId: actor.tallerId, workOrderId: null } });
  if (payments.length === 0) return;
  const paymentIds = payments.map((p) => p.id);

  await tx.payment.updateMany({ where: { id: { in: paymentIds }, tallerId: actor.tallerId }, data: { workOrderId } });

  const movements = await tx.cashMovement.findMany({
    where: { tallerId: actor.tallerId, paymentId: { in: paymentIds } },
    select: { id: true },
  });
  const movementIds = movements.map((m) => m.id);
  await tx.cashMovement.updateMany({
    where: { tallerId: actor.tallerId, OR: [{ id: { in: movementIds } }, { reversalOfId: { in: movementIds } }] },
    data: { workOrderId },
  });

  for (const payment of payments) {
    await logAudit(tx, {
      tallerId: actor.tallerId,
      userId: actor.userId,
      accion: "PAYMENT_UPDATED",
      entityType: "PAYMENT",
      entityId: payment.id,
      descripcion: `Seña de $${payment.monto.toFixed(2)} trasladada del turno a la orden ${workOrderId}`,
      oldValue: { workOrderId: null, scheduleId },
      newValue: { workOrderId, scheduleId },
    });
  }
}
