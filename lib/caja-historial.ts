// Historial de cierres (solo lectura, siempre filtrado por taller).
//
// Cierres manuales: totales y foto de movimientos guardados al cerrar.
// Cierres anteriores a este sistema: se muestran con los totales que se guardaron; no tienen movimientos asignados, así
// que su detalle se RECONSTRUYE por fechas y puede no coincidir con esos totales. Nunca se recalculan ni se modifican.
import type { DailyClose } from "@prisma/client";
import { totalesCaja } from "./caja";
import { cierreDeshacible, inicioPendienteDelTaller, libroDelTaller, MOVIMIENTO_INCLUDE, vistaMovimiento, type VistaMovimiento } from "./caja-db";
import type { LibroDeCaja } from "./caja-saldo";
import { dayRangeAR } from "./dates";
import type { db as Database } from "./db";
import { round2 } from "./money";

type Db = typeof Database;

const dia = (fecha: Date) => fecha.toISOString().slice(0, 10);

function resumenCierre(c: DailyClose, nombres: Map<string, string>, deshacible: string | null, libro: LibroDeCaja) {
  const historico = c.numero === null;
  // Los cierres anteriores muestran los saldos que guardaron; los nuevos se calculan al leer (un cierre deshecho no tiene)
  const saldos = historico ? { inicial: c.saldoInicial, final: c.saldoFinal } : (libro.saldosPorCierre.get(c.id) ?? null);
  const ingresos = c.totalIngresos;
  const egresos = c.totalEgresos;
  return {
    id: c.id,
    numero: c.numero,
    historico,
    closedAt: c.closedAt?.toISOString() ?? null,
    dia: dia(c.fecha),
    desdeDia: c.fechaDesde ? dia(c.fechaDesde) : null,
    saldoInicial: saldos?.inicial ?? null,
    saldoFinal: saldos?.final ?? null,
    ingresos,
    egresos,
    correcciones: c.totalCorrecciones,
    resultado: round2(ingresos - egresos + c.totalCorrecciones),
    /** Los cierres anteriores no guardaron cuántos movimientos incluyeron */
    cantidad: c.cantidadMovimientos,
    notas: c.notas,
    cerradoPor: c.cerradoPorId ? (nombres.get(c.cerradoPorId) ?? null) : null,
    anulado: c.anuladoAt
      ? { fecha: c.anuladoAt.toISOString(), por: nombres.get(c.anuladoPorId ?? "") ?? null, motivo: c.anuladoMotivo }
      : null,
    puedeDeshacer: c.id === deshacible,
    /** Para el aviso al deshacer: cuántos registros vuelven a quedar pendientes */
    registros: Array.isArray(c.detalle) ? c.detalle.length : null,
  };
}
export type CierreResumen = ReturnType<typeof resumenCierre>;

async function nombresDe(db: Db, cierres: DailyClose[]) {
  const ids = [...new Set(cierres.flatMap((c) => [c.cerradoPorId, c.anuladoPorId]).filter((id): id is string => Boolean(id)))];
  const users = ids.length ? await db.user.findMany({ where: { id: { in: ids } }, select: { id: true, name: true, email: true } }) : [];
  return new Map(users.map((u) => [u.id, u.name || u.email]));
}

export async function listarCierres(db: Db, tallerId: string, esAdmin: boolean) {
  const [manuales, anteriores] = await Promise.all([
    db.dailyClose.findMany({ where: { tallerId, numero: { not: null } }, orderBy: { numero: "desc" } }),
    db.dailyClose.findMany({ where: { tallerId, numero: null }, orderBy: { fecha: "desc" } }),
  ]);
  const deshacible = esAdmin ? await db.$transaction((tx) => cierreDeshacible(tx, tallerId)) : null;
  const cierres = [...manuales, ...anteriores];
  const nombres = await nombresDe(db, cierres);
  const libro = await db.$transaction((tx) => libroDelTaller(tx, tallerId));
  return cierres.map((c) => resumenCierre(c, nombres, deshacible, libro));
}

export async function detalleCierre(db: Db, tallerId: string, id: string) {
  const cierre = await db.dailyClose.findFirst({ where: { id, tallerId } });
  if (!cierre) return null;
  const libro = await db.$transaction((tx) => libroDelTaller(tx, tallerId));
  const resumen = resumenCierre(cierre, await nombresDe(db, [cierre]), null, libro);

  if (cierre.numero !== null) {
    const foto = (cierre.detalle as unknown as VistaMovimiento[] | null) ?? [];
    // La foto no cambia; solo se marca lo que se haya anulado después de cerrar
    const anulaciones = await db.cashMovement.findMany({
      where: { tallerId, reversalOfId: { in: foto.map((m) => m.id) } },
      select: { reversalOfId: true },
    });
    const anuladosAhora = new Set(anulaciones.map((a) => a.reversalOfId));
    return { ...resumen, reconstruido: false, coincide: true, movimientos: foto.map((m) => ({ ...m, anulado: anuladosAhora.has(m.id) })) };
  }

  // Reconstrucción por fechas: días que declara cubrir el cierre, sin lo asignado a cierres manuales ni lo pendiente
  const inicio = await db.$transaction((tx) => inicioPendienteDelTaller(tx, tallerId));
  const desde = dayRangeAR(dia(cierre.fechaDesde ?? cierre.fecha)).start;
  const finDias = dayRangeAR(dia(cierre.fecha)).end;
  const hasta = inicio && inicio < finDias ? inicio : finDias;
  const movimientos = await db.cashMovement.findMany({
    where: { tallerId, closeId: null, fecha: { gte: desde, lt: hasta } },
    include: MOVIMIENTO_INCLUDE,
    orderBy: [{ fecha: "desc" }, { id: "desc" }],
  });
  const sumar = (tipo: "INGRESO" | "EGRESO") => round2(movimientos.filter((m) => m.tipo === tipo).reduce((s, m) => s + m.monto, 0));
  const coincide = sumar("INGRESO") === cierre.totalIngresos && sumar("EGRESO") === cierre.totalEgresos;
  return { ...resumen, cantidad: totalesCaja(movimientos).cantidad, reconstruido: true, coincide, movimientos: movimientos.map(vistaMovimiento) };
}
