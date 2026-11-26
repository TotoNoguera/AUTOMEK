// E2E de señas de turnos contra la base de QA (requiere la app: npm run qa:dev, y las cuentas de npm run qa:seed).
// Re-ejecutable: cada corrida crea sus propios clientes, vehículos y turnos. Verifica respuestas HTTP y filas reales.
import { BASE_URL, createChecker, createPrisma, loginAs, randomHex, round2, target, todayAR } from "./lib/common.mjs";

const { check, info, section, finish } = createChecker();
const db = createPrisma();
const SUF = randomHex(3);
console.log(`[QA] e2e-deposits: endpoint=${target.endpoint}, app=${BASE_URL}`);

const A = await loginAs(db, "qa-alfa@example.invalid");
const B = await loginAs(db, "qa-beta@example.invalid");
const ut = async (email) => (await db.userTaller.findFirst({ where: { user: { email } } })).tallerId;
const alfa = await ut("qa-alfa@example.invalid");
const beta = await ut("qa-beta@example.invalid");
const today = new Date(`${todayAR()}T00:00:00.000Z`);
if (await db.dailyClose.findUnique({ where: { tallerId_fecha: { tallerId: alfa, fecha: today } } })) {
  throw new Error("El taller Alfa de QA tiene la caja de hoy cerrada: no se puede probar el registro de señas.");
}

let r = await A("GET", "/api/payment-methods");
const M = Object.fromEntries(r.d.map((m) => [m.tipo, m.id]));
r = await B("GET", "/api/payment-methods");
const MB = Object.fromEntries(r.d.map((m) => [m.tipo, m.id]));

r = await A("POST", "/api/clients", { nombre: `Seña ${SUF}` });
const clientId = r.d.id;
r = await A("POST", "/api/vehicles", { clientId, patente: "S" + randomHex(3).toUpperCase(), marca: "Ford", modelo: "Ka", anio: 2018 });
const vehicleId = r.d.id;

let slot = 0;
async function newSchedule() {
  slot++;
  const hora = `${String(8 + Math.floor(slot / 60)).padStart(2, "0")}:${String(slot % 60).padStart(2, "0")}`;
  const res = await A("POST", "/api/schedules", { clientId, vehicleId, fecha: todayAR(), hora, motivo: `Reserva ${SUF}` });
  if (res.s !== 201) throw new Error(`No se pudo crear el turno: ${res.s} ${JSON.stringify(res.d)}`);
  return res.d.id;
}
const deposit = (sid, monto, methodId = M.EFECTIVO, api = A) => api("POST", `/api/schedules/${sid}/deposit`, { methodId, monto });
const convert = (sid, precio) =>
  A("POST", `/api/schedules/${sid}/to-work-order`, { motivoIngreso: "Trabajo", items: [{ descripcion: "Trabajo", cantidad: 1, precioUnitario: precio }] });
const pay = (workOrderId, monto, methodId = M.TRANSFERENCIA) => A("POST", "/api/cash-movements/ingreso", { workOrderId, methodId, monto });
const annul = (paymentId, api = A) => api("POST", `/api/payments/${paymentId}/annul`, { motivo: "Prueba de señas" });

const paymentsOf = (scheduleId) => db.payment.findMany({ where: { scheduleId }, orderBy: { createdAt: "asc" } });
const movementsOfPayments = async (ids) => {
  const own = await db.cashMovement.findMany({ where: { paymentId: { in: ids } }, orderBy: { createdAt: "asc" } });
  const reversals = await db.cashMovement.findMany({ where: { reversalOfId: { in: own.map((m) => m.id) } } });
  return [...own, ...reversals];
};
/** Total de ingresos de HOY en la caja del taller, tal como lo suman Caja, Dashboard y el cierre. */
const cashToday = async () => {
  const res = await A("GET", `/api/cash-movements?from=${todayAR()}&to=${todayAR()}`);
  return round2(res.d.filter((m) => m.tipo === "INGRESO").reduce((s, m) => s + m.monto, 0));
};
const orderMoney = async (workOrderId) => {
  const res = await A("GET", `/api/work-orders/${workOrderId}`);
  const paid = round2(res.d.payments.filter((p) => p.status === "PAGADO").reduce((s, p) => s + p.monto, 0));
  return { total: res.d.total, paid, pending: round2(res.d.total - paid), payments: res.d.payments };
};

section("1) Validaciones y aislamiento al registrar la seña");
const s1 = await newSchedule();
const before = await cashToday();
r = await deposit(s1, 20000, M.CUENTA_CORRIENTE); check(r.s === 400, "cuenta corriente no se admite como seña -> 400", r.s);
r = await deposit(s1, 0); check(r.s === 400, "monto 0 -> 400", r.s);
r = await deposit(s1, -5); check(r.s === 400, "monto negativo -> 400", r.s);
r = await deposit(s1, 10.555); check(r.s === 400, "más de 2 decimales -> 400", r.s);
r = await A("POST", `/api/schedules/${s1}/deposit`, { monto: 100 }); check(r.s === 400, "sin medio de pago -> 400", r.s);
r = await deposit(s1, 100, MB.EFECTIVO); check(r.s === 404, "medio de pago de otro taller -> 404", r.s);
r = await deposit(s1, 100, MB.EFECTIVO, B); check(r.s === 404, "Beta no puede señar un turno de Alfa -> 404", r.s);
r = await B("GET", `/api/schedules/${s1}`); check(r.s === 404, "Beta no ve el turno de Alfa -> 404", r.s);
const anon = await fetch(`${BASE_URL}/api/schedules/${s1}/deposit`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ methodId: M.EFECTIVO, monto: 100 }), redirect: "manual" });
check(anon.status === 401 || anon.status === 307, "sin sesión -> rechazado", anon.status);
check((await paymentsOf(s1)).length === 0 && (await cashToday()) === before, "ningún rechazo dejó pagos ni movió la caja");

section("2) La seña se registra una sola vez (5 envíos simultáneos)");
const burst = await Promise.all(Array.from({ length: 5 }, () => deposit(s1, 20000)));
const codes = burst.map((x) => x.s).sort().join(",");
check(codes === "201,409,409,409,409", "exactamente un 201 y cuatro 409", codes);
let ps = await paymentsOf(s1);
let movs = await movementsOfPayments(ps.map((p) => p.id));
check(ps.length === 1 && ps[0].workOrderId === null && ps[0].tallerId === alfa, "un solo pago, sin orden, del taller correcto", JSON.stringify(ps));
check(movs.length === 1 && movs[0].tipo === "INGRESO" && movs[0].categoria === "ANTICIPO" && movs[0].monto === 20000 && movs[0].workOrderId === null, "un solo ingreso en Caja (Anticipo $20.000)", JSON.stringify(movs));
check(round2((await cashToday()) - before) === 20000, "la caja de hoy sube exactamente $20.000");
r = await A("GET", `/api/schedules/${s1}`); check(r.s === 200 && r.d.payments.length === 1 && r.d.payments[0].method.tipo === "EFECTIVO", "el turno muestra la seña con su medio de pago", r.s);
r = await A("DELETE", `/api/schedules/${s1}`); check(r.s === 409, "un turno con seña no se puede eliminar -> 409", r.s);
r = await annul(ps[0].id, B); check(r.s === 404, "Beta no puede anular la seña de Alfa -> 404", r.s);

section("3) Turno -> orden: la seña se traslada sin volver a contabilizarse");
const movBefore = movs[0];
const countBefore = await db.cashMovement.count({ where: { tallerId: alfa } });
const cashBeforeConvert = await cashToday();
r = await convert(s1, 150000); check(r.s === 201, "convertir turno en orden de $150.000", `${r.s} ${JSON.stringify(r.d)}`);
const wo1 = r.d.id;
let m = await orderMoney(wo1);
check(m.total === 150000 && m.paid === 20000 && m.pending === 130000, "orden: total 150.000, abonado 20.000, pendiente 130.000", JSON.stringify([m.total, m.paid, m.pending]));
check(m.payments.length === 1 && m.payments[0].id === ps[0].id && m.payments[0].scheduleId === s1, "es el MISMO pago, identificado como seña");
const movAfter = await db.cashMovement.findUnique({ where: { id: movBefore.id } });
check(movAfter.workOrderId === wo1 && movAfter.monto === movBefore.monto && movAfter.fecha.getTime() === movBefore.fecha.getTime() && movAfter.categoria === "ANTICIPO", "el movimiento original quedó vinculado a la orden, con igual monto, fecha y categoría");
check((await db.cashMovement.count({ where: { tallerId: alfa } })) === countBefore && (await cashToday()) === cashBeforeConvert, "la conversión no crea movimientos ni cambia la caja");
r = await A("GET", "/api/debts"); check(r.d.unpaidWorkOrders.find((w) => w.id === wo1)?.pendiente === 130000, "Deudas muestra pendiente $130.000");
r = await deposit(s1, 1000); check(r.s === 409, "no admite otra seña en un turno ya convertido -> 409", r.s);
r = await convert(s1, 150000); check(r.s === 409, "no se puede convertir dos veces -> 409", r.s);

section("4) Cobro del saldo restante");
r = await pay(wo1, 150000); check(r.s === 400, "cobrar el total completo se rechaza (ya hay seña) -> 400", `${r.s}`);
const burstPay = await Promise.all(Array.from({ length: 4 }, () => pay(wo1, 130000)));
check(burstPay.filter((x) => x.s === 201).length === 1 && burstPay.every((x) => x.s === 201 || x.s === 400 || x.s === 409), "4 cobros simultáneos del saldo: entra uno solo", burstPay.map((x) => x.s).join(","));
m = await orderMoney(wo1);
check(m.paid === 150000 && m.pending === 0 && m.payments.length === 2, "orden saldada con dos pagos", JSON.stringify([m.paid, m.pending, m.payments.length]));
const woMovs = await db.cashMovement.findMany({ where: { workOrderId: wo1 }, orderBy: { createdAt: "asc" } });
check(woMovs.length === 2 && woMovs.map((x) => `${x.categoria}:${x.monto}`).join("|") === "ANTICIPO:20000|PAGO_ORDEN:130000", "Caja: seña 20.000 + cobro 130.000, dos movimientos", woMovs.map((x) => `${x.categoria}:${x.monto}`).join("|"));
check(round2((await cashToday()) - before) === 150000, "la caja de hoy refleja exactamente $150.000 (lo realmente recibido)");
r = await pay(wo1, 1); check(r.s === 400, "una orden saldada no admite más cobros -> 400", r.s);

section("5) Anulación de la seña después del traslado");
r = await annul(ps[0].id); check(r.s === 201, "anular la seña ya aplicada", `${r.s} ${JSON.stringify(r.d)}`);
r = await annul(ps[0].id); check(r.s === 409, "doble anulación -> 409", r.s);
m = await orderMoney(wo1);
check(m.paid === 130000 && m.pending === 20000, "el saldo vuelve a $20.000", JSON.stringify([m.paid, m.pending]));
const rev = await db.cashMovement.findFirst({ where: { reversalOfId: movBefore.id } });
check(rev && rev.monto === -20000 && rev.workOrderId === wo1, "contraasiento de -$20.000 vinculado a la orden");
check(round2((await cashToday()) - before) === 130000, "caja neta de hoy: $130.000");

section("6) Anulación antes de convertir, corrección y traslado con historial");
const s2 = await newSchedule();
const base2 = await cashToday();
r = await deposit(s2, 5000); const first = r.d.id;
r = await annul(first); check(r.s === 201, "anular la seña de un turno sin orden", `${r.s} ${JSON.stringify(r.d)}`);
check((await cashToday()) === base2, "la anulación compensa la caja (neto 0)");
r = await A("DELETE", `/api/schedules/${s2}`); check(r.s === 409, "con una seña anulada el turno se conserva -> 409", r.s);
r = await deposit(s2, 7500.5, M.TARJETA); check(r.s === 201, "volver a cargar la seña correcta", r.s);
r = await convert(s2, 50000); check(r.s === 201, "convertir", r.s); const wo2 = r.d.id;
m = await orderMoney(wo2);
check(m.paid === 7500.5 && m.pending === 42499.5 && m.payments.length === 2, "solo cuenta la seña vigente (pendiente 42.499,50)", JSON.stringify([m.paid, m.pending, m.payments.length]));
movs = await movementsOfPayments((await paymentsOf(s2)).map((p) => p.id));
check(movs.length === 3 && movs.every((x) => x.workOrderId === wo2), "seña anulada, contraasiento y seña vigente quedan en la orden", String(movs.length));

section("7) Turnos cancelados y seña mayor al total");
const s3 = await newSchedule();
const s3data = (await A("GET", `/api/schedules/${s3}`)).d;
const setStatus = (status) => A("PUT", `/api/schedules/${s3}`, { clientId, vehicleId, fecha: todayAR(), hora: s3data.hora, motivo: s3data.motivo, status });
await setStatus("CANCELADO");
r = await deposit(s3, 100); check(r.s === 409, "un turno cancelado no admite seña -> 409", r.s);
await setStatus("PENDIENTE");
r = await deposit(s3, 3000); const p3 = r.d.id;
const beforeCancel = await cashToday();
r = await setStatus("CANCELADO"); check(r.s === 200 && (await cashToday()) === beforeCancel, "cancelar un turno con seña no mueve la caja", r.s);
r = await convert(s3, 10000); check(r.s === 409, "un turno cancelado no se convierte -> 409", r.s);
r = await annul(p3); check(r.s === 201 && round2(beforeCancel - (await cashToday())) === 3000, "devolver la seña = anularla (sale de la caja de hoy)", r.s);
const s4 = await newSchedule();
await deposit(s4, 8000);
r = await convert(s4, 6000); check(r.s === 201, "convertir con total menor que la seña", r.s); const wo4 = r.d.id;
m = await orderMoney(wo4); check(m.pending === -2000, "queda $2.000 a favor del cliente", String(m.pending));
r = await pay(wo4, 1); check(r.s === 400, "no admite cobrar más -> 400", r.s);

section("8) Concurrencia: seña y anulación contra la conversión del turno");
let consistent = 0;
const outcomes = new Set();
for (let i = 0; i < 6; i++) {
  const sid = await newSchedule();
  const calls = [() => deposit(sid, 1000), () => convert(sid, 9000)];
  if (i % 2) calls.reverse();
  const res = await Promise.all(calls.map((c) => c()));
  const dep = res[i % 2 ? 1 : 0];
  const conv = res[i % 2 ? 0 : 1];
  const rows = await paymentsOf(sid);
  const order = (await db.schedule.findUnique({ where: { id: sid } })).workOrderId;
  const ok = conv.s === 201 && order && ((dep.s === 201 && rows.length === 1 && rows[0].workOrderId === order) || (dep.s === 409 && rows.length === 0));
  if (ok) consistent++;
  outcomes.add(`seña ${dep.s}`);
}
check(consistent === 6, "seña vs conversión: nunca queda una seña suelta en un turno convertido (6 rondas)", `${consistent}/6`);
info(`resultados observados: ${[...outcomes].join(", ")}`);
consistent = 0;
for (let i = 0; i < 6; i++) {
  const sid = await newSchedule();
  const pid = (await deposit(sid, 1000)).d.id;
  const calls = [() => annul(pid), () => convert(sid, 9000)];
  if (i % 2) calls.reverse();
  const res = await Promise.all(calls.map((c) => c()));
  const order = (await db.schedule.findUnique({ where: { id: sid } })).workOrderId;
  const rows = await movementsOfPayments([pid]);
  const p = await db.payment.findUnique({ where: { id: pid } });
  if (res.every((x) => x.s === 201) && p.status === "ANULADO" && p.workOrderId === order && rows.length === 2 && rows.every((x) => x.workOrderId === order)) consistent++;
  else info(`ronda ${i}: ${res.map((x) => `${x.s} ${x.d?.error ?? ""}`).join(" | ")}`);
}
check(consistent === 6, "anulación vs conversión: ambas terminan, sin bloqueos y todo vinculado (6 rondas)", `${consistent}/6`);

section("9) Caja de hoy cerrada");
// Se simula el cierre en Beta (QA) y se quita al terminar, salvo que ya existiera
const existingClose = await db.dailyClose.findUnique({ where: { tallerId_fecha: { tallerId: beta, fecha: today } } });
const bClient = (await B("POST", "/api/clients", { nombre: `Seña B ${SUF}` })).d.id;
const bVehicle = (await B("POST", "/api/vehicles", { clientId: bClient, patente: "B" + randomHex(3).toUpperCase(), marca: "Fiat", modelo: "Uno", anio: 2012 })).d.id;
const bSchedule = (await B("POST", "/api/schedules", { clientId: bClient, vehicleId: bVehicle, fecha: todayAR(), hora: "17:00", motivo: "QA" })).d.id;
const tempClose = existingClose ? null : await db.dailyClose.create({ data: { tallerId: beta, fecha: today, estado: "CERRADO", closedAt: new Date() } });
try {
  r = await deposit(bSchedule, 500, MB.EFECTIVO, B);
  check(r.s === 409 && (await paymentsOf(bSchedule)).length === 0, "con la caja cerrada no se registra la seña ni queda un pago suelto -> 409", r.s);
} finally {
  if (tempClose) await db.dailyClose.delete({ where: { id: tempClose.id } });
}

section("10) Integridad final");
const q = async (sql) => Number((await db.$queryRawUnsafe(sql))[0].n);
const mine = `(SELECT id FROM schedules WHERE "clientId"='${clientId}')`;
check((await q(`SELECT count(*)::int n FROM payments p WHERE p."scheduleId" IN ${mine} AND (SELECT count(*) FROM cash_movements c WHERE c."paymentId"=p.id) <> 1`)) === 0, "cada seña tiene exactamente un movimiento de ingreso");
const bad = await q(`SELECT count(*)::int n FROM work_orders w WHERE w."clientId"='${clientId}' AND round(coalesce((SELECT sum(monto) FROM payments p WHERE p."workOrderId"=w.id AND p.status='PAGADO'),0)::numeric,2) <> round(coalesce((SELECT sum(monto) FROM cash_movements c WHERE c."workOrderId"=w.id AND c.tipo='INGRESO'),0)::numeric,2)`);
check(bad === 0, "en cada orden: pagos vigentes = ingreso neto en Caja", String(bad));
check((await q(`SELECT count(*)::int n FROM payments p JOIN schedules s ON s.id=p."scheduleId" WHERE p."tallerId"<>s."tallerId" OR (p."workOrderId" IS DISTINCT FROM s."workOrderId")`)) === 0, "ninguna seña cruza talleres ni queda en una orden distinta a la de su turno");
let dbRejects = false;
try {
  await db.payment.create({ data: { tallerId: alfa, methodId: M.EFECTIVO, monto: 1 } });
} catch (e) {
  dbRejects = /payments_orden_o_turno_check/.test(String(e.message));
}
check(dbRejects, "la base rechaza un pago sin orden ni turno");
check(!A.statuses[500] && !B.statuses[500], "ninguna respuesta 500", JSON.stringify([A.statuses, B.statuses]));

await db.$disconnect();
finish();
