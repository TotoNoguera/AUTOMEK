// Regresión (reproducida en QA): con una operación todavía pendiente, un 401 (sesión cerrada) o un 429 sobre el
// reintento hacía que el navegador descartara la clave; después de volver a entrar o esperar, el mismo envío salía con
// una clave nueva y el dinero se cargaba dos veces. La clave solo se libera con un resultado definitivo.
import { describe, expect, it } from "vitest";
import { sendOnce, type PendingStore } from "./idempotent-fetch";

function setup(statuses: number[]) {
  const data = new Map<string, string>();
  const store: PendingStore = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  const keys: string[] = [];
  let n = 0;
  const fetchFn = (async (_url: string, init: RequestInit) => {
    keys.push((init.headers as Record<string, string>)["Idempotency-Key"]);
    return new Response("{}", { status: statuses.shift() ?? 201 });
  }) as unknown as typeof fetch;
  const send = (url = "/api/cash-movements/egreso", body: unknown = { categoria: "GASTO_OTROS", monto: 1500 }) =>
    sendOnce(url, body, { fetch: fetchFn, store, newKey: () => `clave-${++n}-xxxxxxxx` });
  return { send, keys };
}

describe("una respuesta que no confirma la operación nunca libera la clave", () => {
  const cases: Array<[number, string]> = [
    [401, "sesión vencida o cerrada en otra pestaña"],
    [429, "límite de la plataforma"],
    [403, "permiso o filtro intermedio"],
    [408, "tiempo de espera agotado"],
    [409, "rechazo o conflicto"],
    [400, "rechazo de validación"],
    [404, "recurso no encontrado"],
    [500, "error del servidor"],
    [503, "resultado sin confirmar"],
    [504, "tiempo agotado en la plataforma"],
  ];
  for (const [status, why] of cases) {
    it(`${status} (${why}): el reintento usa la misma clave`, async () => {
      const t = setup([status]);
      await t.send();
      await t.send();
      expect(t.keys[1]).toBe(t.keys[0]);
    });
  }
});

describe("resultados definitivos", () => {
  for (const status of [200, 201]) {
    it(`${status}: se libera y la próxima operación igual es nueva`, async () => {
      const t = setup([status]);
      await t.send();
      await t.send();
      expect(t.keys[1]).not.toBe(t.keys[0]);
    });
  }
  it("422 (la clave ya pertenece a otra operación): se libera para no dejar al usuario trabado", async () => {
    const t = setup([422]);
    await t.send();
    await t.send();
    expect(t.keys[1]).not.toBe(t.keys[0]);
  });
  it("pendiente → 401 → ingreso → resultado recuperado: una sola clave hasta la confirmación", async () => {
    const t = setup([503, 401, 201]);
    await t.send();
    await t.send();
    await t.send();
    expect(new Set(t.keys).size).toBe(1);
    await t.send();
    expect(new Set(t.keys).size).toBe(2);
  });
  it("conservar la clave de un rechazo no afecta a una operación con otro contenido", async () => {
    const t = setup([409]);
    await t.send();
    await t.send("/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 1600 });
    expect(t.keys[1]).not.toBe(t.keys[0]);
  });
});
