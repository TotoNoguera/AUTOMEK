import { describe, expect, it, vi } from "vitest";
import { createRequire } from "node:module";
import { excessWorsens } from "./order-rules";
import { sendOnce, type PendingStore } from "./idempotent-fetch";
import { summarizeCashExpenses } from "./profit-report";
import { plateMatches } from "./text";

describe("regla del total de una orden contra lo cobrado", () => {
  it("no permite dejar el total por debajo de lo cobrado", () => {
    expect(excessWorsens({ paid: 50000, previousTotal: 50000, newTotal: 20000 })).toBe(true);
    expect(excessWorsens({ paid: 30000, previousTotal: 100000, newTotal: 29999.99 })).toBe(true);
  });
  it("permite subir, igualar lo cobrado y editar sin dinero", () => {
    expect(excessWorsens({ paid: 50000, previousTotal: 55000, newTotal: 50000 })).toBe(false);
    expect(excessWorsens({ paid: 0, previousTotal: 100, newTotal: 1 })).toBe(false);
    expect(excessWorsens({ paid: 0.3, previousTotal: 1, newTotal: 0.1 + 0.2 })).toBe(false);
  });
  it("si ya había un sobrante (seña mayor al total) no deja agrandarlo, pero sí mantenerlo o reducirlo", () => {
    expect(excessWorsens({ paid: 20000, previousTotal: 15000, newTotal: 15000 })).toBe(false);
    expect(excessWorsens({ paid: 20000, previousTotal: 15000, newTotal: 18000 })).toBe(false);
    expect(excessWorsens({ paid: 20000, previousTotal: 15000, newTotal: 14000 })).toBe(true);
  });
});

describe("envío que no se duplica (navegador)", () => {
  function setup() {
    const data = new Map<string, string>();
    const store: PendingStore = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
    let n = 0;
    let clock = 1_000_000;
    const keys: string[] = [];
    const behaviour: Array<"ok" | "red" | "500" | "409"> = [];
    const fetchFn = vi.fn(async (_url: string, init: RequestInit) => {
      keys.push((init.headers as Record<string, string>)["Idempotency-Key"]);
      const next = behaviour.shift() ?? "ok";
      if (next === "red") throw new TypeError("Failed to fetch");
      return new Response("{}", { status: next === "ok" ? 201 : Number(next) });
    });
    const deps = { fetch: fetchFn as unknown as typeof fetch, store, now: () => clock, newKey: () => `clave-${++n}-xxxxxxxx` };
    return { deps, keys, behaviour, tick: (ms: number) => (clock += ms) };
  }
  const body = { categoria: "GASTO_OTROS", monto: 2222 };

  it("si se pierde la respuesta, el reintento usa la misma clave, también después de recargar", async () => {
    const t = setup();
    t.behaviour.push("red");
    await expect(sendOnce("/api/x", body, t.deps)).rejects.toThrow();
    // "Recargar": no queda nada en memoria, solo lo guardado en el navegador
    await sendOnce("/api/x", { monto: 2222, categoria: "GASTO_OTROS" }, { ...t.deps });
    expect(t.keys).toEqual(["clave-1-xxxxxxxx", "clave-1-xxxxxxxx"]);
  });
  it("un error del servidor (5xx) también conserva la clave", async () => {
    const t = setup();
    t.behaviour.push("500");
    await sendOnce("/api/x", body, t.deps);
    await sendOnce("/api/x", body, t.deps);
    expect(new Set(t.keys).size).toBe(1);
  });
  // RC1: antes un rechazo también liberaba la clave. Se reprodujo en QA que un 401 sobre el reintento de una operación
  // pendiente duplicaba el movimiento, así que ahora solo un éxito la libera (ver idempotent-fetch.test.ts).
  it("después de un éxito la próxima operación igual es nueva; un rechazo no libera la clave", async () => {
    const t = setup();
    t.behaviour.push("ok", "409");
    await sendOnce("/api/x", body, t.deps);
    await sendOnce("/api/x", body, t.deps);
    await sendOnce("/api/x", body, t.deps);
    expect(t.keys[1]).not.toBe(t.keys[0]);
    expect(t.keys[2]).toBe(t.keys[1]);
  });
  it("datos u operación distintos usan otra clave; lo pendiente vence a las 24 horas", async () => {
    const t = setup();
    t.behaviour.push("red", "red", "red", "red");
    for (const [url, b] of [["/api/x", body], ["/api/x", { ...body, monto: 1 }], ["/api/y", body]] as const) await expect(sendOnce(url, b, t.deps)).rejects.toThrow();
    t.tick(25 * 60 * 60 * 1000);
    await expect(sendOnce("/api/x", body, t.deps)).rejects.toThrow();
    expect(new Set(t.keys).size).toBe(4);
  });
  it("funciona aunque el navegador no permita guardar datos", async () => {
    const t = setup();
    const broken: PendingStore = { getItem: () => { throw new Error("bloqueado"); }, setItem: () => { throw new Error("bloqueado"); } };
    t.behaviour.push("red");
    await expect(sendOnce("/api/z", body, { ...t.deps, store: broken })).rejects.toThrow();
    await sendOnce("/api/z", body, { ...t.deps, store: broken });
    expect(new Set(t.keys).size).toBe(1);
  });
});

describe("egresos de Caja agrupados para el reporte", () => {
  it("agrupa por tipo y una anulación resta del mismo grupo que el original", () => {
    const rows = [
      { categoria: "COMPRA_REPUESTOS", monto: 120000 },
      { categoria: "COMPRA_MATERIALES", monto: 5000 },
      { categoria: "GASTO_SUELDOS", monto: 80000 },
      { categoria: "GASTO_IMPUESTOS", monto: 10000 },
      { categoria: "GASTO_OTROS", monto: 7000 },
      { categoria: "GASTO_ALQUILER", monto: 500 },
      { categoria: "REVERSION", monto: -500, reversalOf: { categoria: "GASTO_ALQUILER" } },
    ];
    expect(summarizeCashExpenses(rows)).toEqual({
      total: 222000,
      grupos: { compras: 125000, gastos: 90000, sinClasificar: 7000 },
      categorias: { COMPRA_REPUESTOS: 120000, COMPRA_MATERIALES: 5000, GASTO_SUELDOS: 80000, GASTO_IMPUESTOS: 10000, GASTO_OTROS: 7000, GASTO_ALQUILER: 0 },
    });
  });
});

describe("búsqueda de patentes", () => {
  it("ignora espacios, guiones y mayúsculas sin borrar la letra S", () => {
    for (const q of ["AS456TS", "as456ts", "AS 456 TS", "as-456-ts", "456ts", "as4", "s456"]) expect(plateMatches("AS456TS", q), q).toBe(true);
    for (const q of ["A456T", "zz", "AS457", "---"]) expect(plateMatches("AS456TS", q), q).toBe(false);
  });
});

describe("contraste de los textos secundarios", () => {
  const tailwind = createRequire(import.meta.url)("../tailwind.config.js");
  const { colors } = tailwind.theme.extend;
  const textColors = { ...colors.carbon, ...(tailwind.theme.extend.textColor?.carbon ?? {}) };
  const luminance = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  const ratio = (a: string, b: string) => (Math.max(luminance(a), luminance(b)) + 0.05) / (Math.min(luminance(a), luminance(b)) + 0.05);

  it("los grises usados como texto llegan a 4,5:1 sobre los fondos de la app", () => {
    for (const shade of ["100", "200", "300", "400", "500"]) {
      for (const background of ["950", "900", "850", "800"]) {
        expect(ratio(textColors[shade], colors.carbon[background]), `text-carbon-${shade} sobre ${background}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});
