import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { dateOnly } from "@/lib/balance";
import { cashSummary } from "@/lib/cash-balance";
import { isValidDateString, todayAR } from "@/lib/dates";
import { NextRequest, NextResponse } from "next/server";

/**
 * Resumen de Caja de un día (hoy si no se indica `fecha`): tarjetas del día, período abierto que se cerraría con esa
 * fecha, último cierre y modalidad del taller.
 */
export async function GET(request: NextRequest) {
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
    const tallerId = userTaller.tallerId;

    const hoy = todayAR();
    const fecha = new URL(request.url).searchParams.get("fecha") ?? hoy;
    if (!isValidDateString(fecha)) {
      return NextResponse.json({ error: "Los filtros indicados no son válidos." }, { status: 400 });
    }

    // Una sola foto de la base: el último cierre y los movimientos no pueden quedar desfasados entre sí
    const data = await db.$transaction(
      async (tx) => {
        const taller = await tx.taller.findUniqueOrThrow({ where: { id: tallerId }, select: { modalidadCierre: true } });
        const lastClose = await tx.dailyClose.findFirst({ where: { tallerId }, orderBy: { fecha: "desc" }, select: { fecha: true } });
        const todayClose = await tx.dailyClose.findUnique({
          where: { tallerId_fecha: { tallerId, fecha: new Date(`${hoy}T00:00:00.000Z`) } },
          select: { id: true },
        });
        return {
          modalidad: taller.modalidadCierre,
          ultimoCierre: lastClose ? dateOnly(lastClose.fecha) : null,
          hoyCerrado: todayClose !== null,
          ...(await cashSummary(tx, tallerId, fecha)),
        };
      },
      { isolationLevel: "RepeatableRead", timeout: 30000, maxWait: 20000 }
    );

    return NextResponse.json({ fecha, hoy, ...data }, { status: 200 });
  } catch (error) {
    console.error("CashSummary GET error:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la información. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
