import { auth } from "@/lib/auth";
import { noTallerResponse, serviceErrorResponse, unauthorizedResponse, validationErrorResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { registerPurchase } from "@/lib/stock";
import { PurchaseSchema } from "@/lib/validations";
import { NextRequest, NextResponse } from "next/server";
import { runIdempotent } from "@/lib/idempotency";

/** Carga de compra (entrada de stock). */
export async function POST(request: NextRequest) {
  try {
    const session = await auth();
    if (!session?.user) return unauthorizedResponse();
    const userTaller = await db.userTaller.findFirst({ where: { userId: session.user.id } });
    if (!userTaller) return noTallerResponse();

    const body = await request.json();
    const validation = PurchaseSchema.safeParse(body);
    if (!validation.success) return validationErrorResponse(validation.error);

    const actor = { tallerId: userTaller.tallerId, userId: session.user.id };
    return await runIdempotent({ request, tallerId: actor.tallerId, body, status: 201 }, (tx) => registerPurchase(tx, actor, validation.data));
  } catch (error) {
    const handled = serviceErrorResponse(error);
    if (handled) return handled;
    console.error("Stock purchase POST error:", error);
    return NextResponse.json({ error: "No se pudo registrar la compra. Reintentá en unos segundos." }, { status: 500 });
  }
}
