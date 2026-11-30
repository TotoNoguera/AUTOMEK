// Regresión: una operación que todavía puede estar pendiente nunca debe hacer que el navegador descarte su clave.
// El navegador da por definitiva toda respuesta menor a 500; por eso un "no sé cómo terminó" del servidor tiene que
// ser 5xx. Reproducido en QA: un segundo envío que no consiguió conexión (P2028) recibía 409, se descartaba la clave,
// el original terminaba guardándose y el siguiente toque cargaba el importe por segunda vez.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { BusinessError } from "./cash";
import { serviceErrorResponse } from "./api";
import { sendOnce, type PendingStore } from "./idempotent-fetch";

const fake = vi.hoisted(() => ({
  rows: new Map<string, { requestHash: string; status: number; response: string }>(),
  failures: [] as unknown[],
}));

vi.mock("./db", () => ({
  db: {
    idempotencyKey: {
      findUnique: async ({ where }: { where: { tallerId_key: { tallerId: string; key: string } } }) => fake.rows.get(`${where.tallerId_key.tallerId}:${where.tallerId_key.key}`) ?? null,
    },
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => {
      const failure = fake.failures.shift();
      if (failure) throw failure;
      return work({ idempotencyKey: { create: async () => undefined, update: async () => undefined } });
    },
  },
}));

const { runIdempotent } = await import("./idempotency");

const URL_INGRESO = "http://qa.test/api/cash-movements/ingreso";
const body = { methodId: "m1", monto: 1000 };
const prismaError = (code: string) => Object.assign(new Error(`Prisma ${code}`), { code });
const request = (key?: string) => new Request(URL_INGRESO, { method: "POST", headers: key ? { "Idempotency-Key": key } : {} });
const run = (key: string | undefined, work: () => Promise<unknown> = async () => ({ id: "mov" })) =>
  runIdempotent({ request: request(key), tallerId: "t1", body, status: 201 }, work);

/** Igual que las rutas de Caja y servicios: traducen lo que `runIdempotent` deja escapar. */
async function route(key: string | undefined) {
  try {
    return await run(key);
  } catch (error) {
    return serviceErrorResponse(error) ?? new Response("{}", { status: 500 });
  }
}

beforeEach(() => {
  fake.rows.clear();
  fake.failures.length = 0;
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("resultado desconocido de una operación con clave", () => {
  for (const code of ["P2028", "P2034", "P2024"]) {
    it(`${code} sin operación confirmada responde 503, no un rechazo definitivo`, async () => {
      fake.failures.push(prismaError(code));
      const response = await route("clave-pendiente-1");
      expect(response.status).toBe(503);
      expect((await response.json()).error).toMatch(/no se va a duplicar/);
    });
  }

  it("el navegador conserva la clave y el siguiente toque la reutiliza", async () => {
    const data = new Map<string, string>();
    const store: PendingStore = { getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
    const sent: string[] = [];
    let n = 0;
    const server = (async (_url: string, init: RequestInit) => {
      const key = (init.headers as Record<string, string>)["Idempotency-Key"];
      sent.push(key);
      return route(key);
    }) as unknown as typeof fetch;
    const deps = { fetch: server, store, newKey: () => `clave-navegador-${++n}` };

    fake.failures.push(prismaError("P2028")); // el original sigue en proceso y este envío no consigue conexión
    await sendOnce("/api/cash-movements/ingreso", body, deps);
    await sendOnce("/api/cash-movements/ingreso", body, deps);
    expect(sent).toEqual(["clave-navegador-1", "clave-navegador-1"]);
  });

  it("si el original ya se confirmó, devuelve su respuesta guardada", async () => {
    const { createHash } = await import("node:crypto");
    const requestHash = createHash("sha256").update(`/api/cash-movements/ingreso\n{"methodId":"m1","monto":1000}`).digest("hex");
    fake.failures.push(prismaError("P2028"));
    const first = run("clave-confirmada-1");
    fake.rows.set("t1:clave-confirmada-1", { requestHash, status: 201, response: '{"id":"original"}' });
    const response = await first;
    expect(response.status).toBe(201);
    expect(response.headers.get("idempotent-replayed")).toBe("true");
  });
});

describe("lo que no cambia", () => {
  it("un rechazo del negocio sigue siendo definitivo", async () => {
    await expect(run("clave-negocio-01", async () => { throw new BusinessError("Caja cerrada", 409); })).rejects.toMatchObject({ status: 409 });
  });
  it("un error desconocido se propaga: no se oculta", async () => {
    fake.failures.push(prismaError("P2003"));
    await expect(run("clave-otra-0001")).rejects.toMatchObject({ code: "P2003" });
  });
  it("sin clave (pantallas abiertas de antes) responde como hasta ahora", async () => {
    fake.failures.push(prismaError("P2028"));
    expect((await route(undefined)).status).toBe(409);
  });
});
