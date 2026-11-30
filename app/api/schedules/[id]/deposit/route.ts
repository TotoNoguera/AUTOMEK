import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse, validationErrorResponse, serviceErrorResponse } from "@/lib/api";
import { logAudit } from "@/lib/audit";
import { BusinessError, CASH_CLOSED_MESSAGE, isTodayClosed, lockSchedule } from "@/lib/cash";
import { db } from "@/lib/db";
import { ScheduleDepositSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";
import { runIdempotent } from "@/lib/idempotency";

/** Registra la seña de un turno: el pago y su ingreso en Caja, en una sola transacción. */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();

    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();
    const tallerId = userTaller.tallerId;

    const body = await request.json();
    const validation = ScheduleDepositSchema.safeParse(body);
    if (!validation.success) return validationErrorResponse(validation.error);
    const { methodId, monto, observaciones } = validation.data;

    const method = await db.paymentMethod.findUnique({ where: { id: methodId } });
    if (!method || method.tallerId !== tallerId) {
      return NextResponse.json({ error: "Método de pago no encontrado." }, { status: 404 });
    }
    if (method.tipo === "CUENTA_CORRIENTE") {
      return NextResponse.json(
        { error: "La seña es dinero recibido: elegí efectivo, transferencia o tarjeta." },
        { status: 400 }
      );
    }

    return await runIdempotent(
      { request, tallerId, body, status: 201 },
      async (tx) => {
        // Con el turno bloqueado, un doble envío o una conversión simultánea se ejecutan de a uno
        await lockSchedule(tx, id);
        const schedule = await tx.schedule.findFirst({
          where: { id, tallerId },
          include: { client: true, vehicle: true },
        });
        if (!schedule) throw new BusinessError("Turno no encontrado.", 404);
        if (schedule.workOrderId) {
          throw new BusinessError("Este turno ya tiene una orden de trabajo: registrá el cobro desde la orden.", 409);
        }
        if (schedule.status === "CANCELADO") {
          throw new BusinessError("No se puede registrar una seña en un turno cancelado.", 409);
        }
        const existing = await tx.payment.findFirst({ where: { scheduleId: id, tallerId, status: "PAGADO" } });
        if (existing) {
          throw new BusinessError(
            "Este turno ya tiene una seña registrada. Para corregirla, anulala y cargala de nuevo.",
            409
          );
        }
        if (await isTodayClosed(tx, tallerId)) throw new BusinessError(CASH_CLOSED_MESSAGE, 409);

        const created = await tx.payment.create({
          data: { tallerId, scheduleId: id, methodId: method.id, monto, observaciones, status: "PAGADO" },
          include: { method: true },
        });
        const detalle = `Seña de turno - ${schedule.client.nombre} (${schedule.vehicle.patente})`;
        const movement = await tx.cashMovement.create({
          data: {
            tallerId,
            tipo: "INGRESO",
            categoria: "ANTICIPO",
            monto,
            paymentId: created.id,
            descripcion: observaciones ? `${detalle}: ${observaciones}` : detalle,
          },
        });
        const actor = { tallerId, userId: session.user.id };
        await logAudit(tx, {
          ...actor,
          accion: "CASH_MOVEMENT_RECORDED",
          entityType: "CASH_MOVEMENT",
          entityId: movement.id,
          newValue: { tipo: "INGRESO", monto, categoria: "ANTICIPO" },
        });
        await logAudit(tx, {
          ...actor,
          accion: "PAYMENT_RECORDED",
          entityType: "PAYMENT",
          entityId: created.id,
          descripcion: `Seña de $${monto.toFixed(2)} registrada para el turno ${id}`,
        });
        return created;
      }
    );
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("Schedule deposit POST error:", error);
    return NextResponse.json({ error: "No se pudo registrar la seña. Reintentá en unos segundos." }, { status: 500 });
  }
}
