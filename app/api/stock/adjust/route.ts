import { auth } from "@/lib/auth";
import { adminOnlyResponse, noTallerResponse, serviceErrorResponse, unauthorizedResponse, validationErrorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { adjustStock } from "@/lib/stock";
import { StockAdjustSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";
import { runIdempotent } from "@/lib/idempotency";

/** Ajuste manual de stock con motivo obligatorio (cantidad con signo). */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();
    const forbidden = adminOnlyResponse(userTaller);
    if (forbidden) return forbidden;

    const body = await request.json();
    const validation = StockAdjustSchema.safeParse(body);
    if (!validation.success) return validationErrorResponse(validation.error);

    const actor = { tallerId: userTaller.tallerId, userId: session.user.id };
    return await runIdempotent({ request, tallerId: actor.tallerId, body, status: 201 }, (tx) => adjustStock(tx, actor, validation.data));
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("Stock adjust POST error:", error);
    return NextResponse.json({ error: "No se pudo registrar el ajuste. Reintentá en unos segundos." }, { status: 500 });
  }
}
