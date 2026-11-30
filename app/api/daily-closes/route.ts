import { auth } from "@/lib/auth";
import { adminOnlyResponse, unauthorizedResponse, noTallerResponse, validationErrorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { lockCashForClose } from "@/lib/cash";
import { cashSummary } from "@/lib/cash-balance";
import { todayAR } from "@/lib/dates";
import { DailyCloseSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";

export async function GET() {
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

    const closes = await db.dailyClose.findMany({
      where: { tallerId: userTaller.tallerId },
      orderBy: { fecha: "desc" },
    });

    return NextResponse.json(closes, { status: 200 });
  } catch (error) {
    console.error("DailyCloses GET error:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la información. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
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
    const forbidden = adminOnlyResponse(userTaller);
    if (forbidden) return forbidden;

    const body = await request.json();
    const validation = DailyCloseSchema.safeParse(body);
    if (!validation.success) {
      return validationErrorResponse(validation.error);
    }

    const { fecha, notas } = validation.data;
    // "fecha" es el último día incluido (calendario argentino). El cierre cubre todo lo posterior al cierre anterior
    const fechaDate = new Date(`${fecha}T00:00:00.000Z`);

    if (fecha > todayAR()) {
      return NextResponse.json(
        { error: "No se puede cerrar una fecha futura." },
        { status: 400 }
      );
    }

    const existing = await db.dailyClose.findUnique({
      where: { tallerId_fecha: { tallerId: userTaller.tallerId, fecha: fechaDate } },
    });
    if (existing) {
      return NextResponse.json(
        { error: "La caja de este día ya fue cerrada." },
        { status: 409 }
      );
    }

    const laterClose = await db.dailyClose.findFirst({
      where: { tallerId: userTaller.tallerId, fecha: { gt: fechaDate } },
      select: { id: true },
    });
    if (laterClose) {
      return NextResponse.json(
        { error: "Ya existe un cierre de un día posterior. Los cierres deben hacerse en orden cronológico." },
        { status: 409 }
      );
    }

    try {
      const dailyClose = await db.$transaction(async (tx) => {
        // Mientras dura el cierre no entra ningún movimiento: lo calculado es exactamente lo que queda cerrado
        await lockCashForClose(tx, userTaller.tallerId);
        // Otro cierre pudo confirmarse mientras se esperaba el bloqueo
        const overlapping = await tx.dailyClose.findFirst({
          where: { tallerId: userTaller.tallerId, fecha: { gte: fechaDate } },
          select: { id: true },
        });
        if (overlapping) return null;

        // Período completo desde el cierre anterior: incluye los días sin cierre
        const { periodo } = await cashSummary(tx, userTaller.tallerId, fecha);
        const { saldoInicial, ingresos: totalIngresos, egresos: totalEgresos, saldoFinal } = periodo;

        const created = await tx.dailyClose.create({
          data: {
            tallerId: userTaller.tallerId,
            fecha: fechaDate,
            fechaDesde: new Date(`${periodo.desde}T00:00:00.000Z`),
            estado: "CERRADO",
            saldoInicial,
            totalIngresos,
            totalEgresos,
            saldoFinal,
            notas,
            closedAt: new Date(),
          },
        });

        await tx.auditLog.create({
          data: {
            userId: session.user.id,
tallerId: userTaller.tallerId,
            accion: "DAILY_CLOSE_CLOSED",
            entityType: "DAILY_CLOSE",
            entityId: created.id,
            newValue: JSON.stringify({ desde: periodo.desde, hasta: fecha, saldoInicial, totalIngresos, totalEgresos, saldoFinal }),
          },
        });

        return created;
      }, { timeout: 30000, maxWait: 20000 });

      if (!dailyClose) {
        return NextResponse.json(
          { error: "La caja de ese período ya fue cerrada." },
          { status: 409 }
        );
      }

      return NextResponse.json(dailyClose, { status: 201 });
    } catch (err) {
      // Backstop ante condición de carrera: el constraint único (tallerId, fecha) rechaza duplicados concurrentes
      if (
        err &&
        typeof err === "object" &&
        "code" in err &&
        (err as { code: string }).code === "P2002"
      ) {
        return NextResponse.json(
          { error: "La caja de este día ya fue cerrada" },
          { status: 409 }
        );
      }
      throw err;
    }
  } catch (error) {
    console.error("DailyCloses POST error:", error);
    return NextResponse.json(
      { error: "No se pudo cerrar la caja. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
