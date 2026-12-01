import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse } from "@/lib/api";
import { libroDelTaller, MOVIMIENTO_INCLUDE, vistaMovimiento } from "@/lib/caja-db";
import { db } from "@/lib/db";
import { NextResponse } from "next/server";

/** Todos los movimientos del taller, cada uno con su estado de cierre y si está en el saldo. Solo lectura. */
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();
    const tallerId = userTaller.tallerId;

    const movimientos = await db.$transaction(
      async (tx) => {
        const libro = await libroDelTaller(tx, tallerId);
        const filas = await tx.cashMovement.findMany({ where: { tallerId }, include: MOVIMIENTO_INCLUDE, orderBy: [{ fecha: "desc" }, { id: "desc" }] });
        return filas.map((m) => ({ ...vistaMovimiento(m), estado: libro.estados.get(m.id)!, enSaldo: libro.enSaldo.has(m.id) }));
      },
      { isolationLevel: "RepeatableRead", timeout: 30000, maxWait: 20000 }
    );

    return NextResponse.json(movimientos, { status: 200 });
  } catch (error) {
    console.error("CashHistorial GET error:", error);
    return NextResponse.json({ error: "No se pudo cargar la información. Reintentá en unos segundos." }, { status: 500 });
  }
}
