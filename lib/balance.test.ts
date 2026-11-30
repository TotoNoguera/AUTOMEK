import { describe, expect, it } from "vitest";
import { daySummary, lastCloseBefore, omittedDays, openPeriod, type BalanceClose, type BalanceMovement } from "./balance";

/** Movimiento a una hora argentina (UTC-3) */
const mov = (day: string, monto: number, tipo: "INGRESO" | "EGRESO" = "INGRESO", hora = "12:00"): BalanceMovement => ({
  tipo,
  monto,
  fecha: new Date(`${day}T${hora}:00-03:00`),
});
const date = (day: string) => new Date(`${day}T00:00:00.000Z`);

/** Cierra el período abierto igual que la API y devuelve el cierre guardado */
function close(closes: BalanceClose[], movements: BalanceMovement[], day: string) {
  const p = openPeriod(lastCloseBefore(closes, day), movements, day);
  const saved = { fecha: date(day), fechaDesde: date(p.desde), saldoFinal: p.saldoFinal };
  closes.push(saved);
  return { ...p, saved };
}
const saldo = (closes: BalanceClose[], movements: BalanceMovement[], day: string) =>
  daySummary(lastCloseBefore(closes, day), movements, day);

describe("saldo acumulado sin cierres", () => {
  const movs = [mov("2026-11-30", 335000), mov("2026-11-30", 20000, "EGRESO"), mov("2026-12-01", 150000), mov("2026-12-02", 20000, "EGRESO")];

  it("cambiar de día no hace desaparecer importes", () => {
    expect(saldo([], movs, "2026-11-30")).toEqual({ saldoInicial: 0, ingresos: 335000, egresos: 20000, saldoFinal: 315000 });
    expect(saldo([], movs, "2026-12-01")).toEqual({ saldoInicial: 315000, ingresos: 150000, egresos: 0, saldoFinal: 465000 });
    expect(saldo([], movs, "2026-12-03")).toEqual({ saldoInicial: 445000, ingresos: 0, egresos: 0, saldoFinal: 445000 });
  });

  it("el día se corta a la medianoche argentina, no en UTC", () => {
    const night = [mov("2026-11-30", 100, "INGRESO", "23:59"), mov("2026-12-01", 5, "INGRESO", "00:00")];
    expect(saldo([], night, "2026-12-01")).toMatchObject({ saldoInicial: 100, ingresos: 5, saldoFinal: 105 });
  });

  it("las anulaciones (monto negativo) restan y los centavos no se desvían", () => {
    const list = [mov("2026-11-30", 0.1), mov("2026-11-30", 0.2), mov("2026-12-01", 500), mov("2026-12-01", -500)];
    expect(saldo([], list, "2026-12-02").saldoFinal).toBe(0.3);
  });
});

describe("cierres diarios, semanales y con días saltados", () => {
  it("cierre diario consecutivo: arrastra el saldo", () => {
    const movs = [mov("2026-11-30", 1000), mov("2026-12-01", 500), mov("2026-12-01", 200, "EGRESO"), mov("2026-12-02", 50)];
    const closes: BalanceClose[] = [];
    expect(close(closes, movs, "2026-11-30")).toMatchObject({ desde: "2026-11-30", saldoInicial: 0, saldoFinal: 1000 });
    expect(close(closes, movs, "2026-12-01")).toMatchObject({ desde: "2026-12-01", saldoInicial: 1000, ingresos: 500, egresos: 200, saldoFinal: 1300 });
    expect(saldo(closes, movs, "2026-12-02")).toMatchObject({ saldoInicial: 1300, ingresos: 50, saldoFinal: 1350 });
    expect(omittedDays(movs, closes)).toEqual([]);
  });

  it("cierre semanal: un solo cierre incluye de lunes a viernes y no vuelve a contarlos", () => {
    const week = ["2026-11-30", "2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04"];
    const movs = week.map((d, i) => mov(d, 1000 * (i + 1)));
    const closes: BalanceClose[] = [{ fecha: date("2026-11-28"), saldoFinal: 200000 }];
    for (const [i, d] of week.entries()) {
      expect(saldo(closes, movs, d).saldoFinal, d).toBe(200000 + (1000 * (i + 1) * (i + 2)) / 2);
    }
    expect(close(closes, movs, "2026-12-04")).toMatchObject({ desde: "2026-11-29", hasta: "2026-12-04", dias: 5, saldoInicial: 200000, ingresos: 15000, saldoFinal: 215000 });
    const next = [...movs, mov("2026-12-05", 7), mov("2026-12-07", 3)];
    expect(close(closes, next, "2026-12-11")).toMatchObject({ desde: "2026-12-05", dias: 2, saldoInicial: 215000, ingresos: 10, saldoFinal: 215010 });
    expect(omittedDays(next, closes.slice(1))).toEqual([]);
  });

  it("varios días sin cierre entre dos cierres: ninguno queda afuera", () => {
    const movs = [mov("2026-12-01", 100), mov("2026-12-02", 200), mov("2026-12-03", 300), mov("2026-12-04", 50, "EGRESO"), mov("2026-12-05", 400)];
    const closes: BalanceClose[] = [];
    close(closes, movs, "2026-12-01");
    expect(close(closes, movs, "2026-12-05")).toMatchObject({ desde: "2026-12-02", dias: 4, saldoInicial: 100, ingresos: 900, egresos: 50, saldoFinal: 950 });
    const real = movs.reduce((s, m) => s + (m.tipo === "INGRESO" ? m.monto : -m.monto), 0);
    expect(saldo(closes, movs, "2026-12-06").saldoFinal).toBe(real);
  });

  it("movimientos posteriores al cierre se suman al saldo cerrado", () => {
    const movs = [mov("2026-12-01", 100)];
    const closes: BalanceClose[] = [];
    close(closes, movs, "2026-12-01");
    movs.push(mov("2026-12-02", 40), mov("2026-12-04", 2, "EGRESO"));
    expect(saldo(closes, movs, "2026-12-10")).toMatchObject({ saldoInicial: 138, saldoFinal: 138 });
  });
});

describe("cuándo un cierre es de un día y cuándo de un período", () => {
  const closes: BalanceClose[] = [{ fecha: date("2026-11-28"), saldoFinal: 100 }];

  it("un día sin actividad en el medio (domingo) sigue siendo el cierre de un día", () => {
    const p = openPeriod(lastCloseBefore(closes, "2026-11-30"), [mov("2026-11-30", 5)], "2026-11-30");
    expect(p).toMatchObject({ desde: "2026-11-29", hasta: "2026-11-30", dias: 1, incluyeDiasAnteriores: false, saldoFinal: 105 });
  });

  it("con movimientos de un día anterior sin cerrar, es un período", () => {
    const p = openPeriod(lastCloseBefore(closes, "2026-11-30"), [mov("2026-11-29", 7), mov("2026-11-30", 5)], "2026-11-30");
    expect(p).toMatchObject({ dias: 2, incluyeDiasAnteriores: true, saldoFinal: 112 });
  });

  it("cerrar hoy sin movimientos hoy, con pendientes de ayer, también es un período", () => {
    const p = openPeriod(lastCloseBefore(closes, "2026-11-30"), [mov("2026-11-29", 7)], "2026-11-30");
    expect(p).toMatchObject({ dias: 1, incluyeDiasAnteriores: true });
  });
});

describe("compatibilidad con cierres anteriores (un solo día)", () => {
  // Mismo patrón que había en producción: cierres de un día que salteaban los días sin cierre
  const movs = [mov("2026-10-01", 1000), mov("2026-10-02", 700), mov("2026-10-03", 50), mov("2026-10-05", 25)];
  const legacy: BalanceClose[] = [{ fecha: date("2026-10-01"), saldoFinal: 1000 }, { fecha: date("2026-10-03"), saldoFinal: 1050 }];

  it("el saldo que se veía no cambia solo: parte del último cierre guardado", () => {
    expect(saldo(legacy, movs, "2026-10-06")).toMatchObject({ saldoInicial: 1075, saldoFinal: 1075 });
  });

  it("los días omitidos quedan identificados para que alguien los confirme", () => {
    expect(omittedDays(movs, legacy)).toEqual([{ dia: "2026-10-02", movimientos: 1, neto: 700 }]);
  });

  it("un cierre nuevo continúa desde el anterior sin duplicar ni perder nada posterior", () => {
    const closes = [...legacy];
    expect(close(closes, movs, "2026-10-05")).toMatchObject({ desde: "2026-10-04", saldoInicial: 1050, ingresos: 25, saldoFinal: 1075 });
    expect(omittedDays(movs, closes)).toHaveLength(1);
  });

  it("respeta un saldo de apertura cargado en el primer cierre", () => {
    const opened = [{ fecha: date("2026-10-05"), saldoFinal: 400100 }];
    expect(saldo(opened, [mov("2026-10-05", 100), mov("2026-10-06", 5)], "2026-10-07").saldoFinal).toBe(400105);
  });
});
