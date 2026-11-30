import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse } from "@/lib/api";
import { detalleCierre } from "@/lib/caja-historial";
import { db } from "@/lib/db";
import { NextRequest, NextResponse } from "next/server";

/** Movimientos de un cierre del propio taller. */
export async function GET(_request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();

    const detalle = await detalleCierre(db, userTaller.tallerId, id);
    if (!detalle) return NextResponse.json({ error: "Cierre no encontrado." }, { status: 404 });
    return NextResponse.json(detalle, { status: 200 });
  } catch (error) {
    console.error("DailyClose GET error:", error);
    return NextResponse.json({ error: "No se pudo cargar la información. Reintentá en unos segundos." }, { status: 500 });
  }
}
