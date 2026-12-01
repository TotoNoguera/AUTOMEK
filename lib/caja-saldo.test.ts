import { describe, expect, it } from "vitest";
import { libroDeCaja, type CierreConSaldo, type CierreNuevo, type MovimientoSaldo } from "./caja-saldo";

const at = (dia: string, hora = "12:00") => new Date(`${dia}T${hora}:00-03:00`);
const cierre = (dia: string, saldoFinal: number, hora = "20:00"): CierreConSaldo => ({
  fecha: new Date(`${dia}T00:00:00.000Z`),
  fechaDesde: null,
  closedAt: at(dia, hora),
  saldoFinal,
});
const mov = (id: string, dia: string, tipo: "INGRESO" | "EGRESO", monto: number, extra: Partial<MovimientoSaldo> = {}): MovimientoSaldo => ({
  id,
  tipo,
  monto,
  fecha: at(dia),
  closeId: null,
  reversalOfId: null,
  ...extra,
});
const libro = (movimientos: MovimientoSaldo[], anteriores: CierreConSaldo[] = [], nuevos: CierreNuevo[] = [], fijado: Date | null = null) =>
  libroDeCaja({ anteriores, fijado, nuevos, movimientos });

// Dos cierres de un día y un día intermedio que nunca se cerró
const anteriores = [cierre("2026-10-09", 700), cierre("2026-10-28", 1000)];
const base = [
  mov("a", "2026-10-09", "INGRESO", 700),
  mov("huerfano-ingreso", "2026-10-19", "INGRESO", 5000),
  mov("huerfano-egreso", "2026-10-19", "EGRESO", 700),
  mov("b", "2026-10-28", "INGRESO", 300),
];

describe("saldo de Caja", () => {
  it("parte del último cierre anterior y no suma los movimientos sin cierre anterior", () => {
    const l = libro(base, anteriores);
    expect(l.saldoActual).toBe(1000);
    expect(l.sinCierreAnterior).toEqual({ cantidad: 2, neto: 4300 });
    expect(l.estados.get("huerfano-egreso")).toEqual({ tipo: "sin-cierre-anterior" });
    expect(l.estados.get("a")).toEqual({ tipo: "cierre-anterior", dia: "2026-10-09" });
    expect(l.enSaldo.has("huerfano-ingreso")).toBe(false);
    expect(l.enSaldo.has("a")).toBe(true);
  });

  it("suma lo posterior al último cierre, esté o no cerrado", () => {
    const l = libro([...base, mov("c", "2026-11-02", "INGRESO", 200, { closeId: "n1" }), mov("d", "2026-11-03", "EGRESO", 50)], anteriores, [
      { id: "n1", numero: 1, anulado: false },
    ]);
    expect(l.saldoActual).toBe(1150);
    expect(l.estados.get("c")).toEqual({ tipo: "cierre", numero: 1 });
    expect(l.estados.get("d")).toEqual({ tipo: "sin-cerrar" });
    expect(l.saldosPorCierre.get("n1")).toEqual({ inicial: 1000, final: 1200 });
    expect(l.periodo).toEqual({ saldoInicial: 1200, saldoFinal: 1150 });
  });

  it("encadena varios cierres del mismo día y no da saldo a un cierre deshecho", () => {
    const l = libro(
      [...base, mov("c", "2026-11-02", "INGRESO", 200, { closeId: "n1" }), mov("d", "2026-11-02", "EGRESO", 80, { closeId: "n2" }), mov("e", "2026-11-02", "INGRESO", 10)],
      anteriores,
      [
        { id: "n2", numero: 2, anulado: false },
        { id: "n1", numero: 1, anulado: false },
        { id: "n3", numero: 3, anulado: true },
      ]
    );
    expect(l.saldosPorCierre.get("n1")).toEqual({ inicial: 1000, final: 1200 });
    expect(l.saldosPorCierre.get("n2")).toEqual({ inicial: 1200, final: 1120 });
    expect(l.saldosPorCierre.has("n3")).toBe(false);
    expect(l.saldoActual).toBe(1130);
  });

  it("anular un movimiento sin cierre anterior no cambia el saldo", () => {
    const l = libro([...base, mov("r", "2026-11-02", "EGRESO", -700, { reversalOfId: "huerfano-egreso" })], anteriores);
    expect(l.saldoActual).toBe(1000);
    expect(l.enSaldo.has("r")).toBe(false);
    expect(l.estados.get("r")).toEqual({ tipo: "sin-cerrar" });
    expect(l.periodo).toEqual({ saldoInicial: 1000, saldoFinal: 1000 });
  });

  it("anular un movimiento que sí está en el saldo lo corrige", () => {
    const l = libro([...base, mov("r", "2026-11-02", "INGRESO", -300, { reversalOfId: "b" })], anteriores);
    expect(l.saldoActual).toBe(700);
  });

  it("un movimiento y su anulación, ambos sin cierre anterior, quedan fuera", () => {
    const l = libro([...base, mov("x", "2026-10-20", "INGRESO", 446), mov("y", "2026-10-20", "INGRESO", -446, { reversalOfId: "x" })], anteriores);
    expect(l.saldoActual).toBe(1000);
    expect(l.sinCierreAnterior).toEqual({ cantidad: 4, neto: 4300 });
  });

  it("con un punto de partida posterior a sus cierres arranca en cero", () => {
    const fijado = at("2026-11-30", "10:00");
    const movimientos = [
      mov("p", "2026-11-26", "INGRESO", 900),
      mov("q", "2026-11-28", "INGRESO", 200000),
      mov("antes-hoy", "2026-11-30", "INGRESO", 5, { fecha: at("2026-11-30", "09:00") }),
      mov("rq", "2026-11-30", "INGRESO", -200000, { reversalOfId: "q", fecha: at("2026-11-30", "09:30") }),
    ];
    const l = libro(movimientos, [cierre("2026-11-28", 200000)], [], fijado);
    expect(l.arrancaEnCero).toBe(true);
    expect(l.saldoActual).toBe(0);
    expect(l.sinCierreAnterior.cantidad).toBe(0);
    expect(l.estados.get("p")).toEqual({ tipo: "antes-de-etapa" });
    expect(l.estados.get("q")).toEqual({ tipo: "cierre-anterior", dia: "2026-11-28" });
    expect(l.delDia("2026-11-30")).toEqual({ saldoInicial: 0, ingresos: 0, egresos: 0, saldoFinal: 0 });
  });

  it("en la nueva etapa, anular algo anterior no mueve el saldo y lo nuevo sí suma", () => {
    const fijado = at("2026-11-30", "10:00");
    const l = libro(
      [
        mov("p", "2026-11-26", "INGRESO", 900),
        mov("n", "2026-12-01", "INGRESO", 40),
        mov("rp", "2026-12-01", "INGRESO", -900, { reversalOfId: "p" }),
      ],
      [],
      [],
      fijado
    );
    expect(l.saldoActual).toBe(40);
  });

  it("sin cierres ni punto de partida suma todo", () => {
    const l = libro([mov("a", "2026-11-01", "INGRESO", 100.1), mov("b", "2026-11-02", "EGRESO", 0.2)]);
    expect(l.saldoActual).toBe(99.9);
    expect(l.arrancaEnCero).toBe(false);
  });

  it("las tarjetas del día usan solo lo que está en el saldo, aunque el día ya esté cerrado", () => {
    const hoyCerrado = [cierre("2026-11-30", 1300, "18:00")];
    const l = libro([mov("a", "2026-11-30", "INGRESO", 300, { fecha: at("2026-11-30", "09:00") })], hoyCerrado);
    expect(l.delDia("2026-11-30")).toEqual({ saldoInicial: 1000, ingresos: 300, egresos: 0, saldoFinal: 1300 });
    expect(l.delDia("2026-12-01")).toEqual({ saldoInicial: 1300, ingresos: 0, egresos: 0, saldoFinal: 1300 });
  });
});
