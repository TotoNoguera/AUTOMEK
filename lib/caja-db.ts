// Cierres de Caja sobre la base (siempre filtrado por taller): qué está pendiente, cerrar y deshacer.
import { createHash } from "node:crypto";
import type { Prisma } from "@prisma/client";
import { inicioPendiente, totalesCaja } from "./caja";
import { libroDeCaja } from "./caja-saldo";
import { BusinessError, lockCashForClose } from "./cash";
import { logAudit } from "./audit";
import { dateStringAR } from "./dates";

type Tx = Prisma.TransactionClient;

export const MOVIMIENTO_INCLUDE = {
  workOrder: { select: { id: true, client: { select: { nombre: true } }, vehicle: { select: { patente: true } } } },
  reversedBy: { select: { id: true } },
} satisfies Prisma.CashMovementInclude;

type MovimientoCompleto = Prisma.CashMovementGetPayload<{ include: typeof MOVIMIENTO_INCLUDE }>;

/** Lo que se muestra de un movimiento y lo que se guarda como foto dentro de un cierre. */
export function vistaMovimiento(m: MovimientoCompleto) {
  return {
    id: m.id,
    fecha: m.fecha.toISOString(),
    tipo: m.tipo,
    categoria: m.categoria as string,
    monto: m.monto,
    descripcion: m.descripcion,
    cliente: m.workOrder?.client.nombre ?? null,
    patente: m.workOrder?.vehicle.patente ?? null,
    reversalOfId: m.reversalOfId,
    motivo: m.motivo,
    anulado: m.reversedBy !== null,
  };
}
export type VistaMovimiento = ReturnType<typeof vistaMovimiento>;

async function datosDeInicio(tx: Tx, tallerId: string) {
  const anteriores = await tx.dailyClose.findMany({ where: { tallerId, numero: null }, select: { fecha: true, fechaDesde: true, closedAt: true, saldoFinal: true } });
  const fijado = (await tx.cajaInicio.findUnique({ where: { tallerId }, select: { desde: true } }))?.desde ?? null;
  return { anteriores, fijado };
}

export async function inicioPendienteDelTaller(tx: Tx, tallerId: string) {
  const { anteriores, fijado } = await datosDeInicio(tx, tallerId);
  return inicioPendiente(anteriores, fijado);
}

/**
 * La etapa que abrió un punto de partida configurado: desde cuándo, y si sigue siendo el comienzo del período actual
 * (todavía no hay un cierre posterior a él, ni manual vigente ni anterior). Sin punto configurado devuelve null.
 */
export async function etapaDeCaja(tx: Tx, tallerId: string) {
  const { anteriores, fijado } = await datosDeInicio(tx, tallerId);
  if (!fijado) return null;
  const manualVigente = await tx.dailyClose.count({ where: { tallerId, numero: { not: null }, anuladoAt: null } });
  const corteAnterior = inicioPendiente(anteriores);
  return { desde: fijado.toISOString(), esPeriodoActual: manualVigente === 0 && (!corteAnterior || fijado >= corteAnterior) };
}

/** Movimientos que todavía no pertenecen a ningún cierre vigente, desde el punto de partida del taller. */
export async function movimientosPendientes(tx: Tx, tallerId: string) {
  const desde = await inicioPendienteDelTaller(tx, tallerId);
  return tx.cashMovement.findMany({
    where: { tallerId, closeId: null, ...(desde ? { fecha: { gte: desde } } : {}) },
    include: MOVIMIENTO_INCLUDE,
    orderBy: [{ fecha: "desc" }, { id: "desc" }],
  });
}

/** Saldo y estado de cada movimiento del taller. Solo lectura. */
export async function libroDelTaller(tx: Tx, tallerId: string) {
  const { anteriores, fijado } = await datosDeInicio(tx, tallerId);
  const manuales = await tx.dailyClose.findMany({ where: { tallerId, numero: { not: null } }, select: { id: true, numero: true, anuladoAt: true } });
  const movimientos = await tx.cashMovement.findMany({
    where: { tallerId },
    select: { id: true, tipo: true, monto: true, fecha: true, closeId: true, reversalOfId: true },
  });
  return libroDeCaja({
    anteriores,
    fijado,
    nuevos: manuales.map((c) => ({ id: c.id, numero: c.numero!, anulado: c.anuladoAt !== null })),
    movimientos,
  });
}

/** El último cierre vigente: el manual de mayor número sin anular o, si no hay ninguno, el último anterior. */
export async function ultimoCierreVigente(tx: Tx, tallerId: string) {
  const manual = await tx.dailyClose.findFirst({
    where: { tallerId, numero: { not: null }, anuladoAt: null },
    orderBy: { numero: "desc" },
    select: { numero: true, closedAt: true, fecha: true },
  });
  const cierre =
    manual ??
    (await tx.dailyClose.findFirst({ where: { tallerId, numero: null }, orderBy: { fecha: "desc" }, select: { numero: true, closedAt: true, fecha: true } }));
  return cierre
    ? { numero: cierre.numero, closedAt: cierre.closedAt?.toISOString() ?? null, dia: cierre.fecha.toISOString().slice(0, 10) }
    : null;
}

export async function proximoNumero(tx: Tx, tallerId: string) {
  const max = await tx.dailyClose.aggregate({ where: { tallerId }, _max: { numero: true } });
  return (max._max.numero ?? 0) + 1;
}

/**
 * Huella de lo que el usuario está por cerrar: el número que tendrá el cierre y los movimientos exactos. Si entra, se
 * anula o se cierra algo entre que mira el resumen y confirma, la huella cambia y el cierre no se hace.
 */
export function huellaPendiente(numero: number, ids: string[]) {
  return createHash("sha256").update(`${numero}\n${[...ids].sort().join("\n")}`).digest("hex").slice(0, 32);
}

/**
 * Solo puede deshacerse el cierre manual MÁS RECIENTE y vigente. Después de deshacerlo no se habilita el anterior:
 * así no se pueden reabrir períodos viejos uno detrás de otro. Un cierre nuevo vuelve a poder deshacerse.
 */
export async function cierreDeshacible(tx: Tx, tallerId: string) {
  const ultimo = await tx.dailyClose.findFirst({
    where: { tallerId, numero: { not: null } },
    orderBy: { numero: "desc" },
    select: { id: true, anuladoAt: true },
  });
  return ultimo && !ultimo.anuladoAt ? ultimo.id : null;
}

export const SIN_MOVIMIENTOS_MESSAGE = "No hay movimientos pendientes para cerrar.";
export const CAMBIO_DE_DATOS_MESSAGE =
  "La Caja cambió mientras mirabas el resumen (se cargó o anuló un movimiento, o hubo otro cierre). No se cerró nada: revisá los importes y confirmá de nuevo.";

/** Guarda en un cierre todos los movimientos pendientes. Debe ejecutarse dentro de una transacción. */
export async function cerrarCaja(
  tx: Tx,
  { tallerId, userId, corte, notas }: { tallerId: string; userId: string; corte: string; notas?: string }
) {
  // Mientras dura el cierre no entra ningún movimiento ni otro cierre
  await lockCashForClose(tx, tallerId);
  const pendientes = await movimientosPendientes(tx, tallerId);
  if (pendientes.length === 0) throw new BusinessError(SIN_MOVIMIENTOS_MESSAGE, 409);
  const numero = await proximoNumero(tx, tallerId);
  const ids = pendientes.map((m) => m.id);
  if (huellaPendiente(numero, ids) !== corte) throw new BusinessError(CAMBIO_DE_DATOS_MESSAGE, 409);

  const totales = totalesCaja(pendientes);
  const ahora = new Date();
  const primero = pendientes[pendientes.length - 1].fecha;
  const cierre = await tx.dailyClose.create({
    data: {
      tallerId,
      numero,
      fecha: new Date(`${dateStringAR(ahora)}T00:00:00.000Z`),
      fechaDesde: new Date(`${dateStringAR(primero < ahora ? primero : ahora)}T00:00:00.000Z`),
      estado: "CERRADO",
      totalIngresos: totales.ingresos,
      totalEgresos: totales.egresos,
      totalCorrecciones: totales.correcciones,
      cantidadMovimientos: totales.cantidad,
      detalle: pendientes.map(vistaMovimiento),
      notas,
      closedAt: ahora,
      cerradoPorId: userId,
    },
  });
  const asignados = await tx.cashMovement.updateMany({ where: { id: { in: ids }, tallerId, closeId: null }, data: { closeId: cierre.id } });
  if (asignados.count !== ids.length) throw new Error("El cierre no pudo asignar todos los movimientos: no se guarda nada");

  await logAudit(tx, {
    tallerId,
    userId,
    accion: "DAILY_CLOSE_CLOSED",
    entityType: "DAILY_CLOSE",
    entityId: cierre.id,
    descripcion: `Cierre de Caja n.º ${numero}`,
    newValue: { numero, ...totales, registros: ids.length },
  });
  return { id: cierre.id, numero, ...totales };
}

export const NO_DESHACIBLE_MESSAGE = "Solo se puede deshacer el último cierre.";

/**
 * Deshace el último cierre: queda en el historial como anulado y sus movimientos vuelven a estar pendientes, sin
 * cambiar importes ni crear movimientos. Debe ejecutarse dentro de una transacción.
 */
export async function deshacerCierre(
  tx: Tx,
  { tallerId, userId, cierreId, motivo }: { tallerId: string; userId: string; cierreId: string; motivo: string }
) {
  await lockCashForClose(tx, tallerId);
  const cierre = await tx.dailyClose.findFirst({ where: { id: cierreId, tallerId } });
  if (!cierre) throw new BusinessError("Cierre no encontrado.", 404);
  if (cierre.numero === null) throw new BusinessError("Los cierres anteriores a esta versión no se pueden deshacer.", 409);
  if (cierre.anuladoAt) throw new BusinessError("Este cierre ya fue deshecho.", 409);
  if ((await cierreDeshacible(tx, tallerId)) !== cierre.id) throw new BusinessError(NO_DESHACIBLE_MESSAGE, 409);

  // Solo se deshace si TODOS los movimientos del cierre pueden volver a quedar pendientes
  const foto = (cierre.detalle as unknown as VistaMovimiento[] | null) ?? [];
  const movimientos = await tx.cashMovement.findMany({ where: { closeId: cierre.id, tallerId }, select: { id: true, fecha: true } });
  const desde = await inicioPendienteDelTaller(tx, tallerId);
  const enCierre = new Set(movimientos.map((m) => m.id));
  if (foto.length === 0 || foto.length !== movimientos.length || foto.some((m) => !enCierre.has(m.id)) || movimientos.some((m) => desde && m.fecha < desde)) {
    throw new BusinessError("Este cierre no se puede deshacer porque sus movimientos no pueden volver completos. No se modificó nada.", 409);
  }

  const ahora = new Date();
  await tx.dailyClose.update({ where: { id: cierre.id }, data: { anuladoAt: ahora, anuladoPorId: userId, anuladoMotivo: motivo } });
  const liberados = await tx.cashMovement.updateMany({ where: { closeId: cierre.id, tallerId }, data: { closeId: null } });
  if (liberados.count !== movimientos.length) throw new Error("No se pudieron liberar todos los movimientos: no se guarda nada");

  await logAudit(tx, {
    tallerId,
    userId,
    accion: "DAILY_CLOSE_REOPENED",
    entityType: "DAILY_CLOSE",
    entityId: cierre.id,
    descripcion: `Se deshizo el cierre n.º ${cierre.numero}. Motivo: ${motivo}`,
    oldValue: { numero: cierre.numero, ingresos: cierre.totalIngresos, egresos: cierre.totalEgresos, registros: movimientos.length },
    newValue: { anulado: true, motivo },
  });
  return { id: cierre.id, numero: cierre.numero, devueltos: movimientos.length };
}
