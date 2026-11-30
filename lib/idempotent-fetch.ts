// Envío de operaciones que no deben duplicarse (navegador).
//
// Cada operación recibe una clave (Idempotency-Key) que se guarda en el navegador ANTES de enviarla y solo se libera
// cuando hay un resultado definitivo: éxito (el servidor guardó la operación o devolvió la ya guardada) o 422 (esa
// clave ya pertenece a otra operación).
//
// Ninguna otra respuesta dice cómo terminó un envío anterior que todavía puede estar en proceso: un 401 por sesión
// cerrada, un 429 de la plataforma, un rechazo o un error del servidor. Conservar la clave no tiene riesgo, porque el
// servidor solo registra claves de operaciones confirmadas: si no se guardó nada, el siguiente envío se ejecuta
// normalmente; si se guardó, devuelve su resultado. Así se recupera sin duplicar, también después de recargar la
// página o de volver a iniciar sesión.

export interface PendingStore {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

interface Deps {
  fetch?: typeof fetch;
  store?: PendingStore;
  now?: () => number;
  newKey?: () => string;
}

const STORAGE_KEY = "automek:operaciones-pendientes";
const TTL_MS = 24 * 60 * 60 * 1000;
const KEY_REUSED_STATUS = 422;

export const UNCERTAIN_MESSAGE =
  "No pudimos confirmar si se guardó. Revisá tu conexión y volvé a tocar el botón con los mismos datos: no se va a duplicar.";
export const REPLAYED_MESSAGE = "Esta operación ya había quedado registrada: no se duplicó.";

type Pending = Record<string, { key: string; at: number }>;

// Respaldo si el navegador no permite guardar datos (modo privado, almacenamiento bloqueado)
let memory: Pending = {};

function browserStore(): PendingStore {
  return window.localStorage;
}

function read(store: () => PendingStore): Pending {
  try {
    const saved = JSON.parse(store().getItem(STORAGE_KEY) ?? "null");
    return { ...memory, ...(saved ?? {}) };
  } catch {
    return { ...memory };
  }
}

function write(store: () => PendingStore, pending: Pending) {
  memory = pending;
  try {
    store().setItem(STORAGE_KEY, JSON.stringify(pending));
  } catch {
    // queda en memoria mientras la página siga abierta
  }
}

function stable(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stable).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}:${stable(v)}`)
      .join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

function randomKey(): string {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`;
}

/** POST que se puede reintentar sin duplicar. Lanza si no hubo respuesta. */
export async function sendOnce(url: string, body: unknown, deps: Deps = {}): Promise<Response> {
  const store = () => deps.store ?? browserStore();
  const now = deps.now ?? Date.now;
  const operation = `${url} ${stable(body)}`;

  const pending = read(store);
  for (const [name, entry] of Object.entries(pending)) if (now() - entry.at > TTL_MS) delete pending[name];
  const entry = pending[operation] ?? { key: (deps.newKey ?? randomKey)(), at: now() };
  pending[operation] = entry;
  write(store, pending);

  const response = await (deps.fetch ?? fetch)(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", "Idempotency-Key": entry.key },
    body: JSON.stringify(body),
  });
  if (response.ok || response.status === KEY_REUSED_STATUS) {
    const current = read(store);
    delete current[operation];
    write(store, current);
  }
  return response;
}

export const wasReplayed = (response: Response) => response.headers.get("idempotent-replayed") === "true";
