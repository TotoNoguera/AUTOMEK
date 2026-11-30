// Reglas de Caja sin base de datos: totales de un conjunto de movimientos, punto de partida de cada taller y rangos
// de fechas del Resumen. Las usan por igual la pantalla de Caja, los cierres y el Resumen.
import { addDays, dayRangeAR } from "./dates";
import { round2 } from "./money";

export interface MovimientoCaja {
  id: string;
  tipo: "INGRESO" | "EGRESO";
  /** En una anulación es negativo */
  monto: number;
  /** En una anulación: el movimiento que compensa */
  reversalOfId?: string | null;
}

export interface TotalesCaja {
  ingresos: number;
  egresos: number;
  /** Efecto de anulaciones de movimientos que no están en este conjunto (ya cerrados o de otras fechas) */
  correcciones: number;
  /** ingresos − egresos + correcciones. Es igual a la suma de todos los movimientos del conjunto */
  resultado: number;
  /** Movimientos vigentes: un movimiento y su anulación, si están los dos, no cuentan */
  cantidad: number;
}

/**
 * Un movimiento y su anulación dentro del mismo conjunto se excluyen de ingresos, egresos y cantidad (se compensan).
 * La anulación de un movimiento que está fuera del conjunto se informa aparte, para que "ingresos" nunca quede
 * negativo sin explicación.
 */
export function totalesCaja(movimientos: MovimientoCaja[]): TotalesCaja {
  const ids = new Set(movimientos.map((m) => m.id));
  const anulados = new Set(movimientos.flatMap((m) => (m.reversalOfId && ids.has(m.reversalOfId) ? [m.reversalOfId] : [])));
  let ingresos = 0;
  let egresos = 0;
  let correcciones = 0;
  let cantidad = 0;
  for (const m of movimientos) {
    if (m.reversalOfId) {
      if (ids.has(m.reversalOfId)) continue;
      correcciones += m.tipo === "INGRESO" ? m.monto : -m.monto;
    } else if (anulados.has(m.id)) {
      continue;
    } else if (m.tipo === "INGRESO") {
      ingresos += m.monto;
    } else {
      egresos += m.monto;
    }
    cantidad++;
  }
  return {
    ingresos: round2(ingresos),
    egresos: round2(egresos),
    correcciones: round2(correcciones),
    resultado: round2(ingresos - egresos + correcciones),
    cantidad,
  };
}

export interface CierreAnterior {
  /** Último día incluido (calendario argentino), guardado a las 00:00 UTC */
  fecha: Date;
  closedAt: Date | null;
}

/**
 * Punto de partida de un taller: desde qué instante los movimientos sin cierre están PENDIENTES.
 *
 * Por cada cierre anterior (por fechas) se toma lo que ocurrió ANTES entre el momento en que se hizo y el final del
 * día que cubría; el punto de partida es el mayor de esos valores. Así:
 *  - un cierre hecho el mismo día que cubría: lo cargado después de cerrar (ya en el sistema nuevo) queda pendiente;
 *  - un cierre hecho días después con fecha atrasada: los días posteriores a su fecha siguen pendientes;
 *  - lo anterior (incluidos días que ningún cierre incluyó) es histórico y no entra en ningún cierre nuevo.
 *
 * `fijado` es el punto de partida configurado para el taller, si tiene uno. Vale el más reciente: el configurado nunca
 * hace volver a pendiente algo que un cierre anterior ya dejó atrás.
 *
 * Sin cierres anteriores ni punto fijado devuelve null: todos sus movimientos estaban pendientes y lo siguen estando.
 */
export function inicioPendiente(cierres: CierreAnterior[], fijado: Date | null = null): Date | null {
  let inicio: Date | null = fijado;
  for (const c of cierres) {
    const finDelDia = dayRangeAR(c.fecha.toISOString().slice(0, 10)).end;
    const corte = c.closedAt && c.closedAt < finDelDia ? c.closedAt : finDelDia;
    if (!inicio || corte > inicio) inicio = corte;
  }
  return inicio;
}

export const PRESETS_RESUMEN = ["semana", "semana-pasada", "ultimos-7", "rango"] as const;
export type PresetResumen = (typeof PRESETS_RESUMEN)[number];

/** Lunes (AAAA-MM-DD) de la semana a la que pertenece `dia`. La semana va de lunes a domingo. */
export function lunesDe(dia: string): string {
  const diaSemana = new Date(`${dia}T00:00:00.000Z`).getUTCDay();
  return addDays(dia, -((diaSemana + 6) % 7));
}

/** Rango de días (ambos incluidos) de cada opción del Resumen, a partir del día argentino de hoy. */
export function rangoResumen(preset: Exclude<PresetResumen, "rango">, hoy: string): { desde: string; hasta: string } {
  if (preset === "ultimos-7") return { desde: addDays(hoy, -6), hasta: hoy };
  const lunes = lunesDe(hoy);
  return preset === "semana"
    ? { desde: lunes, hasta: addDays(lunes, 6) }
    : { desde: addDays(lunes, -7), hasta: addDays(lunes, -1) };
}
