import { describe, expect, it } from "vitest";
import { inicioPendiente, lunesDe, rangoResumen, totalesCaja, type MovimientoCaja } from "./caja";

let n = 0;
const mov = (tipo: "INGRESO" | "EGRESO", monto: number, reversalOfId: string | null = null): MovimientoCaja => ({ id: `m${++n}`, tipo, monto, reversalOfId });
const anular = (m: MovimientoCaja) => mov(m.tipo, -m.monto, m.id);
const neto = (list: MovimientoCaja[]) => Math.round(list.reduce((s, m) => s + (m.tipo === "INGRESO" ? m.monto : -m.monto), 0) * 100) / 100;

describe("totalesCaja", () => {
  it("sin movimientos todo es cero", () => {
    expect(totalesCaja([])).toEqual({ ingresos: 0, egresos: 0, correcciones: 0, resultado: 0, cantidad: 0 });
  });

  it("suma ingresos y egresos; el resultado puede ser negativo", () => {
    expect(totalesCaja([mov("INGRESO", 100), mov("EGRESO", 300)])).toEqual({ ingresos: 100, egresos: 300, correcciones: 0, resultado: -200, cantidad: 2 });
  });

  it("un movimiento y su anulación en el mismo conjunto no cuentan", () => {
    const malo = mov("INGRESO", 450);
    const r = totalesCaja([mov("INGRESO", 300), malo, anular(malo)]);
    expect(r).toEqual({ ingresos: 300, egresos: 0, correcciones: 0, resultado: 300, cantidad: 1 });
  });

  it("la anulación de un movimiento de otro período se informa aparte y no deja ingresos negativos", () => {
    const viejo = mov("INGRESO", 450);
    const gastoViejo = mov("EGRESO", 80);
    const r = totalesCaja([mov("INGRESO", 405), anular(viejo)]);
    expect(r).toEqual({ ingresos: 405, egresos: 0, correcciones: -450, resultado: -45, cantidad: 2 });
    // anular un gasto anterior suma al resultado
    expect(totalesCaja([anular(gastoViejo)])).toEqual({ ingresos: 0, egresos: 0, correcciones: 80, resultado: 80, cantidad: 1 });
  });

  it("el resultado siempre es la suma de todos los registros, sin errores de coma flotante", () => {
    const a = mov("INGRESO", 0.1);
    const list = [a, mov("INGRESO", 0.2), mov("EGRESO", 0.3), anular(mov("EGRESO", 1000.55))];
    expect(totalesCaja(list).resultado).toBe(neto(list));
  });

  it("cerrar en una o en varias veces da la misma suma de resultados", () => {
    const cobro = mov("INGRESO", 450000);
    const todos = [mov("EGRESO", 120000), mov("INGRESO", 300000), cobro, mov("EGRESO", 200000), anular(cobro), mov("INGRESO", 405000)];
    const partes = [todos.slice(0, 3), todos.slice(3, 4), todos.slice(4)];
    expect(partes.reduce((s, p) => s + totalesCaja(p).resultado, 0)).toBe(totalesCaja(todos).resultado);
    // el conjunto completo excluye el par anulado
    expect(totalesCaja(todos)).toEqual({ ingresos: 705000, egresos: 320000, correcciones: 0, resultado: 385000, cantidad: 4 });
  });
});

describe("inicioPendiente (punto de partida de cada taller)", () => {
  const cierre = (fecha: string, closedAt: string | null) => ({ fecha: new Date(`${fecha}T00:00:00.000Z`), closedAt: closedAt ? new Date(closedAt) : null });

  it("sin cierres anteriores no hay corte: lo que estaba pendiente sigue pendiente", () => {
    expect(inicioPendiente([])).toBeNull();
  });

  it("cierre hecho el mismo día: lo cargado después de cerrar queda pendiente", () => {
    expect(inicioPendiente([cierre("2026-11-28", "2026-11-28T18:05:00-03:00")])?.toISOString()).toBe("2026-11-28T21:05:00.000Z");
  });

  it("cierre hecho días después con fecha atrasada: los días siguientes a su fecha siguen pendientes", () => {
    // fin del 28/11 en Argentina = 29/11 03:00 UTC
    expect(inicioPendiente([cierre("2026-11-28", "2026-11-30T10:00:00-03:00")])?.toISOString()).toBe("2026-11-29T03:00:00.000Z");
  });

  it("sin hora registrada usa el fin del día", () => {
    expect(inicioPendiente([cierre("2026-11-28", null)])?.toISOString()).toBe("2026-11-29T03:00:00.000Z");
  });

  it("un punto de partida configurado más reciente que los cierres deja todo lo anterior como historial", () => {
    const cierres = [cierre("2026-11-28", "2026-11-28T12:02:44-03:00")];
    const fijado = new Date("2026-11-30T10:00:00-03:00");
    expect(inicioPendiente(cierres, fijado)?.toISOString()).toBe("2026-11-30T13:00:00.000Z");
    expect(inicioPendiente([], fijado)?.toISOString()).toBe("2026-11-30T13:00:00.000Z");
    expect(inicioPendiente(cierres, null)?.toISOString()).toBe("2026-11-28T15:02:44.000Z");
  });

  it("el punto configurado nunca vuelve pendiente lo que un cierre posterior ya dejó atrás", () => {
    const fijado = new Date("2026-11-30T10:00:00-03:00");
    expect(inicioPendiente([cierre("2026-12-02", "2026-12-02T18:00:00-03:00")], fijado)?.toISOString()).toBe("2026-12-02T21:00:00.000Z");
  });

  it("con varios cierres manda el corte más avanzado, sin importar el orden", () => {
    const lista = [cierre("2026-11-28", "2026-11-28T18:00:00-03:00"), cierre("2026-11-20", "2026-11-30T09:00:00-03:00"), cierre("2026-11-25", null)];
    expect(inicioPendiente(lista)?.toISOString()).toBe("2026-11-28T21:00:00.000Z");
    expect(inicioPendiente([...lista].reverse())?.toISOString()).toBe("2026-11-28T21:00:00.000Z");
  });
});

describe("rangos del Resumen (semana de lunes a domingo)", () => {
  it("lunes de la semana, incluidos domingo, lunes y cambio de año", () => {
    expect(lunesDe("2026-11-30")).toBe("2026-11-30"); // lunes
    expect(lunesDe("2026-11-29")).toBe("2026-11-23"); // domingo
    expect(lunesDe("2027-01-02")).toBe("2026-12-28");
  });

  it("esta semana, semana pasada y últimos 7 días", () => {
    expect(rangoResumen("semana", "2026-11-25")).toEqual({ desde: "2026-11-23", hasta: "2026-11-29" });
    expect(rangoResumen("semana-pasada", "2026-11-25")).toEqual({ desde: "2026-11-16", hasta: "2026-11-22" });
    expect(rangoResumen("ultimos-7", "2026-11-25")).toEqual({ desde: "2026-11-19", hasta: "2026-11-25" });
  });
});
