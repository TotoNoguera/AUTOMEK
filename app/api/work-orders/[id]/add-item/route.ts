import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse, validationErrorResponse, serviceErrorResponse } from "@/lib/api";
import { BusinessError, lockWorkOrder } from "@/lib/cash";
import { db } from "@/lib/db";
import { round2 } from "@/lib/money";
import { assertProductsUsable, consumesStock, reconcileOrderStock } from "@/lib/stock";
import { WorkOrderItemSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";
import { runIdempotent } from "@/lib/idempotency";
import { assertNotCancelled, auditOrderChange, orderSnapshot } from "@/lib/orders";

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  try {
    const session = await auth();
    if (!session?.user) {
      return unauthorizedResponse();
    }

    const userTaller = await db.userTaller.findFirst({
      where: { userId: session.user.id },
    });
    if (!userTaller) {
      return noTallerResponse();
    }

    const existing = await db.workOrder.findUnique({ where: { id } });
    if (!existing || existing.tallerId !== userTaller.tallerId) {
      return NextResponse.json(
        { error: "Orden de trabajo no encontrada." },
        { status: 404 }
      );
    }

    const body = await request.json();
    const validation = WorkOrderItemSchema.safeParse(body);
    if (!validation.success) {
      return validationErrorResponse(validation.error);
    }

    const subtotal = round2(validation.data.cantidad * validation.data.precioUnitario);
    const actor = { tallerId: userTaller.tallerId, userId: session.user.id };

    return await runIdempotent(
      { request, tallerId: actor.tallerId, body, status: 201 },
      async (tx) => {
        await lockWorkOrder(tx, id);
        const current = await tx.workOrder.findFirst({ where: { id, tallerId: actor.tallerId }, include: { items: true } });
        if (!current) throw new BusinessError("Orden de trabajo no encontrada.", 404);
        assertNotCancelled(current);
        const before = orderSnapshot(current);
        if (current.status === "ENTREGADA") {
          throw new BusinessError("La orden ya fue entregada y no se puede modificar.", 409);
        }
        await assertProductsUsable(tx, actor.tallerId, [validation.data.productId]);

        await tx.workOrderItem.create({
          data: {
            workOrderId: id,
            productId: validation.data.productId,
            descripcion: validation.data.descripcion,
            cantidad: validation.data.cantidad,
            precioUnitario: validation.data.precioUnitario,
            subtotal,
          },
        });

        const remainingItems = await tx.workOrderItem.findMany({
          where: { workOrderId: id },
        });
        const total = round2(remainingItems.reduce((sum, item) => sum + item.subtotal, 0));

        const updated = await tx.workOrder.update({
          where: { id },
          data: { total },
          include: { client: true, vehicle: true, items: true },
        });
        await auditOrderChange(tx, actor, id, before, orderSnapshot(updated), `Trabajo agregado: ${validation.data.descripcion}`);
        // Si la orden ya está en proceso, el ítem nuevo descuenta stock en esta misma transacción
        if (consumesStock(current.status)) await reconcileOrderStock(tx, actor, id);
        return updated;
      }
    );
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("WorkOrder add-item error:", error);
    return NextResponse.json(
      { error: "No se pudo agregar el trabajo a la orden. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
