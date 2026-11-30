// Protección contra operaciones repetidas (reintentos de red, recargas, reenvíos).
//
// El navegador manda `Idempotency-Key`. La clave se inserta DENTRO de la misma transacción que la operación:
//  - si la operación se confirma, quedan juntas la operación, la clave y la respuesta;
//  - si se rechaza o falla, no queda nada y el reintento se ejecuta normalmente;
//  - un envío simultáneo con la misma clave espera en el índice único y después recibe la respuesta original;
//  - si ese envío se cansa de esperar (o no consigue conexión) no sabe cómo terminará el original: responde 503,
//    nunca un rechazo 4xx, para que el navegador conserve la clave.
// Sin encabezado la operación se ejecuta como antes (pantallas abiertas desde antes de esta versión).
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { NextResponse } from "next/server";
import { prismaCode } from "./api";
import { BusinessError } from "./cash";
import { db } from "./db";

const KEY_PATTERN = /^[A-Za-z0-9_-]{8,80}$/;
/** Sin conexión disponible (P2024), transacción sin arrancar o vencida (P2028) o conflicto de escritura (P2034). */
const UNKNOWN_OUTCOME = new Set(["P2024", "P2028", "P2034"]);
const UNKNOWN_OUTCOME_MESSAGE =
  "El sistema está ocupado y no pudimos confirmar si se guardó. Esperá unos segundos y volvé a tocar el botón con los mismos datos: no se va a duplicar.";

/** JSON con las claves ordenadas: el mismo contenido produce la misma huella. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function requestInfo(request: Request, body: unknown) {
  const key = request.headers.get("idempotency-key");
  if (key !== null && !KEY_PATTERN.test(key)) throw new BusinessError("Identificador de operación inválido. Recargá la página e intentá de nuevo.", 400);
  const requestHash = createHash("sha256").update(`${new URL(request.url).pathname}\n${canonical(body)}`).digest("hex");
  return { key, requestHash };
}

async function storedResponse(tallerId: string, key: string, requestHash: string): Promise<NextResponse | null> {
  const row = await db.idempotencyKey.findUnique({ where: { tallerId_key: { tallerId, key } } });
  if (!row) return null;
  if (row.requestHash !== requestHash) {
    return NextResponse.json({ error: "Este identificador ya se usó para otra operación. Recargá la página e intentá de nuevo." }, { status: 422 });
  }
  return new NextResponse(row.response, { status: row.status, headers: { "content-type": "application/json", "idempotent-replayed": "true" } });
}

/**
 * Para rutas con verificaciones previas que dependen del estado (por ejemplo "este presupuesto ya fue convertido"):
 * si la operación ya se hizo con esta clave, devuelve la respuesta original antes de verificar nada.
 */
export async function findReplay(request: Request, tallerId: string, body: unknown): Promise<NextResponse | null> {
  const { key, requestHash } = requestInfo(request, body);
  return key ? storedResponse(tallerId, key, requestHash) : null;
}

/** Ejecuta `work` en una transacción, una sola vez por clave y taller. */
export async function runIdempotent<T>(
  { request, tallerId, body, status, timeout = 30000 }: { request: Request; tallerId: string; body: unknown; status: number; timeout?: number },
  work: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<NextResponse> {
  const { key, requestHash } = requestInfo(request, body);
  const options = { timeout, maxWait: 20000 };
  if (!key) return NextResponse.json(await db.$transaction(work, options), { status });

  const previous = await storedResponse(tallerId, key, requestHash);
  if (previous) return previous;
  try {
    const response = await db.$transaction(async (tx) => {
      await tx.idempotencyKey.create({ data: { tallerId, key, requestHash } });
      const result = JSON.stringify(await work(tx));
      await tx.idempotencyKey.update({ where: { tallerId_key: { tallerId, key } }, data: { status, response: result } });
      return result;
    }, options);
    return new NextResponse(response, { status, headers: { "content-type": "application/json" } });
  } catch (error) {
    // Otro envío con la misma clave pudo confirmarse mientras este esperaba: se devuelve su respuesta
    const committed = await storedResponse(tallerId, key, requestHash);
    if (committed) return committed;
    if (UNKNOWN_OUTCOME.has(prismaCode(error) ?? "")) {
      console.error("Operación con resultado sin confirmar:", error);
      return NextResponse.json({ error: UNKNOWN_OUTCOME_MESSAGE }, { status: 503, headers: { "retry-after": "5" } });
    }
    throw error;
  }
}
