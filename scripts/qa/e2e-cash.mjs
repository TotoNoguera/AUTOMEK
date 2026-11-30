// E2E de Caja (importes argentinos, saldo acumulado, cierres diarios y semanales) contra la base de QA.
// Requiere la app: npm run qa:dev. Re-ejecutable: cada corrida crea sus propios talleres aislados.
// Los movimientos se cargan por la API y después se "envejecen" en la base de QA para simular el paso de los días.
import { BASE_URL, connectPg, createChecker, createPrisma, loginAs, randomHex, round2, sleep, target, todayAR } from "./lib/common.mjs";

const { check, info, section, finish } = createChecker();
const db = createPrisma();
const SUF = randomHex(3);
console.log(`[QA] e2e-cash: endpoint=${target.endpoint}, app=${BASE_URL}`);

const TODAY = todayAR();
const day = (offset) => {
  const d = new Date(`${TODAY}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const at = (d) => new Date(`${d}T12:00:00-03:00`);
const dateOf = (v) => (v ? String(v).slice(0, 10) : v);

async function newTaller(label) {
  const taller = await db.taller.create({ data: { nombre: `QA Caja ${label} ${SUF}` } });
  const email = `qa-caja-${label}-${SUF}@example.invalid`.toLowerCase();
  await db.user.create({ data: { email, name: `QA ${label}`, password: "x", userTallers: { create: { tallerId: taller.id } } } });
  const api = await loginAs(db, email);
  const methods = (await api("GET", "/api/payment-methods")).d;
  return { id: taller.id, api, M: Object.fromEntries(methods.map((m) => [m.tipo, m.id])) };
}

const ingreso = (t, monto, extra = {}) => t.api("POST", "/api/cash-movements/ingreso", { methodId: t.M.EFECTIVO, monto, ...extra });
const egreso = (t, monto) => t.api("POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto });
/** Carga un movimiento y lo ubica en un día anterior */
async function on(t, offset, tipo, monto) {
  const r = tipo === "I" ? await ingreso(t, monto) : await egreso(t, monto);
  if (r.s !== 201) throw new Error(`movimiento rechazado: ${r.s} ${JSON.stringify(r.d)}`);
  const id = r.d.cashMovement?.id ?? r.d.movement?.id ?? r.d.id;
  await db.cashMovement.update({ where: { id }, data: { fecha: at(day(offset)) } });
}
const summary = async (t, fecha) => (await t.api("GET", `/api/cash-movements/summary${fecha ? `?fecha=${fecha}` : ""}`)).d;
const closeDay = (t, fecha) => t.api("POST", "/api/daily-closes", { fecha });
const closesOf = (t) => db.dailyClose.findMany({ where: { tallerId: t.id }, orderBy: { fecha: "asc" } });
const realBalance = async (t) =>
  round2((await db.cashMovement.findMany({ where: { tallerId: t.id } })).reduce((s, m) => s + (m.tipo === "INGRESO" ? m.monto : -m.monto), 0));
const cards = (s) => `${s.dia.saldoInicial}/${s.dia.ingresos}/${s.dia.egresos}/${s.dia.saldoFinal}`;

const A = await newTaller("A");
const B = await newTaller("B");

section("Importes con puntos y comas (Caja)");
for (const [input, expected] of [["335.000", 335000], ["150.000", 150000], ["110.000", 110000], ["200.000", 200000], ["2.000", 2000], ["200300", 200300], ["1500,50", 1500.5], [110000, 110000], [0.01, 0.01], ["1.000.000.000", 1000000000]]) {
  const r = await ingreso(B, input);
  const row = await db.cashMovement.findFirst({ where: { tallerId: B.id }, orderBy: { createdAt: "desc" } });
  check(r.s === 201 && row.monto === expected, `ingreso ${JSON.stringify(input)} guarda ${expected}`, `${r.s} ${row?.monto}`);
}
let before = await db.cashMovement.count({ where: { tallerId: B.id } });
for (const bad of ["1500.50", "110,000", "110.00", "-5", "abc", "", 0, 1000000001]) {
  const r = await egreso(B, bad);
  check(r.s === 400, `egreso ${JSON.stringify(bad)} → 400`, `${r.s} ${JSON.stringify(r.d)}`);
}
check((await db.cashMovement.count({ where: { tallerId: B.id } })) === before, "los rechazados no crean movimientos");
await db.cashMovement.deleteMany({ where: { tallerId: B.id } });

section("Varios días sin cerrar: el saldo se acumula");
await on(A, -9, "I", "335.000"); await on(A, -9, "E", "20.000");
await on(A, -8, "I", "150.000");
await on(A, -7, "E", "15.000");
let s = await summary(A, day(-9));
check(cards(s) === "0/335000/20000/315000", "primer día", cards(s));
s = await summary(A, day(-8));
check(cards(s) === "315000/150000/0/465000", "al día siguiente conserva el acumulado", cards(s));
s = await summary(A);
check(cards(s) === "450000/0/0/450000" && s.dia.saldoFinal === (await realBalance(A)), "hoy, sin ningún cierre: saldo = suma real", cards(s));
check(s.periodo.desde === day(-9) && s.periodo.dias === 3, "el período abierto empieza en el primer movimiento", JSON.stringify(s.periodo));

section("Cierre diario y arrastre");
check((await summary(A, day(-9))).periodo.incluyeDiasAnteriores === false, "sin días pendientes antes: se ofrece el cierre de un día");
check((await summary(A, day(-8))).periodo.incluyeDiasAnteriores === true, "con un día pendiente antes: se ofrece cerrar el período");
let r = await closeDay(A, day(-9));
check(r.s === 201 && r.d.saldoInicial === 0 && r.d.totalIngresos === 335000 && r.d.totalEgresos === 20000 && r.d.saldoFinal === 315000 && dateOf(r.d.fechaDesde) === day(-9), "cierre del primer día", `${r.s} ${JSON.stringify(r.d)}`);
s = await summary(A, day(-8));
check(cards(s) === "315000/150000/0/465000", "el día siguiente arranca con el saldo cerrado", cards(s));

section("Días sin cierre entre dos cierres");
r = await closeDay(A, day(-7));
check(r.s === 201 && dateOf(r.d.fechaDesde) === day(-8) && r.d.saldoInicial === 315000 && r.d.totalIngresos === 150000 && r.d.totalEgresos === 15000 && r.d.saldoFinal === 450000, "el cierre incluye el día salteado", `${r.s} ${JSON.stringify(r.d)}`);
await on(A, -6, "I", "10.000");
await on(A, -4, "I", "20.000");
r = await closeDay(A, day(-3));
check(r.s === 201 && dateOf(r.d.fechaDesde) === day(-6) && r.d.totalIngresos === 30000 && r.d.saldoFinal === 480000, "varios días sin cierre quedan incluidos", `${r.s} ${JSON.stringify(r.d)}`);
for (const [label, fecha] of [["una fecha ya incluida", day(-4)], ["la misma fecha", day(-3)], ["una fecha anterior al primer cierre", day(-12)]]) {
  r = await closeDay(A, fecha);
  check(r.s === 409, `no se puede cerrar ${label} (nada se cuenta dos veces)`, r.s);
}
r = await closeDay(A, day(1));
check(r.s === 400, "no se puede cerrar una fecha futura", r.s);

section("Modalidad semanal por taller");
r = await A.api("PATCH", "/api/taller", { modalidadCierre: "SEMANAL" });
check(r.s === 200 && r.d.modalidadCierre === "SEMANAL", "A elige cierre semanal", `${r.s} ${JSON.stringify(r.d)}`);
check((await summary(A)).modalidad === "SEMANAL" && (await summary(B)).modalidad === "DIARIO", "B sigue en cierre diario");
r = await A.api("PATCH", "/api/taller", { modalidadCierre: "MENSUAL" });
check(r.s === 400, "modalidad inválida → 400", r.s);
check((await db.auditLog.count({ where: { tallerId: A.id, accion: "CASH_CLOSE_MODE_CHANGED" } })) === 1, "el cambio queda auditado");
await on(A, -2, "I", "100.000");
await on(A, -1, "E", "30.000");

section("Señas, pagos parciales y anulaciones durante la semana");
const clientId = (await A.api("POST", "/api/clients", { nombre: `Caja ${SUF}` })).d.id;
const vehicleId = (await A.api("POST", "/api/vehicles", { clientId, patente: "C" + randomHex(3).toUpperCase(), marca: "Ford", modelo: "Ka", anio: 2018, kilometraje: "102.600" })).d.id;
const turno = await A.api("POST", "/api/schedules", { clientId, vehicleId, fecha: TODAY, hora: "10:15", motivo: "Reserva" });
r = await A.api("POST", `/api/schedules/${turno.d.id}/deposit`, { methodId: A.M.EFECTIVO, monto: "20.000" });
check(r.s === 201, "seña de 20.000", `${r.s} ${JSON.stringify(r.d)}`);
r = await A.api("POST", `/api/schedules/${turno.d.id}/to-work-order`, { motivoIngreso: "Trabajo", items: [{ descripcion: "Distribución", cantidad: 1, precioUnitario: "335.000" }] });
const orderId = r.d.id;
check(r.s === 201 && r.d.total === 335000, "turno → orden con ítem de 335.000", `${r.s} ${r.d?.total}`);
r = await ingreso(A, "110.000", { workOrderId: orderId });
check(r.s === 201, "pago parcial de 110.000", `${r.s} ${JSON.stringify(r.d)}`);
const orderPaid = async () => {
  const o = (await A.api("GET", `/api/work-orders/${orderId}`)).d;
  return round2(o.payments.filter((p) => p.status === "PAGADO").reduce((sum, p) => sum + p.monto, 0));
};
check((await orderPaid()) === 130000, "cobrado 130.000, pendiente 205.000", await orderPaid());
r = await ingreso(A, "205.000,01", { workOrderId: orderId });
check(r.s >= 400 && r.s < 500, "no permite cobrar más que el pendiente", r.s);
const partial = await db.payment.findFirst({ where: { workOrderId: orderId, monto: 110000 } });
r = await A.api("POST", `/api/payments/${partial.id}/annul`, { motivo: "Prueba de caja" });
check(r.s === 201 && (await orderPaid()) === 20000, "la anulación devuelve el saldo pendiente", `${r.s} ${await orderPaid()}`);
r = await ingreso(A, "315.000", { workOrderId: orderId });
check(r.s === 201 && (await orderPaid()) === 335000, "se cancela el saldo exacto", `${r.s} ${await orderPaid()}`);

section("Consulta del acumulado y un único cierre semanal");
s = await summary(A);
check(s.periodo.desde === day(-2) && s.periodo.hasta === TODAY && s.periodo.saldoInicial === 480000 && s.periodo.ingresos === 435000 && s.periodo.egresos === 30000 && s.periodo.saldoFinal === 885000, "acumulado de la semana antes de cerrar", JSON.stringify(s.periodo));
check(s.dia.saldoFinal === (await realBalance(A)), "saldo actual = suma real de todos los movimientos", `${s.dia.saldoFinal} vs ${await realBalance(A)}`);
r = await closeDay(A, TODAY);
check(r.s === 201 && dateOf(r.d.fechaDesde) === day(-2) && r.d.saldoInicial === 480000 && r.d.saldoFinal === 885000, "un solo cierre para toda la semana", `${r.s} ${JSON.stringify(r.d)}`);
s = await summary(A);
check(s.hoyCerrado === true && s.dia.saldoFinal === 885000, "después de cerrar hoy el saldo se mantiene", cards(s));
for (const [label, call] of [["ingreso", () => ingreso(A, "1.000")], ["egreso", () => egreso(A, "1.000")]]) {
  r = await call();
  check(r.s === 409 && /ya fue cerrada/.test(r.d?.error), `con hoy cerrado, ${label} bloqueado`, `${r.s} ${r.d?.error}`);
}
s = await summary(A, day(1));
check(cards(s) === "885000/0/0/885000", "mañana arranca con el saldo del cierre semanal", cards(s));

section("Continuidad entre todos los cierres");
const chain = await closesOf(A);
check(chain.every((c, i) => (i === 0 ? c.saldoInicial === 0 : c.saldoInicial === chain[i - 1].saldoFinal)), "cada saldo inicial es el saldo final anterior");
check(chain.every((c) => round2(c.saldoInicial + c.totalIngresos - c.totalEgresos) === c.saldoFinal), "cada cierre cuadra");
check(chain.every((c, i) => i === 0 || c.fechaDesde > chain[i - 1].fecha), "los períodos no se superponen");
check(chain.at(-1).saldoFinal === (await realBalance(A)), "el último saldo final = suma real de los movimientos", `${chain.at(-1).saldoFinal} vs ${await realBalance(A)}`);

section("Aislamiento entre talleres");
s = await summary(B);
check(cards(s) === "0/0/0/0" && (await B.api("GET", "/api/daily-closes")).d.length === 0, "B no ve saldo ni cierres de A", cards(s));
check((await B.api("GET", `/api/work-orders/${orderId}`)).s === 404, "B no ve órdenes de A");

section("Compatibilidad con cierres anteriores a esta versión");
const C = await newTaller("C");
await on(C, -10, "I", 1000); await on(C, -9, "I", 700); await on(C, -8, "I", 50); await on(C, -6, "I", 25);
for (const [offset, ini, ing, fin] of [[-10, 0, 1000, 1000], [-8, 1000, 50, 1050]]) {
  await db.dailyClose.create({ data: { tallerId: C.id, fecha: new Date(`${day(offset)}T00:00:00.000Z`), estado: "CERRADO", saldoInicial: ini, totalIngresos: ing, totalEgresos: 0, saldoFinal: fin, closedAt: at(day(offset)) } });
}
const legacyBefore = JSON.stringify(await closesOf(C));
const movementsBefore = JSON.stringify(await db.cashMovement.findMany({ where: { tallerId: C.id }, orderBy: { id: "asc" } }));
s = await summary(C);
check(cards(s) === "1075/0/0/1075", "el saldo parte del último cierre guardado: el día salteado no se agrega solo", cards(s));
const listed = (await C.api("GET", "/api/daily-closes")).d;
check(listed.length === 2 && listed.every((c) => c.fechaDesde === null), "los cierres anteriores se muestran como estaban");
r = await closeDay(C, day(-1));
check(r.s === 201 && r.d.saldoInicial === 1050 && r.d.totalIngresos === 25 && r.d.saldoFinal === 1075 && dateOf(r.d.fechaDesde) === day(-7), "el primer cierre nuevo continúa la cadena", `${r.s} ${JSON.stringify(r.d)}`);
check(JSON.stringify((await closesOf(C)).slice(0, 2)) === legacyBefore, "los cierres existentes no se modificaron");
check(JSON.stringify(await db.cashMovement.findMany({ where: { tallerId: C.id }, orderBy: { id: "asc" } })) === movementsBefore, "los movimientos existentes no se modificaron");

section("Movimientos simultáneos con un cierre: nada queda afuera");
let rejected = 0;
let accepted = 0;
let missed = 0;
for (let round = 0; round < 3; round++) {
  const D = await newTaller(`D${round}`);
  await ingreso(D, "1.000");
  const calls = Array.from({ length: 14 }, (_, i) => new Promise((resolve) => setTimeout(resolve, i * 450)).then(() => ingreso(D, 100)));
  const closing = new Promise((resolve) => setTimeout(resolve, 1500 + round * 700)).then(() => closeDay(D, TODAY));
  const [closed, ...results] = await Promise.all([closing, ...calls]);
  if (closed.s !== 201) throw new Error(`no se pudo cerrar: ${closed.s} ${JSON.stringify(closed.d)}`);
  accepted += results.filter((x) => x.s === 201).length;
  rejected += results.filter((x) => x.s === 409).length;
  const odd = results.filter((x) => x.s !== 201 && x.s !== 409);
  check(odd.length === 0, `ronda ${round + 1}: cada movimiento entra o se rechaza`, JSON.stringify(odd.map((x) => x.s)));
  if ((await realBalance(D)) !== closed.d.saldoFinal) missed++;
}
check(missed === 0, "todo movimiento aceptado quedó dentro del cierre", missed);
info(`concurrencia: ${accepted} aceptados dentro del cierre, ${rejected} rechazados por caja cerrada`);

section("El bloqueo entre movimientos y cierre, forzado desde una conexión directa");
const pg = await connectPg({ appName: "automek-qa-cash-lock" });
/** Resuelve a true si la llamada todavía no respondió pasado `ms` */
const stillWaiting = async (promise, ms) => (await Promise.race([promise.then(() => false), sleep(ms).then(() => true)]));

const E = await newTaller("E");
await ingreso(E, "1.000");
await pg.query("BEGIN");
await pg.query(`SELECT id FROM tallers WHERE id = $1 FOR NO KEY UPDATE`, [E.id]); // un cierre en curso
const duringClose = ingreso(E, "500");
check(await stillWaiting(duringClose, 2500), "un movimiento espera mientras se está cerrando la caja");
await pg.query(`INSERT INTO daily_closes (id, "tallerId", fecha, estado, "saldoInicial", "totalIngresos", "totalEgresos", "saldoFinal", "createdAt", "updatedAt") VALUES ($1, $2, $3, 'CERRADO', 0, 1000, 0, 1000, now(), now())`, [`qa-lock-${SUF}`, E.id, `${TODAY} 00:00:00`]);
await pg.query("COMMIT");
r = await duringClose;
check(r.s === 409 && (await realBalance(E)) === 1000, "al confirmarse el cierre, ese movimiento se rechaza y no queda fuera del saldo", `${r.s} ${JSON.stringify(r.d)}`);

const G = await newTaller("G");
await ingreso(G, "1.000");
await pg.query("BEGIN");
await pg.query(`SELECT id FROM tallers WHERE id = $1 FOR SHARE`, [G.id]); // un movimiento en curso
const closing = closeDay(G, TODAY);
check(await stillWaiting(closing, 2500), "el cierre espera a que termine el movimiento en curso");
const parallel = await ingreso(G, "250");
check(parallel.s === 201, "otros movimientos no se frenan entre sí", parallel.s);
await pg.query("COMMIT");
r = await closing;
check(r.s === 201 && r.d.saldoFinal === (await realBalance(G)), "el cierre incluye todo lo registrado antes de confirmarse", `${r.s} ${r.d?.saldoFinal}`);
await pg.end();

section("Otros campos de importe");
r = await B.api("POST", "/api/products", { nombre: `Aceite ${SUF}`, costo: "110.000", precioVenta: "1.500,50" });
const productId = r.d?.id;
check(r.s === 201 && r.d.costo === 110000 && r.d.precioVenta === 1500.5, "producto: costo y precio", `${r.s} ${JSON.stringify(r.d)}`);
r = await B.api("POST", "/api/stock/purchase", { productId, cantidad: 2, costoUnitario: "200.000" });
check((r.s === 200 || r.s === 201) && Number((await db.product.findUnique({ where: { id: productId } })).costo) === 200000, "compra: costo unitario 200.000", `${r.s} ${JSON.stringify(r.d).slice(0, 150)}`);
r = await B.api("POST", "/api/costs", { tipo: "FIJO", categoria: "Alquiler", descripcion: "Local", monto: "2.000", mes: 1, anio: 2026 });
check(r.s === 201 && r.d.monto === 2000, "costo 2.000", `${r.s} ${r.d?.monto}`);
r = await B.api("PUT", `/api/costs/${r.d.id}`, { tipo: "FIJO", categoria: "Alquiler", descripcion: "Local", monto: "200.300", mes: 1, anio: 2026 });
check(r.s === 200 && r.d.monto === 200300, "edición de costo 200.300", `${r.s} ${r.d?.monto}`);
r = await B.api("POST", "/api/goals", { tipo: "INGRESO_MENSUAL", objetivo: "5.000.000", mes: 1, anio: 2026 });
check(r.s === 201 && r.d.objetivo === 5000000, "objetivo de ingresos 5.000.000", `${r.s} ${r.d?.objetivo}`);
const cB = (await B.api("POST", "/api/clients", { nombre: `Presu ${SUF}` })).d.id;
const vB = (await B.api("POST", "/api/vehicles", { clientId: cB, patente: "P" + randomHex(3).toUpperCase(), marca: "VW", modelo: "Gol", anio: 2015 })).d.id;
r = await B.api("POST", "/api/quotes", { clientId: cB, vehicleId: vB, items: [{ descripcion: "Kit", cantidad: 2, precioUnitario: "230.000" }] });
check(r.s === 201 && r.d.total === 460000, "presupuesto 2 × 230.000", `${r.s} ${r.d?.total}`);
r = await B.api("POST", "/api/work-orders", { clientId: cB, vehicleId: vB, motivoIngreso: "Cuenta", items: [{ descripcion: "MO", cantidad: 1, precioUnitario: "450.000" }] });
const orderB = r.d.id;
r = await B.api("POST", `/api/work-orders/${orderB}/add-item`, { descripcion: "Envío", cantidad: 1, precioUnitario: "60.000" });
check((r.s === 200 || r.s === 201) && (await db.workOrder.findUnique({ where: { id: orderB } })).total === 510000, "ítem agregado de 60.000", r.s);
r = await ingreso(B, "100.000", { workOrderId: orderB, methodId: B.M.CUENTA_CORRIENTE });
check(r.s === 201, "cargo a cuenta corriente 100.000", `${r.s} ${JSON.stringify(r.d)}`);
r = await B.api("POST", `/api/clients/${cB}/credit/payment`, { monto: "40.000" });
check((r.s === 200 || r.s === 201) && (await db.clientCredit.findFirst({ where: { tallerId: B.id, clientId: cB } })).saldo === -60000, "pago de deuda 40.000", `${r.s} ${JSON.stringify(r.d).slice(0, 150)}`);
s = await summary(B);
check(cards(s) === "0/40000/0/40000", "en Caja entra solo el pago real, no el cargo a cuenta", cards(s));

finish();
await db.$disconnect();
