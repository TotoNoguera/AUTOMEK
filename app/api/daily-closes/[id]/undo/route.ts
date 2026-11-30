import { auth } from "@/lib/auth";
import { adminOnlyResponse, serviceErrorResponse, unauthorizedResponse, noTallerResponse, validationErrorResponse } from "@/lib/api";
import { deshacerCierre } from "@/lib/caja-db";
import { db } from "@/lib/db";
import { runIdempotent } from "@/lib/idempotency";
import { DeshacerCierreSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";

/** Deshacer el último cierre (solo administrador, con motivo). */
export async function POST(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();
    const forbidden = adminOnlyResponse(userTaller);
    if (forbidden) return forbidden;

    const body = await request.json().catch(() => null);
    const validation = DeshacerCierreSchema.safeParse(body ?? {});
    if (!validation.success) return validationErrorResponse(validation.error);

    return await runIdempotent({ request, tallerId: userTaller.tallerId, body, status: 200 }, (tx) =>
      deshacerCierre(tx, { tallerId: userTaller.tallerId, userId: session.user.id, cierreId: id, motivo: validation.data.motivo })
    );
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("DailyClose undo error:", error);
    return NextResponse.json({ error: "No se pudo deshacer el cierre. Reintentá en unos segundos." }, { status: 500 });
  }
}
