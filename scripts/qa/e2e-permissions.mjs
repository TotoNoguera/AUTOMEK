// Permisos por rol (solo QA). Usa el modelo existente (user_tallers.role): "admin" administra; cualquier otro valor opera
// el día a día pero no configura el taller, no cierra Caja, no anula y no corrige información financiera.
// Todo se prueba llamando directamente a las APIs. Crea su propio taller y sus usuarios; no toca otros datos.
//   npm run qa:dev (otra terminal)   y   npm run qa:e2e:permissions
import { createChecker, createPrisma, loginAs, randomHex, target, todayAR } from "./lib/common.mjs";

const { check, section, finish } = createChecker();
const db = createPrisma();
const SUF = randomHex(3);
console.log(`[QA] e2e-permissions: endpoint=${target.endpoint}`);

const taller = await db.taller.create({ data: { nombre: `QA Permisos ${SUF}` } });
async function user(role, label = role) {
  const email = `qa-perm-${label}-${SUF}@example.invalid`.toLowerCase();
  await db.user.create({ data: { email, name: `QA ${role}`, password: "x", userTallers: { create: { tallerId: taller.id, role } } } });
  return loginAs(db, email);
}
const admin = await user("admin");
const tech = await user("technician");
const odd = await user("Admin", "mayuscula"); // el valor debe ser exactamente "admin": cualquier otro no administra

const ok = (r) => r.s >= 200 && r.s < 300;
const need = (r, what) => { if (!ok(r)) throw new Error(`${what}: ${r.s} ${JSON.stringify(r.d)}`); return r.d; };
const methods = need(await admin("GET", "/api/payment-methods"), "métodos");
const M = Object.fromEntries(methods.map((m) => [m.tipo, m.id]));
const client = need(await admin("POST", "/api/clients", { nombre: `Cliente permisos ${SUF}` }), "cliente").id;
const vehicle = need(await admin("POST", "/api/vehicles", { clientId: client, patente: `P${randomHex(3).toUpperCase()}`, marca: "Ford", modelo: "Ka", anio: 2019 }), "vehículo").id;
const order = async (total) => need(await admin("POST", "/api/work-orders", { clientId: client, vehicleId: vehicle, motivoIngreso: "Service", items: [{ descripcion: "Trabajo", cantidad: 1, precioUnitario: total }] }), "orden").id;
const toCancel = await order(1000);
const paidOrder = await order(5000);
need(await admin("POST", "/api/cash-movements/ingreso", { workOrderId: paidOrder, methodId: M.EFECTIVO, monto: 2000 }), "cobro");
const payment = (await db.payment.findFirst({ where: { workOrderId: paidOrder } })).id;
const loose = need(await admin("POST", "/api/cash-movements/ingreso", { methodId: M.EFECTIVO, monto: 700 }), "ingreso").id;
const costBody = (monto) => ({ tipo: "FIJO", categoria: "Alquiler", descripcion: `Alquiler ${SUF}`, monto, mes: 1, anio: 2026 });
const cost = need(await admin("POST", "/api/costs", costBody(100)), "costo").id;
const product = need(await admin("POST", "/api/products", { nombre: `Repuesto ${SUF}`, costo: 10, precioVenta: 20, stockInicial: 5 }), "producto").id;
const today = todayAR();

/** Todo lo que una acción sensible podría cambiar. */
const snapshot = async () => {
  const w = { where: { tallerId: taller.id }, orderBy: { id: "asc" } };
  return JSON.stringify([
    await db.taller.findUnique({ where: { id: taller.id } }), await db.dailyClose.findMany(w), await db.cost.findMany(w), await db.payment.findMany(w),
    await db.cashMovement.findMany(w), await db.workOrder.findMany(w), await db.product.findMany(w), await db.stockMovement.findMany(w), await db.auditLog.count({ where: { tallerId: taller.id } }),
  ]);
};

// Un cierre previo del administrador (para intentar deshacerlo) y la huella vigente (para intentar cerrar)
const huella = async () => (await admin("GET", "/api/cash-movements/summary")).d.corte;
await admin("POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 1 });
const previo = await admin("POST", "/api/daily-closes", { corte: await huella() });
if (previo.s !== 201) throw new Error(`no se pudo preparar el cierre previo: ${previo.s} ${JSON.stringify(previo.d)}`);
const cierrePrevio = previo.d.id;
await admin("POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 2 });
const corteVigente = await huella();

const sensitive = [
  ["cambiar la modalidad de cierre", "PATCH", "/api/taller", { modalidadCierre: "SEMANAL" }],
  ["cambiar la política de stock negativo", "PUT", "/api/stock/settings", { permitirStockNegativo: true }],
  ["cerrar la Caja", "POST", "/api/daily-closes", { corte: corteVigente }],
  ["deshacer el último cierre", "POST", `/api/daily-closes/${cierrePrevio}/undo`, { motivo: "no autorizado" }],
  ["anular una orden", "POST", `/api/work-orders/${toCancel}/cancel`, { motivo: "no autorizado" }],
  ["anular un pago", "POST", `/api/payments/${payment}/annul`, { motivo: "no autorizado" }],
  ["anular un movimiento de Caja", "POST", `/api/cash-movements/${loose}/reverse`, { motivo: "no autorizado" }],
  ["cargar un costo", "POST", "/api/costs", costBody(999)],
  ["modificar un costo", "PUT", `/api/costs/${cost}`, costBody(1)],
  ["eliminar un costo", "DELETE", `/api/costs/${cost}`],
  ["ajustar el stock a mano", "POST", "/api/stock/adjust", { productId: product, cantidad: -1, motivo: "no autorizado" }],
];

section("1) Un usuario sin rol de administrador no puede (llamando directo a la API)");
for (const [who, api] of [["technician", tech], ["Admin (otro valor)", odd]]) {
  const before = await snapshot();
  for (const [what, method, url, body] of sensitive) {
    const r = await api(method, url, body);
    check(r.s === 403 && /administrador/i.test(r.d?.error ?? ""), `${who}: ${what} -> 403 con explicación`, `${r.s} ${r.d?.error ?? ""}`);
  }
  check((await snapshot()) === before, `${who}: ningún dato ni registro de auditoría cambió`);
}
let r = await tech("POST", "/api/stock/adjust", { productId: product, cantidad: -1, motivo: "con clave" }, { "Idempotency-Key": `clave-permiso-${SUF}` });
check(r.s === 403 && (await db.idempotencyKey.count({ where: { tallerId: taller.id, key: `clave-permiso-${SUF}` } })) === 0, "con clave de operación también es 403 y no registra la clave", r.s);

section("2) El mismo usuario sigue pudiendo hacer la operación del día");
const techOrder = await tech("POST", "/api/work-orders", { clientId: client, vehicleId: vehicle, motivoIngreso: "Frenos", items: [{ descripcion: "Pastillas", cantidad: 1, precioUnitario: 3000 }] });
check(ok(techOrder), "crear una orden", techOrder.s);
r = await tech("POST", "/api/cash-movements/ingreso", { workOrderId: techOrder.d?.id, methodId: M.EFECTIVO, monto: 1000 }); check(ok(r), "cobrar una orden", r.s);
r = await tech("POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: 50 }); check(ok(r), "registrar un egreso", r.s);
r = await tech("POST", `/api/clients/${client}/credit/payment`, { monto: 10 }); check(ok(r), "registrar un pago de cuenta corriente", r.s);
const schedule = await tech("POST", "/api/schedules", { clientId: client, vehicleId: vehicle, fecha: today, hora: "10:30", motivo: "Control" });
check(ok(schedule), "crear un turno", schedule.s);
r = await tech("POST", `/api/schedules/${schedule.d?.id}/deposit`, { methodId: M.EFECTIVO, monto: 100 }); check(ok(r), "registrar una seña", r.s);
r = await tech("POST", "/api/stock/purchase", { productId: product, cantidad: 2 }); check(ok(r), "registrar una compra de stock", r.s);
for (const url of ["/api/taller", "/api/stock/settings", "/api/daily-closes", "/api/cash-movements/summary", "/api/costs"]) { r = await tech("GET", url); check(r.s === 200, `consultar ${url}`, r.s); }

section("3) El administrador conserva todas sus funciones");
const adminActions = [
  ["cambiar la modalidad de cierre", "PATCH", "/api/taller", { modalidadCierre: "SEMANAL" }],
  ["volver a cierre diario", "PATCH", "/api/taller", { modalidadCierre: "DIARIO" }],
  ["habilitar stock negativo", "PUT", "/api/stock/settings", { permitirStockNegativo: true }],
  ["deshabilitar stock negativo", "PUT", "/api/stock/settings", { permitirStockNegativo: false }],
  ["anular una orden", "POST", `/api/work-orders/${toCancel}/cancel`, { motivo: "cargada por error" }],
  ["anular un pago", "POST", `/api/payments/${payment}/annul`, { motivo: "cobro mal cargado" }],
  ["anular un movimiento de Caja", "POST", `/api/cash-movements/${loose}/reverse`, { motivo: "ingreso mal cargado" }],
  ["cargar un costo", "POST", "/api/costs", costBody(200)],
  ["modificar un costo", "PUT", `/api/costs/${cost}`, costBody(150)],
  ["eliminar un costo", "DELETE", `/api/costs/${cost}`],
  ["ajustar el stock a mano", "POST", "/api/stock/adjust", { productId: product, cantidad: -1, motivo: "recuento de inventario" }],
  ["cerrar la Caja", "POST", "/api/daily-closes", async () => ({ corte: await huella() })],
  ["deshacer el último cierre", "POST", async () => `/api/daily-closes/${(await admin("GET", "/api/daily-closes")).d.find((c) => c.puedeDeshacer).id}/undo`, { motivo: "cerrado por error" }],
];
for (const [what, method, url, body] of adminActions) {
  r = await admin(method, typeof url === "function" ? await url() : url, typeof body === "function" ? await body() : body);
  check(ok(r), `admin: ${what}`, `${r.s} ${r.d?.error ?? ""}`);
}

section("4) El rol se lee en cada pedido");
const techId = (await db.user.findFirst({ where: { email: `qa-perm-technician-${SUF}@example.invalid` } })).id;
await db.userTaller.updateMany({ where: { userId: techId, tallerId: taller.id }, data: { role: "admin" } });
r = await tech("PUT", "/api/stock/settings", { permitirStockNegativo: false }); check(ok(r), "al pasar a admin puede, sin volver a iniciar sesión", r.s);
await db.userTaller.updateMany({ where: { userId: techId, tallerId: taller.id }, data: { role: "technician" } });
r = await tech("PUT", "/api/stock/settings", { permitirStockNegativo: true }); check(r.s === 403, "al quitarle el rol deja de poder en el acto", r.s);

finish();
await db.$disconnect();
