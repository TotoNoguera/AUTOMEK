// Saldo de Caja y estado de cada movimiento, calculados AL LEER. No guarda ni modifica nada y no interviene en qué
// está pendiente, cómo se cierra ni cómo se deshace (eso sigue en caja.ts y caja-db.ts).
//
//   saldo actual = saldo base + movimientos desde el comienzo del período, estén o no en un cierre nuevo
//
// Saldo base: el saldo final guardado del último cierre anterior. Si el taller tiene un punto de partida configurado
// posterior a sus cierres anteriores, arranca en 0 desde ese punto.
//
// Un movimiento anterior al comienzo del período que ningún cierre incluyó ("sin cierre anterior") se muestra en el
// historial pero NO está en el saldo, y anularlo tampoco lo mueve: una anulación afecta el saldo solo si el original
// estaba en él.
import { inicioPendiente, type CierreAnterior } from "./caja";
import { dayRangeAR } from "./dates";
import { round2 } from "./money";

export interface CierreConSaldo extends CierreAnterior {
  /** Primer día cubierto. null en los cierres que cubrían solo su día */
  fechaDesde?: Date | null;
  saldoFinal: number;
}

export interface MovimientoSaldo {
  id: string;
  tipo: "INGRESO" | "EGRESO";
  /** En una anulación es negativo */
  monto: number;
  fecha: Date;
  closeId?: string | null;
  reversalOfId?: string | null;
}

export interface CierreNuevo {
  id: string;
  numero: number;
  anulado: boolean;
}

export type EstadoMovimiento =
  | { tipo: "sin-cerrar" }
  | { tipo: "cierre"; numero: number }
  /** Incluido, por sus fechas, en un cierre anterior a los cierres numerados */
  | { tipo: "cierre-anterior"; dia: string }
  | { tipo: "sin-cierre-anterior" }
  /** Anterior al punto de partida configurado del taller y fuera de sus cierres */
  | { tipo: "antes-de-etapa" };

const dia = (fecha: Date) => fecha.toISOString().slice(0, 10);

/** Efecto sobre el saldo: ingreso suma, egreso resta (una anulación trae el monto negativo). */
export const efectoEnSaldo = (m: Pick<MovimientoSaldo, "tipo" | "monto">) => (m.tipo === "INGRESO" ? m.monto : -m.monto);

const sumar = (movimientos: MovimientoSaldo[]) => round2(movimientos.reduce((s, m) => s + efectoEnSaldo(m), 0));

export function libroDeCaja({
  anteriores,
  fijado,
  nuevos,
  movimientos,
}: {
  anteriores: CierreConSaldo[];
  fijado: Date | null;
  nuevos: CierreNuevo[];
  movimientos: MovimientoSaldo[];
}) {
  const inicio = inicioPendiente(anteriores, fijado);
  const corteAnterior = inicioPendiente(anteriores);
  const arrancaEnCero = fijado !== null && (!corteAnterior || fijado > corteAnterior);
  const ultimo = anteriores.reduce<CierreConSaldo | null>((u, c) => (!u || c.fecha > u.fecha ? c : u), null);
  const saldoBase = arrancaEnCero ? 0 : round2(ultimo?.saldoFinal ?? 0);

  const ventanas = anteriores.map((c) => {
    const fin = dayRangeAR(dia(c.fecha)).end;
    return { dia: dia(c.fecha), desde: dayRangeAR(dia(c.fechaDesde ?? c.fecha)).start, hasta: inicio && inicio < fin ? inicio : fin };
  });
  const numeroDe = new Map(nuevos.map((c) => [c.id, c.numero]));

  const estados = new Map<string, EstadoMovimiento>();
  for (const m of movimientos) {
    const numero = m.closeId ? numeroDe.get(m.closeId) : undefined;
    if (numero !== undefined) estados.set(m.id, { tipo: "cierre", numero });
    else if (!inicio || m.fecha >= inicio) estados.set(m.id, { tipo: "sin-cerrar" });
    else {
      const ventana = ventanas.find((v) => m.fecha >= v.desde && m.fecha < v.hasta);
      if (ventana) estados.set(m.id, { tipo: "cierre-anterior", dia: ventana.dia });
      else estados.set(m.id, { tipo: arrancaEnCero ? "antes-de-etapa" : "sin-cierre-anterior" });
    }
  }

  const porId = new Map(movimientos.map((m) => [m.id, m]));
  /** ¿El movimiento forma parte del saldo? (los de cierres anteriores, a través del saldo base) */
  const estaEnSaldo = (m: MovimientoSaldo): boolean => {
    const estado = estados.get(m.id)!.tipo;
    if (estado === "sin-cierre-anterior" || estado === "antes-de-etapa") return false;
    if (estado === "cierre-anterior") return !arrancaEnCero;
    const original = m.reversalOfId ? porId.get(m.reversalOfId) : undefined;
    return !original || estaEnSaldo(original);
  };
  const enSaldo = new Set(movimientos.filter(estaEnSaldo).map((m) => m.id));

  /** Los que se suman sobre el saldo base: todo lo del período actual y de los cierres nuevos */
  const posteriores = movimientos.filter((m) => {
    const estado = estados.get(m.id)!.tipo;
    return (estado === "sin-cerrar" || estado === "cierre") && enSaldo.has(m.id);
  });
  const saldoActual = round2(saldoBase + sumar(posteriores));

  // Saldo inicial y final de cada cierre nuevo vigente, en orden. Un cierre deshecho no tiene saldo
  const saldosPorCierre = new Map<string, { inicial: number; final: number }>();
  let acumulado = saldoBase;
  for (const c of [...nuevos].filter((c) => !c.anulado).sort((a, b) => a.numero - b.numero)) {
    const final = round2(acumulado + sumar(posteriores.filter((m) => m.closeId === c.id)));
    saldosPorCierre.set(c.id, { inicial: acumulado, final });
    acumulado = final;
  }

  const sinCerrar = posteriores.filter((m) => estados.get(m.id)!.tipo === "sin-cerrar");
  const periodo = { saldoInicial: round2(saldoActual - sumar(sinCerrar)), saldoFinal: saldoActual };
  const sinCierre = movimientos.filter((m) => estados.get(m.id)!.tipo === "sin-cierre-anterior");

  return {
    inicio,
    arrancaEnCero,
    saldoBase,
    saldoActual,
    periodo,
    estados,
    enSaldo,
    saldosPorCierre,
    sinCierreAnterior: { cantidad: sinCierre.length, neto: sumar(sinCierre) },
    /** Tarjetas del día: saldo al comenzar, ingresos y egresos de ese día (solo lo que está en el saldo) y saldo actual */
    delDia(fecha: string) {
      const { start, end } = dayRangeAR(fecha);
      const delDia = movimientos.filter((m) => enSaldo.has(m.id) && m.fecha >= start && m.fecha < end);
      const total = (tipo: MovimientoSaldo["tipo"]) => round2(delDia.filter((m) => m.tipo === tipo).reduce((s, m) => s + m.monto, 0));
      return { saldoInicial: round2(saldoActual - sumar(delDia)), ingresos: total("INGRESO"), egresos: total("EGRESO"), saldoFinal: saldoActual };
    },
  };
}
export type LibroDeCaja = ReturnType<typeof libroDeCaja>;
