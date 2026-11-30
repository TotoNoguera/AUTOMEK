import { describe, expect, it } from "vitest";
import { formatMoneyInput, moneyValue, parseMoney, round2 } from "./money";
import {
  CashMovementEgresoSchema,
  CashMovementIngresoSchema,
  ClientCreditPaymentSchema,
  CostSchema,
  GoalSchema,
  QuoteItemSchema,
  ScheduleDepositSchema,
} from "./validations";

describe("importes en formato argentino", () => {
  it("el punto separa miles y la coma, centavos", () => {
    const cases: Array<[string, number]> = [
      ["110.000", 110000], ["200.000", 200000], ["2.000", 2000], ["200300", 200300], ["200.300", 200300],
      ["1500,50", 1500.5], ["1.500,50", 1500.5], ["1500,5", 1500.5], ["335.000", 335000], ["150.000", 150000],
      ["20.000", 20000], ["1.234.567", 1234567], ["1.234.567,89", 1234567.89], ["1.000.000.000", 1_000_000_000],
      ["110", 110], ["0", 0], ["0,5", 0.5], ["0,01", 0.01], [" $ 110.000 ", 110000], ["000150", 150],
    ];
    for (const [text, expected] of cases) expect(parseMoney(text), text).toBe(expected);
  });

  it("rechaza lo ambiguo o inválido en vez de adivinar", () => {
    const invalid = ["1500.50", "110.00", "0.500", "1.5", "110,000", "1,000.50", "1.00.000", "11.0000", "-5", "+5", "1e5", "abc", "110.000 pesos", "1,234", ",5", "5,", ".000", "110..000", "1 000"];
    for (const text of invalid) expect(parseMoney(text), text).toBeNull();
  });

  it("vacío es sin dato y no rompe los totales en pantalla", () => {
    expect(parseMoney("  ")).toBeUndefined();
    expect(moneyValue("")).toBe(0);
    expect(moneyValue("1500.50")).toBe(0);
  });

  it("muestra con separadores y vuelve a leerse exactamente igual", () => {
    const shown: Array<[number, string]> = [[110000, "110.000"], [200000, "200.000"], [2000, "2.000"], [200300, "200.300"], [1500.5, "1.500,50"], [0, "0"], [999, "999"], [1234567.89, "1.234.567,89"], [0.1 + 0.2, "0,30"]];
    for (const [value, text] of shown) expect(formatMoneyInput(value), String(value)).toBe(text);
    expect(formatMoneyInput(null)).toBe("");
    for (let cents = 0; cents < 5_000_000; cents += 997) {
      const value = round2(cents / 100);
      expect(parseMoney(formatMoneyInput(value))).toBe(value);
    }
  });
});

describe("validación de importes en el servidor", () => {
  const ID = "cmu7a30ld0001i604fl83lkr6";
  const schemas = {
    ingreso: (v: unknown) => CashMovementIngresoSchema.safeParse({ methodId: ID, monto: v }),
    egreso: (v: unknown) => CashMovementEgresoSchema.safeParse({ categoria: "GASTO_OTROS", monto: v }),
    sena: (v: unknown) => ScheduleDepositSchema.safeParse({ methodId: ID, monto: v }),
    cuentaCorriente: (v: unknown) => ClientCreditPaymentSchema.safeParse({ monto: v }),
    costo: (v: unknown) => CostSchema.safeParse({ tipo: "FIJO", categoria: "A", descripcion: "B", monto: v, mes: 1, anio: 2026 }),
  };

  for (const [name, validate] of Object.entries(schemas)) {
    it(`${name}: guarda el importe completo desde número o texto argentino`, () => {
      for (const [input, expected] of [[110000, 110000], ["110.000", 110000], ["200.000", 200000], ["2.000", 2000], ["1500,50", 1500.5], [1500.5, 1500.5]] as const) {
        const r = validate(input);
        expect(r.success && (r.data as { monto: number }).monto, String(input)).toBe(expected);
      }
    });
    it(`${name}: rechaza ambiguos, negativos, cero y vacíos`, () => {
      for (const input of ["1500.50", "110,000", "-5", -5, 0, "0", "", "abc", 10.123, undefined, null, true]) {
        expect(validate(input).success, JSON.stringify(input)).toBe(false);
      }
    });
  }

  it("precios de ítems y objetivo de ingresos", () => {
    const item = QuoteItemSchema.safeParse({ descripcion: "Kit", cantidad: 2, precioUnitario: "230.000" });
    expect(item.success && item.data.precioUnitario).toBe(230000);
    const goal = GoalSchema.safeParse({ tipo: "INGRESO_MENSUAL", objetivo: "5.000.000", mes: 1, anio: 2026 });
    expect(goal.success && goal.data.objetivo).toBe(5000000);
  });
});
