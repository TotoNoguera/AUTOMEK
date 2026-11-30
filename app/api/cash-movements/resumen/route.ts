import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse } from "@/lib/api";
import { totalesCaja } from "@/lib/caja";
import { etapaDeCaja, MOVIMIENTO_INCLUDE, vistaMovimiento } from "@/lib/caja-db";
import { db } from "@/lib/db";
import { dayRangeAR, isValidDateString } from "@/lib/dates";
import { NextRequest, NextResponse } from "next/server";

/** Resumen de actividad entre dos días (incluidos). Se calcula solo por la fecha de cada movimiento: no mira cierres. */
export async function GET(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();

    const params = new URL(request.url).searchParams;
    const desde = params.get("desde") ?? "";
    const hasta = params.get("hasta") ?? "";
    if (!isValidDateString(desde) || !isValidDateString(hasta) || desde > hasta) {
      return NextResponse.json({ error: "Elegí un rango de fechas válido: la primera no puede ser posterior a la segunda." }, { status: 400 });
    }

    const movimientos = await db.cashMovement.findMany({
      where: { tallerId: userTaller.tallerId, fecha: { gte: dayRangeAR(desde).start, lt: dayRangeAR(hasta).end } },
      include: MOVIMIENTO_INCLUDE,
      orderBy: [{ fecha: "desc" }, { id: "desc" }],
    });

    // Solo informativo: el resumen va por fechas y el punto de partida de Caja no cambia ningún número
    const etapa = await db.$transaction((tx) => etapaDeCaja(tx, userTaller.tallerId));
    const inicioEtapa = etapa && dayRangeAR(desde).start < new Date(etapa.desde) ? etapa.desde : null;

    return NextResponse.json({ desde, hasta, ...totalesCaja(movimientos), inicioEtapa, movimientos: movimientos.map(vistaMovimiento) }, { status: 200 });
  } catch (error) {
    console.error("CashResumen GET error:", error);
    return NextResponse.json({ error: "No se pudo cargar la información. Reintentá en unos segundos." }, { status: 500 });
  }
}
