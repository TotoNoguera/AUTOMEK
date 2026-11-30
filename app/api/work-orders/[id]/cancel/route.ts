import { auth } from "@/lib/auth";
import { adminOnlyResponse, noTallerResponse, serviceErrorResponse, unauthorizedResponse, validationErrorResponse } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { BusinessError, lockProducts, lockWorkOrder } from "@/lib/cash";
import { db } from "@/lib/db";
import { assertNotCancelled } from "@/lib/orders";
import { insertMovement } from "@/lib/stock";
import { WorkOrderCancelSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";

/**
 * Anula una orden creada por error. No borra nada: la orden queda con su motivo, deja de contar como deuda y no admite
 * cambios. Solo es posible sin dinero vigente (los cobros se anulan antes, con su devolución en Caja).
 */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();
    const forbidden = adminOnlyResponse(userTaller);
    if (forbidden) return forbidden;
    const actor = { tallerId: userTaller.tallerId, userId: session.user.id };

    const existing = await db.workOrder.findFirst({ where: { id, tallerId: actor.tallerId }, select: { id: true } });
    if (!existing) return NextResponse.json({ error: "Orden de trabajo no encontrada." }, { status: 404 });

    const validation = WorkOrderCancelSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) return validationErrorResponse(validation.error);
    const { motivo, devolverStock } = validation.data;

    const cancelled = await db.$transaction(
      async (tx) => {
        // Con la orden bloqueada: un cobro simultáneo entra antes (y frena la anulación) o después (y se rechaza)
        await lockWorkOrder(tx, id);
        const order = await tx.workOrder.findFirstOrThrow({ where: { id, tallerId: actor.tallerId } });
        assertNotCancelled(order);
        if (order.status === "ENTREGADA") {
          throw new BusinessError("Una orden entregada no se puede anular: el trabajo ya se realizó.", 409);
        }
        const active = await tx.payment.count({ where: { workOrderId: id, status: "PAGADO" } });
        if (active > 0) {
          throw new BusinessError(
            "La orden tiene cobros vigentes (incluidos señas o cargos a cuenta corriente). Primero anulá cada cobro en la sección Pagos.",
            409
          );
        }

        const ledger = await tx.stockMovement.groupBy({
          by: ["productId"],
          where: { workOrderId: id, tallerId: actor.tallerId, tipo: { in: ["SALIDA_ORDEN", "DEVOLUCION"] } },
          _sum: { cantidad: true },
        });
        const consumed = ledger.filter((l) => l._sum.cantidad && !l._sum.cantidad.isZero());
        if (consumed.length > 0) {
          if (!devolverStock) {
            throw new BusinessError(
              "Esta orden descontó repuestos del stock. Confirmá que no se usaron para devolverlos al stock al anularla.",
              409
            );
          }
          await lockProducts(tx, consumed.map((l) => l.productId));
          for (const line of consumed) {
            await insertMovement(tx, {
              actor,
              productId: line.productId,
              tipo: "DEVOLUCION",
              cantidad: line._sum.cantidad!.negated(),
              workOrderId: id,
              motivo: `Orden anulada: ${motivo}`,
            });
          }
        }

        const updated = await tx.workOrder.update({ where: { id }, data: { anuladaAt: new Date(), anuladaMotivo: motivo } });
        await logAudit(tx, {
          ...actor,
          accion: "WORK_ORDER_CANCELLED",
          entityType: "WORK_ORDER",
          entityId: id,
          descripcion: `Orden anulada. Motivo: ${motivo}`,
          oldValue: { status: order.status, total: order.total },
          newValue: { anulada: true, motivo, repuestosDevueltos: consumed.length },
        });
        return updated;
      },
      { timeout: 30000, maxWait: 20000 }
    );

    return NextResponse.json(cancelled, { status: 200 });
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("WorkOrder cancel error:", error);
    return NextResponse.json({ error: "No se pudo anular la orden. Reintentá en unos segundos." }, { status: 500 });
  }
}
