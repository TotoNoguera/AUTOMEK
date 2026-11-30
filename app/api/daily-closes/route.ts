import { auth } from "@/lib/auth";
import { adminOnlyResponse, serviceErrorResponse, unauthorizedResponse, noTallerResponse, validationErrorResponse } from "@/lib/api";
import { listarCierres } from "@/lib/caja-historial";
import { cerrarCaja } from "@/lib/caja-db";
import { db } from "@/lib/db";
import { runIdempotent } from "@/lib/idempotency";
import { CajaCierreSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";

/** Historial de cierres: los manuales (incluidos los anulados) y, debajo, los anteriores a este sistema. */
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

    return NextResponse.json(await listarCierres(db, userTaller.tallerId, userTaller.role === "admin"), { status: 200 });
  } catch (error) {
    console.error("DailyCloses GET error:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la información. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}

/** Cerrar Caja: guarda todo lo pendiente hasta este momento. Puede hacerse cuantas veces se quiera por día. */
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

    const body = await request.json().catch(() => null);
    const validation = CajaCierreSchema.safeParse(body ?? {});
    if (!validation.success) {
      return validationErrorResponse(validation.error);
    }

    return await runIdempotent({ request, tallerId: userTaller.tallerId, body, status: 201 }, (tx) =>
      cerrarCaja(tx, { tallerId: userTaller.tallerId, userId: session.user.id, ...validation.data })
    );
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("DailyCloses POST error:", error);
    return NextResponse.json(
      { error: "No se pudo cerrar la caja. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
