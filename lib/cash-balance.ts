// Lectura del saldo de Caja desde la base (siempre filtrada por taller).
import { Prisma } from "@prisma/client";
import { dateOnly, daySummary, openPeriod } from "./balance";
import { dayRangeAR } from "./dates";

type Client = Prisma.TransactionClient;

/** Último cierre anterior a `date` y los movimientos posteriores a él hasta el final de ese día. */
export async function readOpenCash(client: Client, tallerId: string, date: string) {
  const anchor = await client.dailyClose.findFirst({
    where: { tallerId, fecha: { lt: new Date(`${date}T00:00:00.000Z`) } },
    orderBy: { fecha: "desc" },
  });
  const from = anchor ? dayRangeAR(dateOnly(anchor.fecha)).end : undefined;
  const movements = await client.cashMovement.findMany({
    where: { tallerId, fecha: { ...(from ? { gte: from } : {}), lt: dayRangeAR(date).end } },
    select: { tipo: true, monto: true, fecha: true },
  });
  return { anchor, movements };
}

/** Tarjetas del día y período abierto que se cerraría con esa fecha. */
export async function cashSummary(client: Client, tallerId: string, date: string) {
  const { anchor, movements } = await readOpenCash(client, tallerId, date);
  return { dia: daySummary(anchor, movements, date), periodo: openPeriod(anchor, movements, date) };
}
