import { describe, expect, it } from "vitest";
import { KM_ERROR, MAX_KM, formatKm, parseKm } from "./km";
import { ScheduleToWorkOrderSchema, VehicleSchema, WorkOrderSchema } from "./validations";

const ID = "cmu7a30ld0001i604fl83lkr6";
const vehicle = { clientId: ID, patente: "AB123CD", marca: "Ford", modelo: "Focus", anio: 2019 };
const items = [{ descripcion: "Service", cantidad: 1, precioUnitario: 1000 }];
const order = { clientId: ID, vehicleId: ID, motivoIngreso: "Service", items };

/** Texto o número → lo que quedaría guardado desde cada una de las tres validaciones que reciben kilometraje. */
const schemas = {
  vehiculo: (km: unknown) => {
    const r = VehicleSchema.safeParse({ ...vehicle, kilometraje: km });
    return r.success ? { ok: true, km: r.data.kilometraje } : { ok: false, msg: r.error.errors[0].message };
  },
  ordenIngreso: (km: unknown) => {
    const r = WorkOrderSchema.safeParse({ ...order, kmIngreso: km });
    return r.success ? { ok: true, km: r.data.kmIngreso } : { ok: false, msg: r.error.errors[0].message };
  },
  ordenEgreso: (km: unknown) => {
    const r = WorkOrderSchema.safeParse({ ...order, kmEgreso: km });
    return r.success ? { ok: true, km: r.data.kmEgreso } : { ok: false, msg: r.error.errors[0].message };
  },
  turnoAOrden: (km: unknown) => {
    const r = ScheduleToWorkOrderSchema.safeParse({ motivoIngreso: "Service", items, kmIngreso: km });
    return r.success ? { ok: true, km: r.data.kmIngreso } : { ok: false, msg: r.error.errors[0].message };
  },
};

describe("kilometraje en formato argentino", () => {
  it("el punto es separador de miles: no se pierden cifras", () => {
    expect(parseKm("102.600")).toBe(102600);
    expect(parseKm("102600")).toBe(102600);
    expect(parseKm("85.000")).toBe(85000);
    expect(parseKm("150.250")).toBe(150250);
    expect(parseKm("999.999")).toBe(MAX_KM);
    expect(parseKm("999999")).toBe(MAX_KM);
    expect(parseKm("1.000")).toBe(1000);
    expect(parseKm(" 102.600 ")).toBe(102600);
    expect(parseKm("0")).toBe(0);
    expect(parseKm("102")).toBe(102);
  });

  it("vacío significa sin dato", () => {
    expect(parseKm("")).toBeUndefined();
    expect(parseKm("   ")).toBeUndefined();
  });

  it("rechaza letras, negativos, decimales, separadores mal puestos y más de 6 cifras", () => {
    const invalid = ["abc", "102km", "102.600 km", "-5", "-102.600", "+5", "1e5", "102,600", "102,5", "102.6", "102.60", "10.2600", "1026.00", "0.500", "102..600", "102.600,5", "1.000.000", "1000000", "102 600", ".600", "600."];
    for (const text of invalid) expect(parseKm(text), text).toBeNull();
  });

  it("muestra con separador de miles", () => {
    expect(formatKm(102600)).toBe("102.600");
    expect(formatKm(85000)).toBe("85.000");
    expect(formatKm(999999)).toBe("999.999");
    expect(formatKm(1000)).toBe("1.000");
    expect(formatKm(999)).toBe("999");
    expect(formatKm(0)).toBe("0");
    expect(formatKm(null)).toBe("-");
    expect(formatKm(undefined, "")).toBe("");
  });

  it("lo que se muestra al editar vuelve a guardarse igual (también los registros existentes)", () => {
    for (const km of [0, 7, 100, 102, 999, 1000, 53000, 102600, 286578, 999999]) {
      expect(parseKm(formatKm(km))).toBe(km);
    }
    for (let km = 0; km <= MAX_KM; km += 997) expect(parseKm(formatKm(km))).toBe(km);
  });
});

describe("validación del kilometraje en el servidor", () => {
  for (const [name, validate] of Object.entries(schemas)) {
    it(`${name}: acepta el número y el texto con o sin punto, y conserva todas las cifras`, () => {
      for (const input of [102600, "102600", "102.600"]) expect(validate(input), String(input)).toEqual({ ok: true, km: 102600 });
      expect(validate(999999)).toEqual({ ok: true, km: 999999 });
      expect(validate(0)).toEqual({ ok: true, km: 0 });
    });

    it(`${name}: sigue siendo opcional`, () => {
      for (const input of [undefined, "", null]) expect(validate(input).ok, String(input)).toBe(true);
    });

    it(`${name}: rechaza decimales, negativos, letras y más de 6 cifras`, () => {
      for (const input of [102.6, -1, 1_000_000, "102.6", "102,600", "-5", "abc", "1.000.000", true, [102600], {}]) {
        expect(validate(input).ok, JSON.stringify(input)).toBe(false);
      }
      expect(validate("102,600")).toEqual({ ok: false, msg: KM_ERROR });
    });
  }

  it("km de egreso no puede ser menor al de ingreso, comparando enteros completos", () => {
    const r = (kmIngreso: unknown, kmEgreso: unknown) => WorkOrderSchema.safeParse({ ...order, kmIngreso, kmEgreso }).success;
    expect(r("102.600", "102.650")).toBe(true);
    expect(r("99.999", "100.000")).toBe(true);
    expect(r("102.600", "102")).toBe(false);
    // Orden existente con un ingreso que pudo quedar truncado: se puede completar el egreso correcto
    expect(r(102, "102.600")).toBe(true);
  });
});
