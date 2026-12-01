import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse } from "@/lib/api";
import { totalesCaja } from "@/lib/caja";
import { etapaDeCaja, huellaPendiente, libroDelTaller, movimientosPendientes, proximoNumero, ultimoCierreVigente, vistaMovimiento } from "@/lib/caja-db";
import { todayAR } from "@/lib/dates";
import { db } from "@/lib/db";
import { NextResponse } from "next/server";

/** Caja ahora: último cierre y todo lo pendiente de cerrar, con la huella que se envía al confirmar el cierre. */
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
    const tallerId = userTaller.tallerId;

    // Una sola foto de la base: totales, lista y huella no pueden quedar desfasados entre sí
    const data = await db.$transaction(
      async (tx) => {
        const pendientes = await movimientosPendientes(tx, tallerId);
        const numero = await proximoNumero(tx, tallerId);
        const libro = await libroDelTaller(tx, tallerId);
        return {
          // Saldo calculado al leer: no se guarda ni interviene en el cierre
          saldo: {
            actual: libro.saldoActual,
            periodo: libro.periodo,
            hoy: libro.delDia(todayAR()),
            arrancaEnCero: libro.arrancaEnCero,
            sinCierreAnterior: libro.sinCierreAnterior,
          },
          ultimoCierre: await ultimoCierreVigente(tx, tallerId),
          etapa: await etapaDeCaja(tx, tallerId),
          ...totalesCaja(pendientes),
          registros: pendientes.length,
          corte: huellaPendiente(numero, pendientes.map((m) => m.id)),
          movimientos: pendientes.map(vistaMovimiento),
        };
      },
      { isolationLevel: "RepeatableRead", timeout: 30000, maxWait: 20000 }
    );

    return NextResponse.json({ ...data, puedeCerrar: userTaller.role === "admin" }, { status: 200 });
  } catch (error) {
    console.error("CashSummary GET error:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la información. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
