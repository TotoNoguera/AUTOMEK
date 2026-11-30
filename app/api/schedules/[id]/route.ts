import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse, validationErrorResponse, prismaCode } from "@/lib/api";
import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { ScheduleUpdateSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";
import { serviceErrorResponse } from "@/lib/api";
import { BusinessError, lockSchedule } from "@/lib/cash";

export async function GET(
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

    const schedule = await db.schedule.findUnique({
      where: { id },
      include: { client: true, vehicle: true, payments: { include: { method: true }, orderBy: { fecha: "asc" } } },
    });

    if (!schedule || schedule.tallerId !== userTaller.tallerId) {
      return NextResponse.json({ error: "Turno no encontrado." }, { status: 404 });
    }

    return NextResponse.json(schedule, { status: 200 });
  } catch (error) {
    console.error("Schedule GET error:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la información. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}

export async function PUT(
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

    const existing = await db.schedule.findUnique({ where: { id } });
    if (!existing || existing.tallerId !== userTaller.tallerId) {
      return NextResponse.json({ error: "Turno no encontrado." }, { status: 404 });
    }

    const body = await request.json();
    const validation = ScheduleUpdateSchema.safeParse(body);
    if (!validation.success) {
      return validationErrorResponse(validation.error);
    }

    const { clientId, vehicleId, fecha, hora, motivo, status } = validation.data;

    if (existing.workOrderId && status && status !== "COMPLETADO") {
      return NextResponse.json(
        { error: "Este turno ya tiene una orden de trabajo asociada, por eso su estado debe seguir en Completado." },
        { status: 409 }
      );
    }

    const client = await db.client.findUnique({ where: { id: clientId } });
    if (!client || client.tallerId !== userTaller.tallerId) {
      return NextResponse.json({ error: "Cliente no encontrado." }, { status: 404 });
    }

    const vehicle = await db.vehicle.findUnique({ where: { id: vehicleId } });
    if (!vehicle || vehicle.clientId !== clientId) {
      return NextResponse.json(
        { error: "El vehículo no existe o no pertenece a ese cliente." },
        { status: 404 }
      );
    }

    const fechaDate = new Date(`${fecha}T00:00:00.000Z`);

    const conflict = await db.schedule.findFirst({
      where: {
        vehicleId,
        fecha: fechaDate,
        hora,
        NOT: { id },
      },
    });
    if (conflict) {
      return NextResponse.json(
        { error: "Ya existe un turno para este vehículo en ese horario" },
        { status: 409 }
      );
    }

    const schedule = await db.$transaction(async (tx) => {
      // Con el turno bloqueado: una seña o una conversión simultánea no pueden cruzarse con un cambio de cliente
      await lockSchedule(tx, id);
      const current = await tx.schedule.findFirstOrThrow({ where: { id, tallerId: userTaller.tallerId } });
      if (current.workOrderId) {
        if (clientId !== current.clientId || vehicleId !== current.vehicleId) {
          throw new BusinessError("Este turno ya tiene una orden de trabajo: no se puede cambiar el cliente ni el vehículo.", 409);
        }
        if (status && status !== "COMPLETADO") {
          throw new BusinessError("Este turno ya tiene una orden de trabajo asociada, por eso su estado debe seguir en Completado.", 409);
        }
      }
      if (clientId !== current.clientId && (await tx.payment.count({ where: { scheduleId: id } })) > 0) {
        throw new BusinessError("Este turno tiene una seña registrada a nombre de su cliente: no se puede pasar a otro cliente. Anulá la seña y creá un turno nuevo.", 409);
      }
      const updated = await tx.schedule.update({
        where: { id },
        data: {
          clientId,
          vehicleId,
          fecha: fechaDate,
          hora,
          motivo,
          ...(status ? { status } : {}),
        },
        include: { client: true, vehicle: true },
      });
      if (status && status !== existing.status) {
        await logAudit(tx, {
          userId: session.user.id,
tallerId: userTaller.tallerId,
          accion: "SCHEDULE_STATUS_CHANGED",
          entityType: "SCHEDULE",
          entityId: id,
          oldValue: { status: existing.status },
          newValue: { status },
        });
      }
      return updated;
    }, { timeout: 30000, maxWait: 20000 });

    return NextResponse.json(schedule, { status: 200 });
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("Schedule PUT error:", error);
    return NextResponse.json(
      { error: "No se pudieron guardar los cambios. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}

export async function DELETE(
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

    const existing = await db.schedule.findUnique({ where: { id } });
    if (!existing || existing.tallerId !== userTaller.tallerId) {
      return NextResponse.json({ error: "Turno no encontrado." }, { status: 404 });
    }

    if (existing.workOrderId) {
      return NextResponse.json(
        { error: "No se puede eliminar un turno ya convertido en orden de trabajo" },
        { status: 400 }
      );
    }

    // Una seña (vigente o anulada) es historial de caja: el turno se conserva
    const depositMessage =
      "No se puede eliminar este turno porque tiene una seña registrada. Cancelalo; si devolvés el dinero, anulá la seña.";
    if ((await db.payment.count({ where: { scheduleId: id } })) > 0) {
      return NextResponse.json({ error: depositMessage }, { status: 409 });
    }

    try {
      await db.$transaction(async (tx) => {
        const removed = await tx.schedule.delete({ where: { id } });
        await logAudit(tx, {
          userId: session.user.id,
          tallerId: userTaller.tallerId,
          accion: "SCHEDULE_DELETED",
          entityType: "SCHEDULE",
          entityId: id,
          descripcion: "Turno eliminado",
          oldValue: { clientId: removed.clientId, vehicleId: removed.vehicleId, fecha: removed.fecha, hora: removed.hora, motivo: removed.motivo, status: removed.status },
        });
      });
    } catch (err) {
      // La clave foránea cubre una seña registrada al mismo tiempo que el borrado
      if (prismaCode(err) === "P2003") {
        return NextResponse.json({ error: depositMessage }, { status: 409 });
      }
      throw err;
    }

    return NextResponse.json({ success: true }, { status: 200 });
  } catch (error) {
    console.error("Schedule DELETE error:", error);
    return NextResponse.json(
      { error: "No se pudo eliminar el registro. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
