import { Prisma } from "@prisma/client";
import { todayAR } from "@/lib/dates";

type Tx = Prisma.TransactionClient;

/** Tabla calificada con el schema de la conexión (public en producción; otro en entornos de prueba aislados). */
function tableRef(table: string) {
  let schema: string | null = null;
  try {
    schema = new URL(process.env.DATABASE_URL ?? "").searchParams.get("schema");
  } catch {
    schema = null;
  }
  const name = schema ?? "public";
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error("Schema de base de datos inválido");
  return Prisma.raw(`"${name}"."${table}"`);
}

/** Bloquea la fila de la orden hasta el fin de la transacción: serializa pagos simultáneos sobre la misma orden. */
export async function lockWorkOrder(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("work_orders")} WHERE "id" = ${id} FOR UPDATE`);
}

/** Bloquea la fila del turno: serializa el registro y la anulación de la seña con la conversión del turno en orden. */
export async function lockSchedule(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("schedules")} WHERE "id" = ${id} FOR UPDATE`);
}

/** Bloquea la fila del presupuesto: serializa su edición con la conversión en orden. */
export async function lockQuote(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("quotes")} WHERE "id" = ${id} FOR UPDATE`);
}

/** Bloquea la fila del cliente: serializa cambios simultáneos de su cuenta corriente. */
export async function lockClient(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("clients")} WHERE "id" = ${id} FOR UPDATE`);
}

export const CASH_CLOSED_MESSAGE =
  "La caja de hoy ya fue cerrada. No se pueden registrar más movimientos en un día cerrado; registralo mañana.";

/**
 * Bloquea la fila del taller mientras se hace un cierre: ningún movimiento de caja puede registrarse entre el cálculo
 * del saldo y el guardado del cierre (quedaría fuera del saldo). NO KEY UPDATE no frena altas de otros datos.
 */
export async function lockCashForClose(tx: Tx, tallerId: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("tallers")} WHERE "id" = ${tallerId} FOR NO KEY UPDATE`);
}

/**
 * Devuelve true si el día argentino de hoy ya tiene cierre de caja. Toma un bloqueo compartido del taller hasta el fin de
 * la transacción: los movimientos se registran en paralelo entre sí, pero nunca durante un cierre.
 */
export async function isTodayClosed(tx: Tx, tallerId: string): Promise<boolean> {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("tallers")} WHERE "id" = ${tallerId} FOR SHARE`);
  const closed = await tx.dailyClose.findUnique({
    where: { tallerId_fecha: { tallerId, fecha: new Date(`${todayAR()}T00:00:00.000Z`) } },
    select: { id: true },
  });
  return closed !== null;
}

export class BusinessError extends Error {
  constructor(message: string, public status: number = 400) {
    super(message);
  }
}

/** Bloquea un movimiento de caja: dos anulaciones simultáneas del mismo movimiento se ejecutan de a una. */
export async function lockCashMovement(tx: Tx, id: string) {
  await tx.$queryRaw(Prisma.sql`SELECT "id" FROM ${tableRef("cash_movements")} WHERE "id" = ${id} FOR UPDATE`);
}

/**
 * Bloquea los productos indicados hasta el fin de la transacción, SIEMPRE en orden ascendente de id.
 * Orden de bloqueo uniforme del módulo de stock: primero la orden (lockWorkOrder), después los productos por id.
 */
export async function lockProducts(tx: Tx, ids: string[]) {
  const sorted = [...new Set(ids)].sort();
  if (sorted.length === 0) return;
  await tx.$queryRaw(
    Prisma.sql`SELECT "id" FROM ${tableRef("products")} WHERE "id" IN (${Prisma.join(sorted)}) ORDER BY "id" FOR UPDATE`
  );
}
