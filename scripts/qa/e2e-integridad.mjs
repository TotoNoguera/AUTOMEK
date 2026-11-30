// E2E de integridad (dinero, órdenes y clientes) contra la base de QA. Requiere la app en QA_APP_URL.
// Cubre: total vs. cobrado, repeticiones (Idempotency-Key), vínculos cliente/seña/orden, cuenta corriente, auditoría,
// anulación de órdenes, presupuestos aprobados, búsqueda de patentes, rentabilidad y aislamiento. Crea talleres propios.
import { BASE_URL, createChecker, createPrisma, loginAs, randomHex, round2, target, todayAR } from "./lib/common.mjs";
import { randomUUID } from "node:crypto";

const { check, section, finish } = createChecker();
const db = createPrisma();
const SUF = randomHex(3);
console.log(`[QA] e2e-integridad: endpoint=${target.endpoint}, app=${BASE_URL}`);

async function newTaller(label) {
  const taller = await db.taller.create({ data: { nombre: `QA Integridad ${label} ${SUF}` } });
  const email = `qa-int-${label}-${SUF}@example.invalid`.toLowerCase();
  await db.user.create({ data: { email, name: `QA ${label}`, password: "x", userTallers: { create: { tallerId: taller.id } } } });
  const api = await loginAs(db, email);
  const methods = (await api("GET", "/api/payment-methods")).d;
  return { id: taller.id, api, M: Object.fromEntries(methods.map((m) => [m.tipo, m.id])) };
}
/** Pedido con encabezados propios (Idempotency-Key). Reutiliza la sesión de `t`. */
async function send(t, method, path, body, headers = {}) {
  const r = await t.api(method, path, body, headers);
  return r;
}
const must = (r, status, what) => { if (r.s !== status) throw new Error(`${what}: ${r.s} ${JSON.stringify(r.d)}`); return r.d; };
let n = 0;
const client = async (t, name) => must(await t.api("POST", "/api/clients", { nombre: `${name} ${SUF}${++n}` }), 201, "cliente").id;
const vehicle = async (t, clientId, patente) => must(await t.api("POST", "/api/vehicles", { clientId, patente: patente ?? `I${randomHex(3).toUpperCase()}`, marca: "Ford", modelo: "Ka", anio: 2018 }), 201, "vehículo").id;
const item = (precio, cantidad = 1, extra = {}) => ({ descripcion: `Trabajo ${precio}`, cantidad, precioUnitario: precio, ...extra });
const newOrder = async (t, c, v, items) => must(await t.api("POST", "/api/work-orders", { clientId: c, vehicleId: v, motivoIngreso: "Service", items }), 201, "orden").id;
const getOrder = async (t, id) => (await t.api("GET", `/api/work-orders/${id}`)).d;
const editBody = (o, extra = {}) => ({ clientId: o.client.id, vehicleId: o.vehicle.id, motivoIngreso: o.motivoIngreso, items: o.items.map((i) => ({ descripcion: i.descripcion, cantidad: Number(i.cantidad), precioUnitario: i.precioUnitario })), ...extra });
const paid = (o) => round2(o.payments.filter((p) => p.status === "PAGADO").reduce((s, p) => s + p.monto, 0));
const pay = (t, workOrderId, monto, methodId = t.M.EFECTIVO) => t.api("POST", "/api/cash-movements/ingreso", { methodId, monto, workOrderId });
const credit = async (t, clientId) => (await db.clientCredit.findUnique({ where: { tallerId_clientId: { tallerId: t.id, clientId } } }))?.saldo ?? 0;
const audits = (t, entityId) => db.auditLog.findMany({ where: { tallerId: t.id, entityId }, orderBy: { createdAt: "asc" } });
const parse = (v) => { try { return JSON.parse(v); } catch { return null; } };
let slot = 0;
const newSchedule = async (t, c, v) => { slot++; return must(await t.api("POST", "/api/schedules", { clientId: c, vehicleId: v, fecha: todayAR(), hora: `${String(6 + Math.floor(slot / 60)).padStart(2, "0")}:${String(slot % 60).padStart(2, "0")}`, motivo: "Turno" }), 201, "turno").id; };
async function group(name, fn) {
  section(name);
  try { await fn(); } catch (error) { check(false, `${name}: el grupo se interrumpió`, error.message); }
}

const A = await newTaller("A");
const B = await newTaller("B");
const cA = await client(A, "Cliente");
const vA = await vehicle(A, cA);

await group("1. El total de una orden nunca queda por debajo de lo cobrado", async () => {
  const id = await newOrder(A, cA, vA, [item(30000), item(20000)]);
  must(await pay(A, id, 50000), 201, "cobro");
  let o = await getOrder(A, id);
  let r = await A.api("DELETE", `/api/work-orders/${id}/items/${o.items.find((i) => i.precioUnitario === 30000).id}`);
  o = await getOrder(A, id);
  check(r.s === 409 && o.total === 50000 && o.items.length === 2, "quitar un trabajo de una orden cobrada: rechazado y sin cambios", `${r.s} total ${o.total}`);
  check(/cobrad/i.test(r.d?.error ?? "") && /anul/i.test(r.d?.error ?? ""), "el mensaje explica cuánto se cobró y cómo resolverlo", r.d?.error);
  r = await A.api("PUT", `/api/work-orders/${id}`, editBody(o, { items: [item(10000)] }));
  check(r.s === 409 && (await getOrder(A, id)).total === 50000, "editar precios por debajo de lo cobrado: rechazado", r.s);
  r = await A.api("PUT", `/api/work-orders/${id}`, editBody(o, { diagnostico: "solo texto" }));
  check(r.s === 200, "editar sin bajar el total se permite", r.s);
  r = await A.api("POST", `/api/work-orders/${id}/add-item`, item(5000));
  check(r.s === 201 && (await getOrder(A, id)).total === 55000, "agregar un trabajo se permite", r.s);
  o = await getOrder(A, id);
  r = await A.api("DELETE", `/api/work-orders/${id}/items/${o.items.find((i) => i.precioUnitario === 5000).id}`);
  check(r.s === 200, "quitar hasta exactamente lo cobrado se permite", r.s);
  // Resolver la diferencia: anular el cobro (queda la devolución en Caja) y recién entonces bajar el total
  o = await getOrder(A, id);
  must(await A.api("POST", `/api/payments/${o.payments[0].id}/annul`, { motivo: "corrección de precio" }), 201, "anulación");
  r = await A.api("PUT", `/api/work-orders/${id}`, editBody(o, { items: [item(10000)] }));
  check(r.s === 200 && (await getOrder(A, id)).total === 10000, "después de anular el cobro se puede bajar el total", r.s);
  const cc = await client(A, "CC total"); const vcc = await vehicle(A, cc);
  const idcc = await newOrder(A, cc, vcc, [item(80000)]);
  must(await pay(A, idcc, 80000, A.M.CUENTA_CORRIENTE), 201, "cargo cc");
  r = await A.api("PUT", `/api/work-orders/${idcc}`, editBody(await getOrder(A, idcc), { items: [item(1000)] }));
  check(r.s === 409 && (await credit(A, cc)) === -80000, "un cargo en cuenta corriente también protege el total", r.s);
  // Carreras: cobrar y bajar el total al mismo tiempo nunca deja cobrado > total
  let broken = 0;
  for (let i = 0; i < 4; i++) {
    const rid = await newOrder(A, cA, vA, [item(50000)]);
    const ro = await getOrder(A, rid);
    await Promise.all([pay(A, rid, 50000), A.api("PUT", `/api/work-orders/${rid}`, editBody(ro, { items: [item(1000)] }))]);
    const fin = await getOrder(A, rid);
    if (paid(fin) > fin.total + 0.004) broken++;
  }
  check(broken === 0, "cobro y rebaja simultáneos: nunca queda cobrado de más", broken);
  // Seña mayor que el total (permitida y visible al convertir): se puede editar sin agrandar la diferencia
  const s = await newSchedule(A, cA, vA);
  must(await A.api("POST", `/api/schedules/${s}/deposit`, { methodId: A.M.EFECTIVO, monto: 20000 }), 201, "seña");
  const conv = must(await A.api("POST", `/api/schedules/${s}/to-work-order`, { motivoIngreso: "x", items: [item(15000)] }), 201, "conversión");
  o = await getOrder(A, conv.id);
  r = await A.api("PUT", `/api/work-orders/${conv.id}`, editBody(o, { diagnostico: "ok" }));
  const r2 = await A.api("PUT", `/api/work-orders/${conv.id}`, editBody(o, { items: [item(14000)] }));
  check(r.s === 200 && r2.s === 409, "orden con seña mayor al total: se edita, pero no se agranda el sobrante", `${r.s}/${r2.s}`);
});

await group("2. Repetir una operación con la misma clave no la duplica", async () => {
  const K = () => randomUUID();
  const count = {
    movimientos: () => db.cashMovement.count({ where: { tallerId: A.id } }),
    pagos: () => db.payment.count({ where: { tallerId: A.id } }),
    stock: () => db.stockMovement.count({ where: { tallerId: A.id } }),
    ordenes: () => db.workOrder.count({ where: { tallerId: A.id } }),
    items: () => db.workOrderItem.count({ where: { workOrder: { tallerId: A.id } } }),
    costos: () => db.cost.count({ where: { tallerId: A.id } }),
  };
  const product = must(await A.api("POST", "/api/products", { nombre: `Idem ${SUF}`, costo: 100, precioVenta: 200, stockInicial: 50 }), 201, "producto").id;
  const partialOrder = await newOrder(A, cA, vA, [item(100000)]);
  const itemOrder = await newOrder(A, cA, vA, [item(1000)]);
  const depositSchedule = await newSchedule(A, cA, vA);
  const debtor = await client(A, "Deudor");
  const operations = [
    ["egreso", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 2222 }, "movimientos"],
    ["ingreso suelto", "/api/cash-movements/ingreso", { methodId: A.M.EFECTIVO, monto: 3333 }, "movimientos"],
    ["cobro parcial de orden", "/api/cash-movements/ingreso", { methodId: A.M.EFECTIVO, monto: 20000, workOrderId: partialOrder }, "pagos"],
    ["seña de turno", `/api/schedules/${depositSchedule}/deposit`, { methodId: A.M.EFECTIVO, monto: 5000 }, "pagos"],
    ["pago de cuenta corriente", `/api/clients/${debtor}/credit/payment`, { monto: 700 }, "movimientos"],
    ["compra de stock", "/api/stock/purchase", { productId: product, cantidad: 2 }, "stock"],
    ["ajuste de stock", "/api/stock/adjust", { productId: product, cantidad: -1, motivo: "recuento" }, "stock"],
    ["orden nueva", "/api/work-orders", { clientId: cA, vehicleId: vA, motivoIngreso: "Idem", items: [item(1000)] }, "ordenes"],
    ["trabajo agregado", `/api/work-orders/${itemOrder}/add-item`, item(500), "items"],
    ["costo", "/api/costs", { tipo: "FIJO", categoria: "x", descripcion: "x", monto: 10, mes: 1, anio: 2026 }, "costos"],
  ];
  for (const [label, path, body, table] of operations) {
    const key = K();
    const before = await count[table]();
    const first = await send(A, "POST", path, body, { "Idempotency-Key": key });
    const second = await send(A, "POST", path, body, { "Idempotency-Key": key });
    const added = (await count[table]()) - before;
    check(first.s < 300 && second.s === first.s && JSON.stringify(second.d) === JSON.stringify(first.d) && added === 1 && second.replayed === true && first.replayed === false,
      `${label}: el reintento devuelve el mismo resultado y no duplica`, `${first.s}/${second.s} agregados ${added} replay ${second.replayed}`);
  }
  // Simultáneos con la misma clave
  const key = K();
  let before = await count.movimientos();
  const burst = await Promise.all([1, 2, 3, 4].map(() => send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 4444 }, { "Idempotency-Key": key })));
  check((await count.movimientos()) - before === 1 && burst.every((r) => r.s === 201 && r.d.id === burst[0].d.id), "cuatro envíos simultáneos: un solo egreso y la misma respuesta", `${burst.map((r) => r.s)} +${(await count.movimientos()) - before}`);
  // Dos operaciones iguales pero intencionales (claves distintas) se registran las dos
  before = await count.movimientos();
  await send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 555 }, { "Idempotency-Key": K() });
  await send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 555 }, { "Idempotency-Key": K() });
  check((await count.movimientos()) - before === 2, "dos gastos iguales a propósito se registran los dos", (await count.movimientos()) - before);
  // La misma clave con otros datos no ejecuta nada
  const reuse = K();
  await send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 100 }, { "Idempotency-Key": reuse });
  before = await count.movimientos();
  let r = await send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 999 }, { "Idempotency-Key": reuse });
  check(r.s === 422 && (await count.movimientos()) === before, "misma clave con datos distintos: rechazada sin registrar", r.s);
  r = await send(A, "POST", "/api/cash-movements/ingreso", { methodId: A.M.EFECTIVO, monto: 100 }, { "Idempotency-Key": reuse });
  check(r.s === 422 && (await count.movimientos()) === before, "misma clave en otra operación: rechazada", r.s);
  r = await send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 1 }, { "Idempotency-Key": "x y<>" });
  check(r.s === 400, "clave con formato inválido → 400", r.s);
  // Respuesta perdida: el cliente corta antes de recibirla y reintenta
  const lost = K();
  before = await count.movimientos();
  const body = { categoria: "GASTO_OTROS", monto: 8888 };
  const controller = new AbortController();
  const aborted = send(A, "POST", "/api/cash-movements/egreso", body, { "Idempotency-Key": lost, signal: controller.signal }).catch(() => "cortado");
  for (let i = 0; i < 80 && (await count.movimientos()) === before; i++) await new Promise((ok) => setTimeout(ok, 250));
  controller.abort();
  await aborted;
  const retry = await send(A, "POST", "/api/cash-movements/egreso", body, { "Idempotency-Key": lost });
  check(retry.s === 201 && (await count.movimientos()) - before === 1, "respuesta perdida y reintento: un solo egreso", `${retry.s} +${(await count.movimientos()) - before}`);
  // Un rechazo no queda grabado: si después se puede, el mismo reintento se ejecuta
  const pendingKey = K();
  const small = await newOrder(A, cA, vA, [item(100)]);
  const over = { methodId: A.M.EFECTIVO, monto: 150, workOrderId: small };
  r = await send(A, "POST", "/api/cash-movements/ingreso", over, { "Idempotency-Key": pendingKey });
  await A.api("POST", `/api/work-orders/${small}/add-item`, item(100));
  const ok = await send(A, "POST", "/api/cash-movements/ingreso", over, { "Idempotency-Key": pendingKey });
  check(r.s === 400 && ok.s === 201, "una operación rechazada no bloquea el reintento válido", `${r.s}/${ok.s}`);
  // Aislamiento: la misma clave en otro taller es independiente y no revela datos
  const shared = K();
  const own = await send(A, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 6 }, { "Idempotency-Key": shared });
  const foreign = await send(B, "POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 6 }, { "Idempotency-Key": shared });
  check(foreign.s === 201 && foreign.d.id !== own.d.id && foreign.d.tallerId === B.id && foreign.replayed === false, "la clave de un taller no sirve ni muestra nada en otro", `${foreign.s} ${foreign.replayed}`);
});

await group("3. Una seña o un cargo nunca cambian de cliente", async () => {
  const c1 = await client(A, "Titular"); const v1 = await vehicle(A, c1); const v1b = await vehicle(A, c1);
  const c2 = await client(A, "Tercero"); const v2 = await vehicle(A, c2);
  const putSchedule = async (id, clientId, vehicleId, extra = {}) => {
    const s = await db.schedule.findUnique({ where: { id } });
    return A.api("PUT", `/api/schedules/${id}`, { clientId, vehicleId, fecha: s.fecha.toISOString().slice(0, 10), hora: s.hora, motivo: s.motivo, ...extra });
  };
  let s = await newSchedule(A, c1, v1);
  must(await A.api("POST", `/api/schedules/${s}/deposit`, { methodId: A.M.EFECTIVO, monto: 15000 }), 201, "seña");
  let r = await putSchedule(s, c2, v2);
  check(r.s === 409 && (await db.schedule.findUnique({ where: { id: s } })).clientId === c1, "turno con seña: no cambia de cliente", r.s);
  r = await putSchedule(s, c1, v1b);
  check(r.s === 200, "turno con seña: puede cambiar a otro vehículo del mismo cliente", `${r.s} ${r.d?.error ?? ""}`);
  r = await putSchedule(s, c1, v1b, { status: "CONFIRMADO" });
  check(r.s === 200, "turno con seña: se puede cambiar el estado", r.s);
  const conv = must(await A.api("POST", `/api/schedules/${s}/to-work-order`, { motivoIngreso: "x", items: [item(50000)] }), 201, "conversión");
  r = await putSchedule(s, c2, v2);
  const r2 = await putSchedule(s, c1, v1);
  check(r.s === 409 && r2.s === 409, "turno convertido: no cambia ni cliente ni vehículo", `${r.s}/${r2.s}`);
  r = await putSchedule(s, c1, v1b);
  check(r.s === 200, "turno convertido: otras ediciones siguen permitidas", `${r.s} ${r.d?.error ?? ""}`);
  let o = await getOrder(A, conv.id);
  r = await A.api("PUT", `/api/work-orders/${conv.id}`, editBody(o, { clientId: c2, vehicleId: v2 }));
  check(r.s === 409 && (await getOrder(A, conv.id)).client.id === c1, "orden con seña o turno: no cambia de cliente", r.s);
  // Carrera: registrar una seña mientras se cambia el cliente del turno
  let mismatched = 0;
  for (let i = 0; i < 4; i++) {
    s = await newSchedule(A, c1, v1);
    const [dep] = await Promise.all([A.api("POST", `/api/schedules/${s}/deposit`, { methodId: A.M.EFECTIVO, monto: 100 + i }), putSchedule(s, c2, v2)]);
    const row = await db.schedule.findUnique({ where: { id: s } });
    const movement = await db.cashMovement.findFirst({ where: { tallerId: A.id, monto: 100 + i, descripcion: { contains: "Seña" } }, orderBy: { createdAt: "desc" } });
    const owner = await db.client.findUnique({ where: { id: row.clientId } });
    if (dep.s === 201 && !movement.descripcion.includes(owner.nombre)) mismatched++;
  }
  check(mismatched === 0, "seña y cambio de cliente simultáneos: la seña siempre queda con su cliente", mismatched);
  const free = await newOrder(A, c1, v1, [item(1000)]);
  r = await A.api("PUT", `/api/work-orders/${free}`, editBody(await getOrder(A, free), { clientId: c2, vehicleId: v2 }));
  check(r.s === 200, "una orden sin dinero ni origen todavía puede corregir su cliente", `${r.s} ${r.d?.error ?? ""}`);
  // Cuenta corriente
  const cc = await client(A, "Cuenta"); const vcc = await vehicle(A, cc);
  const id = await newOrder(A, cc, vcc, [item(80000)]);
  must(await pay(A, id, 80000, A.M.CUENTA_CORRIENTE), 201, "cargo");
  r = await A.api("PUT", `/api/work-orders/${id}`, editBody(await getOrder(A, id), { clientId: c2, vehicleId: v2 }));
  check(r.s === 409, "orden con cargo en cuenta corriente: no cambia de cliente", r.s);
  o = await getOrder(A, id);
  must(await A.api("POST", `/api/payments/${o.payments[0].id}/annul`, { motivo: "anulo cargo" }), 201, "anulación");
  check((await credit(A, cc)) === 0 && (await credit(A, c2)) === 0, "al anular el cargo no queda deuda huérfana", `${await credit(A, cc)} / ${await credit(A, c2)}`);
  r = await A.api("PUT", `/api/work-orders/${id}`, editBody(o, { clientId: c2, vehicleId: v2 }));
  check(r.s === 409, "una orden con historial de pagos (aunque estén anulados) conserva su cliente", r.s);
  // Defensa: si la cuenta del cliente no existe, la anulación no marca el pago como anulado en silencio
  const cc2 = await client(A, "Sin cuenta"); const vc2 = await vehicle(A, cc2);
  const id2 = await newOrder(A, cc2, vc2, [item(5000)]);
  must(await pay(A, id2, 5000, A.M.CUENTA_CORRIENTE), 201, "cargo 2");
  await db.clientCredit.delete({ where: { tallerId_clientId: { tallerId: A.id, clientId: cc2 } } }); // dato inconsistente simulado en QA
  o = await getOrder(A, id2);
  r = await A.api("POST", `/api/payments/${o.payments[0].id}/annul`, { motivo: "inconsistente" });
  check(r.s === 409 && (await getOrder(A, id2)).payments[0].status === "PAGADO", "si falta la cuenta del cliente, la anulación se frena y avisa", `${r.s} ${(await getOrder(A, id2)).payments[0].status}`);
});

await group("4. Auditoría de cambios que afectan importes", async () => {
  const id = await newOrder(A, cA, vA, [item(100000)]);
  let o = await getOrder(A, id);
  must(await A.api("PUT", `/api/work-orders/${id}`, editBody(o, { items: [item(90000)] })), 200, "editar");
  must(await A.api("POST", `/api/work-orders/${id}/add-item`, item(500)), 201, "agregar");
  o = await getOrder(A, id);
  must(await A.api("DELETE", `/api/work-orders/${id}/items/${o.items.find((i) => i.precioUnitario === 500).id}`), 200, "quitar");
  const log = (await audits(A, id)).filter((a) => a.accion === "WORK_ORDER_UPDATED");
  const pairs = log.map((a) => `${parse(a.oldValue)?.total}>${parse(a.newValue)?.total}`);
  check(JSON.stringify(pairs) === JSON.stringify(["100000>90000", "90000>90500", "90500>90000"]), "editar, agregar y quitar registran total anterior y nuevo", JSON.stringify(pairs));
  check(log.length === 3 && log.every((a) => a.userId === A.api.userId && parse(a.oldValue)?.items && parse(a.newValue)?.items), "cada registro guarda usuario y trabajos antes y después", log.length);
  const quote = must(await A.api("POST", "/api/quotes", { clientId: cA, vehicleId: vA, items: [item(1000)] }), 201, "presupuesto").id;
  must(await A.api("PUT", `/api/quotes/${quote}`, { clientId: cA, vehicleId: vA, items: [item(1200)] }), 200, "editar presupuesto");
  check((await audits(A, quote)).some((a) => a.accion === "QUOTE_UPDATED" && parse(a.oldValue)?.total === 1000 && parse(a.newValue)?.total === 1200), "editar un presupuesto queda auditado", "");
  const cost = must(await A.api("POST", "/api/costs", { tipo: "FIJO", categoria: "x", descripcion: "Alquiler", monto: 10, mes: 1, anio: 2026 }), 201, "costo").id;
  must(await A.api("PUT", `/api/costs/${cost}`, { tipo: "FIJO", categoria: "x", descripcion: "Alquiler", monto: 25, mes: 1, anio: 2026 }), 200, "editar costo");
  must(await A.api("DELETE", `/api/costs/${cost}`), 200, "borrar costo");
  const costLog = await audits(A, cost);
  check(["COST_CREATED", "COST_UPDATED", "COST_DELETED"].every((x) => costLog.some((a) => a.accion === x)) && parse(costLog.find((a) => a.accion === "COST_DELETED")?.oldValue)?.monto === 25, "crear, editar y borrar un costo quedan auditados", costLog.map((a) => a.accion).join());
  const s = await newSchedule(A, cA, vA);
  must(await A.api("DELETE", `/api/schedules/${s}`), 200, "borrar turno");
  check((await audits(A, s)).some((a) => a.accion === "SCHEDULE_DELETED"), "borrar un turno queda auditado", "");
  const listed = await A.api("GET", "/api/audit-logs?accion=WORK_ORDER_UPDATED");
  check(listed.s === 200 && listed.d.length >= 3, "la pantalla de Auditoría puede filtrar las acciones nuevas", listed.s);
});

await group("5. Presupuestos aprobados", async () => {
  const q = must(await A.api("POST", "/api/quotes", { clientId: cA, vehicleId: vA, items: [item(1000)] }), 201, "presupuesto").id;
  must(await A.api("PATCH", `/api/quotes/${q}`, { status: "APROBADO" }), 200, "aprobar");
  const r = await A.api("PUT", `/api/quotes/${q}`, { clientId: cA, vehicleId: vA, items: [item(999999)] });
  check(r.s === 200 && r.d.status === "PENDIENTE", "modificar un aprobado lo vuelve a Pendiente", `${r.s} ${r.d?.status}`);
  const conv = await A.api("POST", "/api/work-orders", { clientId: cA, vehicleId: vA, quoteId: q, motivoIngreso: "x", items: [item(1)] });
  check(conv.s === 400, "hay que volver a aprobarlo antes de convertirlo", conv.s);
  must(await A.api("PATCH", `/api/quotes/${q}`, { status: "APROBADO" }), 200, "re-aprobar");
  const same = await A.api("PUT", `/api/quotes/${q}`, { clientId: cA, vehicleId: vA, items: [item(999999)] });
  check(same.s === 200 && same.d.status === "APROBADO", "guardar sin cambios no quita la aprobación", `${same.s} ${same.d?.status}`);
  let bad = 0;
  for (let i = 0; i < 4; i++) {
    const rq = must(await A.api("POST", "/api/quotes", { clientId: cA, vehicleId: vA, items: [item(1000)] }), 201, "p").id;
    await A.api("PATCH", `/api/quotes/${rq}`, { status: "APROBADO" });
    await Promise.all([A.api("PUT", `/api/quotes/${rq}`, { clientId: cA, vehicleId: vA, items: [item(5000)] }), A.api("POST", "/api/work-orders", { clientId: cA, vehicleId: vA, quoteId: rq, motivoIngreso: "x", items: [item(1)] })]);
    const row = await db.quote.findUnique({ where: { id: rq }, include: { workOrder: true } });
    if (row.workOrder && (row.workOrder.total !== row.total || row.status !== "APROBADO")) bad++;
  }
  check(bad === 0, "editar y convertir a la vez: la orden nunca queda distinta del presupuesto aprobado", bad);
});

await group("6. Anular una orden creada por error", async () => {
  const c = await client(A, "Anular"); const v = await vehicle(A, c);
  const debtsHas = async (id) => (await A.api("GET", "/api/debts")).d.unpaidWorkOrders.some((w) => w.id === id);
  const stats = async () => (await A.api("GET", "/api/dashboard/stats")).d;
  const id = await newOrder(A, c, v, [item(40000)]);
  const before = await stats();
  let r = await A.api("POST", `/api/work-orders/${id}/cancel`, { motivo: "" });
  check(r.s === 400, "exige un motivo", r.s);
  r = await B.api("POST", `/api/work-orders/${id}/cancel`, { motivo: "intruso" });
  check(r.s === 404, "otro taller no puede anularla", r.s);
  must(await pay(A, id, 1000), 201, "cobro");
  r = await A.api("POST", `/api/work-orders/${id}/cancel`, { motivo: "error de carga" });
  check(r.s === 409 && /cobro/i.test(r.d?.error ?? ""), "con un cobro vigente no se anula", `${r.s} ${r.d?.error}`);
  let o = await getOrder(A, id);
  must(await A.api("POST", `/api/payments/${o.payments[0].id}/annul`, { motivo: "devuelvo" }), 201, "anular cobro");
  const cashBefore = await db.cashMovement.count({ where: { tallerId: A.id } });
  r = await A.api("POST", `/api/work-orders/${id}/cancel`, { motivo: "orden duplicada" });
  check(r.s === 200 && r.d.anuladaAt && r.d.anuladaMotivo === "orden duplicada", "se anula con motivo", `${r.s} ${JSON.stringify(r.d).slice(0, 120)}`);
  check((await db.workOrder.count({ where: { id } })) === 1 && (await db.cashMovement.count({ where: { tallerId: A.id } })) === cashBefore, "no se borra la orden ni se toca la Caja", "");
  check(!(await debtsHas(id)), "deja de figurar como deuda", "");
  const after = await stats();
  check(after.deudasPendientes === round2(before.deudasPendientes - 40000) && after.ordenesActivas === before.ordenesActivas - 1, "Inicio deja de contarla", `deuda ${before.deudasPendientes}→${after.deudasPendientes}, activas ${before.ordenesActivas}→${after.ordenesActivas}`);
  check((await audits(A, id)).some((a) => a.accion === "WORK_ORDER_CANCELLED" && a.descripcion?.includes("orden duplicada")), "queda auditada con el motivo", "");
  for (const [label, call] of [
    ["cobrar", () => pay(A, id, 1000)], ["cargar a cuenta corriente", () => pay(A, id, 1000, A.M.CUENTA_CORRIENTE)], ["editar", () => A.api("PUT", `/api/work-orders/${id}`, editBody(o))],
    ["agregar trabajo", () => A.api("POST", `/api/work-orders/${id}/add-item`, item(1))], ["cambiar estado", () => A.api("PUT", `/api/work-orders/${id}/status`, { status: "ENTREGADA" })], ["anular de nuevo", () => A.api("POST", `/api/work-orders/${id}/cancel`, { motivo: "otra vez" })],
  ]) {
    r = await call();
    check(r.s === 409, `anulada: no permite ${label}`, `${r.s} ${r.d?.error ?? ""}`);
  }
  check((await A.api("GET", "/api/work-orders")).d.some((w) => w.id === id && w.anuladaAt), "sigue visible en el listado, marcada como anulada", "");
  const delivered = await newOrder(A, c, v, [item(10)]);
  await A.api("PUT", `/api/work-orders/${delivered}/status`, { status: "ENTREGADA" });
  r = await A.api("POST", `/api/work-orders/${delivered}/cancel`, { motivo: "no corresponde" });
  check(r.s === 409, "una orden entregada no se anula", r.s);
  const product = must(await A.api("POST", "/api/products", { nombre: `Anul ${SUF}`, costo: 1, precioVenta: 2, stockInicial: 5 }), 201, "p").id;
  const withStock = await newOrder(A, c, v, [item(10, 2, { productId: product })]);
  await A.api("PUT", `/api/work-orders/${withStock}/status`, { status: "EN_PROCESO" });
  r = await A.api("POST", `/api/work-orders/${withStock}/cancel`, { motivo: "no corresponde" });
  check(r.s === 409 && /stock/i.test(r.d?.error ?? ""), "con repuestos descontados sin devolver no se anula", `${r.s} ${r.d?.error}`);
  const race = [];
  for (let i = 0; i < 4; i++) {
    const rid = await newOrder(A, c, v, [item(500)]);
    await Promise.all([pay(A, rid, 500), A.api("POST", `/api/work-orders/${rid}/cancel`, { motivo: "carrera" })]);
    const row = await db.workOrder.findUnique({ where: { id: rid }, include: { payments: true } });
    if (row.anuladaAt && row.payments.some((p) => p.status === "PAGADO")) race.push(rid);
  }
  check(race.length === 0, "cobrar y anular a la vez: nunca queda una orden anulada con dinero", race.length);
});

await group("7. Búsqueda de patentes con la letra S", async () => {
  const c = await client(A, "Patente"); const v = await vehicle(A, c, "AS456TS");
  await newOrder(A, c, v, [item(1)]);
  await A.api("POST", "/api/quotes", { clientId: c, vehicleId: v, items: [item(1)] });
  for (const path of ["work-orders", "quotes"]) {
    for (const q of ["AS456TS", "as456ts", "AS 456 TS", "as-456-ts", "456TS", "AS4"]) {
      const r = await A.api("GET", `/api/${path}?search=${encodeURIComponent(q)}`);
      check(r.d.some((x) => x.vehicle.patente === "AS456TS"), `${path}: "${q}" encuentra la patente`, r.d.length);
    }
    const other = await B.api("GET", `/api/${path}?search=AS456TS`);
    check(other.d.length === 0, `${path}: otro taller no la encuentra`, other.d.length);
  }
});

await group("8. Rentabilidad: cifras separadas y explicadas", async () => {
  const R = await newTaller("R");
  const c = await client(R, "Rep"); const v = await vehicle(R, c);
  const o1 = await newOrder(R, c, v, [item(500000)]);
  must(await pay(R, o1, 200000), 201, "cobro");
  must(await R.api("POST", "/api/cash-movements/ingreso", { methodId: R.M.EFECTIVO, monto: 50000 }), 201, "anticipo");
  const o2 = await newOrder(R, c, v, [item(70000)]);
  must(await pay(R, o2, 70000, R.M.CUENTA_CORRIENTE), 201, "cargo cc (no es dinero)");
  const wrong = must(await R.api("POST", "/api/cash-movements/ingreso", { methodId: R.M.EFECTIVO, monto: 999 }), 201, "error");
  must(await R.api("POST", `/api/cash-movements/${wrong.id}/reverse`, { motivo: "error" }), 201, "anular");
  for (const [categoria, monto] of [["COMPRA_REPUESTOS", 120000], ["COMPRA_MATERIALES", 5000], ["GASTO_SUELDOS", 80000], ["GASTO_ALQUILER", 30000], ["GASTO_IMPUESTOS", 10000], ["GASTO_OTROS", 7000]])
    must(await R.api("POST", "/api/cash-movements/egreso", { categoria, monto }), 201, categoria);
  const [anio, mes] = todayAR().split("-").map(Number);
  must(await R.api("POST", "/api/costs", { tipo: "FIJO", categoria: "Alquiler", descripcion: "Alquiler", monto: 30000, mes, anio }), 201, "fijo");
  must(await R.api("POST", "/api/costs", { tipo: "VARIABLE", categoria: "Repuestos", descripcion: "Kit", monto: 40000, mes, anio }), 201, "variable");
  const rep = (await R.api("GET", "/api/reports/pnl")).d;
  const m = rep.monthlyData.at(-1);
  check(m.ingresos === 250000, "ingresos cobrados = 200.000 + 50.000 (sin cuenta corriente; la anulación se compensa)", m.ingresos);
  check(m.costos === 70000 && m.resultadoCostos === 180000, "resultado según Costos = 250.000 − 70.000 = 180.000", `${m.costos} ${m.resultadoCostos}`);
  check(m.egresosCaja === 252000 && m.flujoCaja === -2000, "flujo de caja = 250.000 − 252.000 = −2.000", `${m.egresosCaja} ${m.flujoCaja}`);
  check(JSON.stringify(m.egresosPorGrupo) === JSON.stringify({ compras: 125000, gastos: 120000, sinClasificar: 7000 }), "egresos agrupados: compras 125.000, gastos 120.000, sin clasificar 7.000", JSON.stringify(m.egresosPorGrupo));
  check(!("margen" in m), "ya no se publica un 'margen' que ignora la Caja", Object.keys(m).join());
  check((await B.api("GET", "/api/reports/pnl")).d.monthlyData.at(-1).egresosCaja < 252000, "el reporte de otro taller no incluye estos datos", "");
});

finish();
await db.$disconnect();
