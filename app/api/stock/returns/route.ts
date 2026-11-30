import { auth } from "@/lib/auth";
import { noTallerResponse, serviceErrorResponse, unauthorizedResponse, validationErrorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { returnToStock } from "@/lib/stock";
import { StockReturnSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";
import { runIdempotent } from "@/lib/idempotency";

/**
 * Devolución explícita al stock: unidades físicamente recuperadas de una orden de trabajo.
 * Solo admite hasta el excedente de la orden (lo descontado que los ítems ya no piden).
 */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();

    const body = await request.json();
    const validation = StockReturnSchema.safeParse(body);
    if (!validation.success) return validationErrorResponse(validation.error);

    const actor = { tallerId: userTaller.tallerId, userId: session.user.id };
    return await runIdempotent({ request, tallerId: actor.tallerId, body, status: 201 }, (tx) => returnToStock(tx, actor, validation.data));
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("Stock returns POST error:", error);
    return NextResponse.json({ error: "No se pudo registrar la devolución. Reintentá en unos segundos." }, { status: 500 });
  }
}
