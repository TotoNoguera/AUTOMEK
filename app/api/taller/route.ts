import { auth } from "@/lib/auth";
import { adminOnlyResponse, noTallerResponse, unauthorizedResponse, validationErrorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { logAudit } from "@/lib/audit";
import { TallerCajaSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";

/** Identidad del taller del usuario autenticado (nombre y logo). Cada taller solo ve la suya. */
export async function GET() {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();

    const taller = await db.taller.findUnique({ where: { id: userTaller.tallerId }, select: { id: true, nombre: true, logo: true } });
    return NextResponse.json(taller, { status: 200 });
  } catch (error) {
    console.error("Taller GET error:", error);
    return NextResponse.json({ error: "No se pudo cargar la información. Reintentá en unos segundos." }, { status: 500 });
  }
}

/** Modalidad de cierre de caja (diaria o semanal) del propio taller. No modifica movimientos ni cierres. */
export async function PATCH(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();
    const forbidden = adminOnlyResponse(userTaller);
    if (forbidden) return forbidden;

    const validation = TallerCajaSchema.safeParse(await request.json().catch(() => null));
    if (!validation.success) return validationErrorResponse(validation.error);
    const { modalidadCierre } = validation.data;
    const tallerId = userTaller.tallerId;

    await db.$transaction(async (tx) => {
      const current = await tx.taller.findUniqueOrThrow({ where: { id: tallerId }, select: { modalidadCierre: true } });
      if (current.modalidadCierre === modalidadCierre) return;
      await tx.taller.update({ where: { id: tallerId }, data: { modalidadCierre } });
      await logAudit(tx, {
        userId: session.user.id,
        tallerId,
        accion: "CASH_CLOSE_MODE_CHANGED",
        entityType: "TALLER",
        entityId: tallerId,
        descripcion: "Cambio de modalidad de cierre de caja",
        oldValue: { modalidadCierre: current.modalidadCierre },
        newValue: { modalidadCierre },
      });
    });

    return NextResponse.json({ modalidadCierre }, { status: 200 });
  } catch (error) {
    console.error("Taller PATCH error:", error);
    return NextResponse.json({ error: "No se pudieron guardar los cambios. Reintentá en unos segundos." }, { status: 500 });
  }
}
