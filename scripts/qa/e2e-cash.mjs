// E2E de Caja (importes argentinos, cierres manuales, deshacer, Resumen y datos anteriores) contra la base de QA.
// Requiere la app: npm run qa:dev. Re-ejecutable: cada corrida crea sus propios talleres aislados.
// Los movimientos se cargan por la API y, mientras están sin cerrar, se "envejecen" en la base de QA para simular días.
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
const at = (d, hora = "12:00") => new Date(`${d}T${hora}:00-03:00`);
const dateOf = (v) => (v ? new Date(v).toISOString().slice(0, 10) : v);

async function newTaller(label, role = "admin") {
  const taller = await db.taller.create({ data: { nombre: `QA Caja ${label} ${SUF}` } });
  const email = `qa-caja-${label}-${SUF}@example.invalid`.toLowerCase();
  await db.user.create({ data: { email, name: `QA ${label}`, password: "x", userTallers: { create: { tallerId: taller.id, role } } } });
  const api = await loginAs(db, email);
  const methods = (await api("GET", "/api/payment-methods")).d;
  return { id: taller.id, api, M: Object.fromEntries(methods.map((m) => [m.tipo, m.id])) };
}

const ingreso = (t, monto, extra = {}) => t.api("POST", "/api/cash-movements/ingreso", { methodId: t.M.EFECTIVO, monto, ...extra });
const egreso = (t, monto) => t.api("POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto });
/** Carga un movimiento y lo ubica en un día anterior (solo se puede mientras está sin cerrar) */
async function on(t, offset, tipo, monto, hora) {
  const r = tipo === "I" ? await ingreso(t, monto) : await egreso(t, monto);
  if (r.s !== 201) throw new Error(`movimiento rechazado: ${r.s} ${JSON.stringify(r.d)}`);
  await db.cashMovement.update({ where: { id: r.d.id }, data: { fecha: at(day(offset), hora) } });
  return r.d.id;
}
const ok = (r, what) => {
  if (r.s !== 201 && r.s !== 200) throw new Error(`${what}: ${r.s} ${JSON.stringify(r.d)}`);
  return r;
};
const caja = async (t) => ok(await t.api("GET", "/api/cash-movements/summary"), "resumen de caja").d;
const close = async (t, extra = {}) => t.api("POST", "/api/daily-closes", { corte: (await caja(t)).corte, ...extra });
const undo = (t, id, motivo = "Cerré por error") => t.api("POST", `/api/daily-closes/${id}/undo`, { motivo });
const lista = async (t) => ok(await t.api("GET", "/api/daily-closes"), "historial").d;
const detalle = async (t, id) => (await t.api("GET", `/api/daily-closes/${id}`)).d;
const resumen = async (t, desde, hasta) => (await t.api("GET", `/api/cash-movements/resumen?desde=${desde}&hasta=${hasta}`)).d;
const tot = (x) => `${x.ingresos}/${x.egresos}/${x.correcciones}/${x.resultado}/${x.cantidad}`;
const movimientosDe = (t) => db.cashMovement.findMany({ where: { tallerId: t.id }, orderBy: { id: "asc" } });
const neto = (rows) => round2(rows.reduce((s, m) => s + (m.tipo === "INGRESO" ? m.monto : -m.monto), 0));
const realBalance = async (t) => neto(await movimientosDe(t));
/** Todo lo que no se debe tocar de un movimiento al cerrar o deshacer */
const huellaImportes = async (t) =>
  JSON.stringify((await movimientosDe(t)).map((m) => [m.id, m.tipo, m.categoria, m.monto, m.fecha.toISOString(), m.paymentId, m.clientId, m.reversalOfId, m.descripcion]));

/** Invariantes: cada movimiento está en un cierre vigente o pendiente, y cada cierre coincide con sus movimientos */
async function integridad(t, label) {
  const closes = await db.dailyClose.findMany({ where: { tallerId: t.id, numero: { not: null } } });
  const rows = await movimientosDe(t);
  const problemas = [];
  for (const c of closes) {
    const mios = rows.filter((m) => m.closeId === c.id);
    if (c.anuladoAt) {
      if (mios.length) problemas.push(`el cierre anulado ${c.numero} conserva ${mios.length} movimientos`);
      if (!Array.isArray(c.detalle) || c.detalle.length === 0) problemas.push(`el cierre anulado ${c.numero} perdió su detalle`);
    } else {
      const ids = new Set(c.detalle.map((m) => m.id));
      if (mios.length !== ids.size || mios.some((m) => !ids.has(m.id))) problemas.push(`cierre ${c.numero}: asignados ${mios.length} y foto ${ids.size}`);
      if (round2(c.totalIngresos - c.totalEgresos + c.totalCorrecciones) !== neto(mios)) problemas.push(`cierre ${c.numero}: totales ${c.totalIngresos}-${c.totalEgresos}+${c.totalCorrecciones} y movimientos ${neto(mios)}`);
    }
  }
  const pendiente = await caja(t);
  const vigentes = closes.filter((c) => !c.anuladoAt);
  const enCierres = rows.filter((m) => m.closeId).length;
  if (enCierres + pendiente.registros !== rows.length) problemas.push(`registros: ${enCierres} en cierres + ${pendiente.registros} pendientes ≠ ${rows.length}`);
  const suma = round2(vigentes.reduce((s, c) => s + c.totalIngresos - c.totalEgresos + c.totalCorrecciones, 0) + pendiente.resultado);
  if (suma !== neto(rows)) problemas.push(`suma de cierres + pendiente ${suma} ≠ movimientos ${neto(rows)}`);
  check(problemas.length === 0, `${label}: nada duplicado ni fuera (cierres + pendiente = movimientos)`, problemas.join(" | "));
}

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

section("Cerrar después de varios días: el cierre toma todo lo pendiente");
let s = await caja(A);
check(tot(s) === "0/0/0/0/0" && s.ultimoCierre === null && s.registros === 0, "taller nuevo: todo en cero y sin último cierre", tot(s));
let r = await close(A);
check(r.s === 409 && /No hay movimientos/.test(r.d?.error), "no se puede cerrar sin movimientos", `${r.s} ${r.d?.error}`);
await on(A, -5, "I", "335.000"); await on(A, -5, "E", "20.000");
await on(A, -3, "I", "150.000");
await on(A, -1, "E", "15.000");
s = await caja(A);
check(tot(s) === "485000/35000/0/450000/4", "lo pendiente de cinco días se ve junto", tot(s));
const antesDeCerrar = await huellaImportes(A);
r = await close(A, { notas: "Varios días" });
check(r.s === 201 && r.d.numero === 1 && tot(r.d) === "485000/35000/0/450000/4", "un solo cierre con los cinco días", `${r.s} ${JSON.stringify(r.d)}`);
const cierre1 = r.d.id;
let row = await db.dailyClose.findUnique({ where: { id: cierre1 } });
check(dateOf(row.fechaDesde) === day(-5) && dateOf(row.fecha) === TODAY && row.saldoInicial === 0 && row.saldoFinal === 0 && row.cerradoPorId === A.api.userId && row.notas === "Varios días", "guarda desde, hasta, autor y nota, sin saldos encadenados", JSON.stringify({ ...row, detalle: undefined }));
check((await huellaImportes(A)) === antesDeCerrar, "cerrar no cambia ningún movimiento ni crea otros");
s = await caja(A);
check(tot(s) === "0/0/0/0/0" && s.registros === 0 && s.ultimoCierre?.numero === 1, "empieza un período nuevo en cero", `${tot(s)} ${JSON.stringify(s.ultimoCierre)}`);
await integridad(A, "tras el primer cierre");

section("Varios cierres en el mismo día, sin esperar a mañana");
const ids = [cierre1];
for (const [numero, cargas, esperado] of [
  [2, [["I", "100.000"]], "100000/0/0/100000/1"],
  [3, [["I", "200.000"], ["E", "250.000"]], "200000/250000/0/-50000/2"],
  [4, [["E", "1.000"]], "0/1000/0/-1000/1"],
]) {
  for (const [tipo, monto] of cargas) ok(tipo === "I" ? await ingreso(A, monto) : await egreso(A, monto), "carga tras cerrar");
  s = await caja(A);
  check(tot(s) === esperado, `antes del cierre ${numero}: solo lo posterior al cierre anterior`, tot(s));
  r = await close(A);
  check(r.s === 201 && r.d.numero === numero && tot(r.d) === esperado, `cierre ${numero} del mismo día`, `${r.s} ${JSON.stringify(r.d)}`);
  ids.push(r.d.id);
}
const [, c2, c3, c4] = ids;
check((await db.dailyClose.count({ where: { tallerId: A.id, fecha: new Date(`${TODAY}T00:00:00.000Z`) } })) === 4, "hay cuatro cierres con la fecha de hoy");
const fotos = (await Promise.all(ids.map((id) => detalle(A, id)))).map((d) => d.movimientos.map((m) => m.id));
check(new Set(fotos.flat()).size === fotos.flat().length && fotos.flat().length === 8, "ningún movimiento aparece en dos cierres", JSON.stringify(fotos.map((f) => f.length)));
await integridad(A, "con cuatro cierres");

section("Deshacer el último cierre");
let l = await lista(A);
check(l.filter((c) => c.puedeDeshacer).map((c) => c.numero).join() === "4", "solo el último ofrece deshacer", JSON.stringify(l.map((c) => [c.numero, c.puedeDeshacer])));
for (const [id, nombre] of [[cierre1, "el primero"], [c3, "el anteúltimo"]]) {
  r = await undo(A, id);
  check(r.s === 409 && /último cierre/.test(r.d?.error), `no se puede deshacer ${nombre}`, `${r.s} ${r.d?.error}`);
}
for (const motivo of ["", "  ", "no"]) {
  r = await undo(A, c4, motivo);
  check(r.s === 400, `motivo ${JSON.stringify(motivo)} → 400`, r.s);
}
// con movimientos posteriores al cierre
ok(await ingreso(A, "7.000"), "movimiento posterior");
ok(await ingreso(A, "3.000"), "movimiento posterior");
const antesDeDeshacer = await huellaImportes(A);
const fotoC4 = JSON.stringify((await db.dailyClose.findUnique({ where: { id: c4 } })).detalle);
r = await undo(A, c4, "Cerré por error");
check(r.s === 200 && r.d.numero === 4 && r.d.devueltos === 1, "deshace el último aunque haya movimientos posteriores", `${r.s} ${JSON.stringify(r.d)}`);
s = await caja(A);
check(tot(s) === "10000/1000/0/9000/3" && s.registros === 3, "sus movimientos se juntan con los posteriores", `${tot(s)} ${s.registros}`);
check((await huellaImportes(A)) === antesDeDeshacer, "no cambia importes ni crea movimientos");
row = await db.dailyClose.findUnique({ where: { id: c4 } });
check(row.anuladoAt && row.anuladoPorId === A.api.userId && row.anuladoMotivo === "Cerré por error" && row.totalEgresos === 1000 && JSON.stringify(row.detalle) === fotoC4, "queda anulado con autor, fecha, motivo, totales y detalle originales");
l = await lista(A);
const anulado = l.find((c) => c.id === c4);
check(anulado.anulado?.motivo === "Cerré por error" && anulado.anulado.por === "QA A" && anulado.egresos === 1000, "sigue visible en el historial como anulado", JSON.stringify(anulado));
check((await detalle(A, c4)).movimientos.length === 1, "el cierre anulado conserva su detalle");
check(l.every((c) => !c.puedeDeshacer), "después de deshacer no se habilita el anterior (un solo paso)", JSON.stringify(l.map((c) => [c.numero, c.puedeDeshacer])));
r = await undo(A, c3);
check(r.s === 409, "el cierre anterior no se puede deshacer en cadena", r.s);
r = await undo(A, c4, "otra vez");
check(r.s === 409 && /ya fue deshecho/.test(r.d?.error), "un cierre no se deshace dos veces", `${r.s} ${r.d?.error}`);
check((await db.auditLog.count({ where: { tallerId: A.id, accion: "DAILY_CLOSE_REOPENED", userId: A.api.userId } })) === 1, "deshacer queda auditado una sola vez");
await integridad(A, "tras deshacer");
r = await close(A);
check(r.s === 201 && r.d.numero === 5 && tot(r.d) === "10000/1000/0/9000/3", "el nuevo cierre toma lo devuelto junto con lo posterior (número nuevo)", `${r.s} ${JSON.stringify(r.d)}`);
const c5 = r.d.id;
check((await lista(A)).filter((c) => c.puedeDeshacer).map((c) => c.id).join() === c5, "el cierre nuevo vuelve a poder deshacerse");
await integridad(A, "tras volver a cerrar");

section("Anular un movimiento ya cerrado: la anulación entra en el período nuevo");
const original = await db.cashMovement.findFirst({ where: { tallerId: A.id, closeId: c2 } });
const fotoC2 = JSON.stringify(await db.dailyClose.findUnique({ where: { id: c2 } }));
r = await A.api("POST", `/api/cash-movements/${original.id}/reverse`, { motivo: "Cargado mal" });
check(r.s === 201, "se puede anular aunque ya haya cierres hoy", `${r.s} ${JSON.stringify(r.d)}`);
ok(await ingreso(A, "90.000"), "carga corregida");
s = await caja(A);
check(tot(s) === "90000/0/-100000/-10000/2", "se informa aparte: ingresos no quedan negativos", tot(s));
check(JSON.stringify(await db.dailyClose.findUnique({ where: { id: c2 } })) === fotoC2 && (await db.cashMovement.findUnique({ where: { id: original.id } })).closeId === c2, "el cierre original no cambia");
check((await detalle(A, c2)).movimientos[0].anulado === true, "en el detalle del cierre se marca como anulado después");
await integridad(A, "con una anulación de un período cerrado");

section("La base protege lo cerrado");
const pg = await connectPg({ appName: "automek-qa-cash-lock" });
const rechaza = async (sql, params) => {
  try {
    await pg.query("BEGIN");
    await pg.query(sql, params);
    await pg.query("ROLLBACK");
    return "aceptado";
  } catch (error) {
    await pg.query("ROLLBACK");
    return error.message;
  }
};
const protegido = await db.cashMovement.findFirst({ where: { tallerId: A.id, closeId: c5 } });
for (const [label, sql, params] of [
  ["cambiar el importe", `UPDATE cash_movements SET monto = monto + 1 WHERE id = $1`, [protegido.id]],
  ["cambiar la fecha", `UPDATE cash_movements SET fecha = fecha - interval '1 day' WHERE id = $1`, [protegido.id]],
  ["borrarlo", `DELETE FROM cash_movements WHERE id = $1`, [protegido.id]],
  ["moverlo a otro cierre", `UPDATE cash_movements SET "closeId" = $2 WHERE id = $1`, [protegido.id, c2]],
  ["sacarlo de un cierre vigente", `UPDATE cash_movements SET "closeId" = NULL WHERE id = $1`, [protegido.id]],
  ["borrar un cierre", `DELETE FROM daily_closes WHERE id = $1`, [c5]],
  ["editar los totales de un cierre", `UPDATE daily_closes SET "totalIngresos" = 1 WHERE id = $1`, [c5]],
  ["revivir un cierre anulado", `UPDATE daily_closes SET "anuladoAt" = NULL, "anuladoPorId" = NULL, "anuladoMotivo" = NULL WHERE id = $1`, [c4]],
]) {
  const out = await rechaza(sql, params);
  check(/CAJA_(MOVIMIENTO|CIERRE)_PROTEGIDO/.test(out), `la base rechaza ${label}`, out);
}

section("Señas: convertir el turno en orden después de cerrar");
const clientId = (await A.api("POST", "/api/clients", { nombre: `Caja ${SUF}` })).d.id;
const vehicleId = (await A.api("POST", "/api/vehicles", { clientId, patente: "C" + randomHex(3).toUpperCase(), marca: "Ford", modelo: "Ka", anio: 2018, kilometraje: "102.600" })).d.id;
const turno = await A.api("POST", "/api/schedules", { clientId, vehicleId, fecha: TODAY, hora: "10:15", motivo: "Reserva" });
r = await A.api("POST", `/api/schedules/${turno.d.id}/deposit`, { methodId: A.M.EFECTIVO, monto: "20.000" });
check(r.s === 201, "seña de 20.000 el mismo día en que ya se cerró", `${r.s} ${JSON.stringify(r.d)}`);
const conSena = ok(await close(A), "cierre con la seña").d;
const movSena = await db.cashMovement.findFirst({ where: { tallerId: A.id, closeId: conSena.id, categoria: "ANTICIPO", monto: 20000 } });
r = await A.api("POST", `/api/schedules/${turno.d.id}/to-work-order`, { motivoIngreso: "Trabajo", items: [{ descripcion: "Distribución", cantidad: 1, precioUnitario: "335.000" }] });
const orderId = r.d.id;
const trasConvertir = await db.cashMovement.findUnique({ where: { id: movSena.id } });
check(r.s === 201 && trasConvertir.workOrderId === orderId && trasConvertir.closeId === conSena.id && trasConvertir.monto === 20000, "la seña cerrada queda vinculada a la orden sin moverse de su cierre", `${r.s} ${JSON.stringify(r.d)}`);
check((await caja(A)).registros === 0, "convertir no genera movimientos");
r = await ingreso(A, "110.000", { workOrderId: orderId });
check(r.s === 201, "pago parcial de 110.000", `${r.s} ${JSON.stringify(r.d)}`);
const orderPaid = async () => {
  const o = (await A.api("GET", `/api/work-orders/${orderId}`)).d;
  return round2(o.payments.filter((p) => p.status === "PAGADO").reduce((sum, p) => sum + p.monto, 0));
};
check((await orderPaid()) === 130000, "cobrado 130.000, pendiente 205.000", await orderPaid());
r = await ingreso(A, "205.000,01", { workOrderId: orderId });
check(r.s >= 400 && r.s < 500, "no permite cobrar más que el pendiente", r.s);
const conParcial = ok(await close(A), "cierre del pago parcial").d;
const partial = await db.payment.findFirst({ where: { workOrderId: orderId, monto: 110000 } });
r = await A.api("POST", `/api/payments/${partial.id}/annul`, { motivo: "Prueba de caja" });
check(r.s === 201 && (await orderPaid()) === 20000, "anular un cobro cerrado devuelve el saldo pendiente de la orden", `${r.s} ${await orderPaid()}`);
r = await ingreso(A, "315.000", { workOrderId: orderId });
check(r.s === 201 && (await orderPaid()) === 335000, "se cancela el saldo exacto", `${r.s} ${await orderPaid()}`);
s = await caja(A);
check(tot(s) === "315000/0/-110000/205000/2", "período actual: cobro nuevo y anulación del cerrado", tot(s));
check((await db.dailyClose.findUnique({ where: { id: conParcial.id } })).totalIngresos === 110000, "el cierre del pago parcial conserva su importe");
await integridad(A, "tras señas, cobros y anulaciones");

section("Doble clic y reintentos");
const R = await newTaller("R");
ok(await ingreso(R, "1.000"), "carga");
let corte = (await caja(R)).corte;
const key = { "idempotency-key": `cierre-${SUF}-0001` };
const rafaga = await Promise.all(Array.from({ length: 5 }, () => R.api("POST", "/api/daily-closes", { corte }, key)));
check(rafaga.every((x) => x.s === 201 && x.d.id === rafaga[0].d.id), "cinco envíos iguales: todos reciben el mismo cierre", JSON.stringify(rafaga.map((x) => x.s)));
check((await db.dailyClose.count({ where: { tallerId: R.id } })) === 1, "se creó un solo cierre");
r = await R.api("POST", "/api/daily-closes", { corte }, key);
check(r.s === 201 && r.replayed && r.d.id === rafaga[0].d.id, "reintentar devuelve el cierre ya guardado", `${r.s} ${r.replayed}`);
r = await R.api("POST", "/api/daily-closes", { corte, notas: "otra cosa" }, key);
check(r.s === 422, "la misma clave con otro contenido se rechaza", r.s);
const idR = rafaga[0].d.id;
const undoKey = { "idempotency-key": `deshacer-${SUF}-0001` };
const rafagaUndo = await Promise.all(Array.from({ length: 5 }, () => R.api("POST", `/api/daily-closes/${idR}/undo`, { motivo: "Doble clic" }, undoKey)));
check(rafagaUndo.every((x) => x.s === 200 && x.d.numero === 1), "cinco «deshacer» iguales se aplican una vez", JSON.stringify(rafagaUndo.map((x) => x.s)));
check((await db.auditLog.count({ where: { tallerId: R.id, accion: "DAILY_CLOSE_REOPENED" } })) === 1, "una sola auditoría de deshacer");
r = await R.api("POST", "/api/daily-closes", { corte }, { "idempotency-key": `cierre-${SUF}-0002` });
check(r.s === 409 && /cambió/.test(r.d?.error), "la huella vieja no sirve después de deshacer", `${r.s} ${r.d?.error}`);
await integridad(R, "tras los reintentos");

section("Cambios entre el resumen y la confirmación");
corte = (await caja(R)).corte;
ok(await ingreso(R, "500"), "movimiento que entra mientras se mira la confirmación");
r = await R.api("POST", "/api/daily-closes", { corte });
check(r.s === 409 && /cambió/.test(r.d?.error) && (await db.cashMovement.count({ where: { tallerId: R.id, closeId: { not: null } } })) === 0, "no cierra algo distinto de lo que se mostró", `${r.s} ${r.d?.error}`);
for (const body of [{}, { fecha: TODAY }, { corte: "x" }]) {
  r = await R.api("POST", "/api/daily-closes", body);
  check(r.s === 400 && /recargá/i.test(r.d?.error), `pantalla vieja ${JSON.stringify(body)} → pide recargar`, `${r.s} ${r.d?.error}`);
}

section("Dos cierres simultáneos");
for (let round = 0; round < 3; round++) {
  const D = await newTaller(`S${round}`);
  ok(await ingreso(D, "1.000"), "carga");
  corte = (await caja(D)).corte;
  const [x, y] = await Promise.all([D.api("POST", "/api/daily-closes", { corte }), D.api("POST", "/api/daily-closes", { corte })]);
  const codes = [x.s, y.s].sort().join();
  check(codes === "201,409" && (await db.dailyClose.count({ where: { tallerId: D.id } })) === 1, `ronda ${round + 1}: se guarda exactamente uno`, codes);
  await integridad(D, `ronda ${round + 1}`);
}

section("Movimientos que llegan mientras se cierra: ninguno se rechaza ni queda afuera");
let reintentos = 0;
for (let round = 0; round < 3; round++) {
  const D = await newTaller(`D${round}`);
  ok(await ingreso(D, "1.000"), "carga");
  const calls = Array.from({ length: 14 }, (_, i) => new Promise((resolve) => setTimeout(resolve, i * 450)).then(() => ingreso(D, 100)));
  const closing = (async () => {
    await sleep(1500 + round * 700);
    for (let intento = 0; intento < 12; intento++) {
      const out = await close(D);
      if (out.s !== 409) return out;
      reintentos++;
    }
    return { s: 409, d: { error: "no logró cerrar" } };
  })();
  const [closed, ...results] = await Promise.all([closing, ...calls]);
  check(results.every((x) => x.s === 201), `ronda ${round + 1}: los 14 movimientos se aceptan`, JSON.stringify(results.map((x) => x.s)));
  check(closed.s === 201 || closed.s === 409, `ronda ${round + 1}: el cierre se guarda o pide revisar`, `${closed.s} ${JSON.stringify(closed.d)}`);
  await integridad(D, `ronda ${round + 1}`);
}
info(`el cierre pidió revisar ${reintentos} veces porque entraron movimientos`);

section("Anular y cerrar a la vez");
const X = await newTaller("X");
for (let round = 0; round < 4; round++) {
  const m = ok(await ingreso(X, "1.000"), "carga").d;
  corte = (await caja(X)).corte;
  const [rev, cl] = await Promise.all([
    X.api("POST", `/api/cash-movements/${m.id}/reverse`, { motivo: "A la vez" }),
    X.api("POST", "/api/daily-closes", { corte }),
  ]);
  check(rev.s === 201 && (cl.s === 201 || cl.s === 409), `ronda ${round + 1}: sin bloqueos cruzados ni errores`, `anular ${rev.s} ${JSON.stringify(rev.d).slice(0, 120)} | cerrar ${cl.s} ${JSON.stringify(cl.d).slice(0, 120)}`);
}
await integridad(X, "tras anular y cerrar a la vez");

section("El bloqueo entre movimientos y cierre, forzado desde una conexión directa");
/** Resuelve a true si la llamada todavía no respondió pasado `ms` */
const stillWaiting = async (promise, ms) => await Promise.race([promise.then(() => false), sleep(ms).then(() => true)]);
const E = await newTaller("E");
ok(await ingreso(E, "1.000"), "carga");
await pg.query("BEGIN");
await pg.query(`SELECT id FROM tallers WHERE id = $1 FOR NO KEY UPDATE`, [E.id]); // un cierre en curso
const duringClose = ingreso(E, "500");
check(await stillWaiting(duringClose, 2500), "un movimiento espera mientras se está cerrando la caja");
await pg.query("COMMIT");
r = await duringClose;
check(r.s === 201 && (await caja(E)).resultado === 1500, "al terminar, el movimiento se registra", `${r.s} ${JSON.stringify(r.d)}`);

const G = await newTaller("G");
ok(await ingreso(G, "1.000"), "carga");
corte = (await caja(G)).corte;
await pg.query("BEGIN");
await pg.query(`SELECT id FROM tallers WHERE id = $1 FOR SHARE`, [G.id]); // un movimiento en curso, todavía sin confirmar
await pg.query(`INSERT INTO cash_movements (id, "tallerId", tipo, categoria, monto, fecha, "createdAt", "updatedAt") VALUES ($1, $2, 'INGRESO', 'ANTICIPO', 777, now() at time zone 'utc', now() at time zone 'utc', now() at time zone 'utc')`, [`qa-lock-${SUF}`, G.id]);
const closing = G.api("POST", "/api/daily-closes", { corte });
check(await stillWaiting(closing, 2500), "el cierre espera a que termine el movimiento en curso");
const parallel = await ingreso(G, "250");
check(parallel.s === 201, "otros movimientos no se frenan entre sí", parallel.s);
await pg.query("COMMIT");
r = await closing;
check(r.s === 409 && (await caja(G)).resultado === 2027, "el cierre ve lo que entró y pide revisar: nada queda afuera", `${r.s} ${JSON.stringify(r.d)}`);
await integridad(G, "tras el bloqueo forzado");

section("Resumen: independiente de la cantidad de cierres");
const W1 = await newTaller("W1");
const W2 = await newTaller("W2");
const semana = [[-6, "E", 120000], [-6, "I", 300000], [-4, "I", 500000], [-4, "E", 200000], [-2, "I", 150000], [0, "I", 600000], [0, "E", 100000]];
for (const [i, [offset, tipo, monto]] of semana.entries()) {
  for (const t of [W1, W2]) {
    if (offset === 0) ok(tipo === "I" ? await ingreso(t, monto) : await egreso(t, monto), "carga de hoy");
    else await on(t, offset, tipo, monto);
  }
  if (i < semana.length - 1 && i % 2 === 1) ok(await close(W1), "W1 cierra seguido");
}
const sinTotales = (x) => JSON.stringify({ desde: x.desde, hasta: x.hasta, t: tot(x) });
const r1 = await resumen(W1, day(-6), TODAY);
const r2 = await resumen(W2, day(-6), TODAY);
check(tot(r1) === "1550000/420000/0/1130000/7" && sinTotales(r1) === sinTotales(r2), "con varios cierres o ninguno, el resumen es idéntico", `${tot(r1)} | ${tot(r2)}`);
const ultimo = ok(await close(W1), "cierre extra").d;
check(sinTotales(await resumen(W1, day(-6), TODAY)) === sinTotales(r1), "cerrar otra vez no cambia el resumen");
ok(await undo(W1, ultimo.id), "deshacer");
check(sinTotales(await resumen(W1, day(-6), TODAY)) === sinTotales(r1), "deshacer tampoco lo cambia");
ok(await close(W2), "W2 cierra una sola vez");
check(sinTotales(await resumen(W2, day(-6), TODAY)) === sinTotales(r1), "un único cierre da el mismo resumen");
check(tot(await resumen(W1, day(-4), day(-4))) === "500000/200000/0/300000/2", "rango de un día");
await on(W1, -9, "I", 11, "23:59");
await on(W1, -8, "I", 22, "00:00");
check(tot(await resumen(W1, day(-9), day(-9))) === "11/0/0/11/1" && tot(await resumen(W1, day(-8), day(-8))) === "22/0/0/22/1", "el día se corta a medianoche de Argentina");
for (const q of [`desde=${TODAY}&hasta=${day(-1)}`, "desde=2026-02-31&hasta=2026-03-01", "desde=&hasta="]) {
  r = await W1.api("GET", `/api/cash-movements/resumen?${q}`);
  check(r.s === 400, `rango inválido (${q}) → 400`, r.s);
}

section("Aislamiento entre talleres");
const ajeno = (await lista(A)).find((c) => !c.anulado && !c.historico);
s = await caja(B);
check(tot(s) === "0/0/0/0/0" && (await lista(B)).length === 0, "B no ve movimientos ni cierres de A", tot(s));
r = await B.api("GET", `/api/daily-closes/${ajeno.id}`);
check(r.s === 404, "B no ve el detalle de un cierre de A", r.s);
const fotoAjeno = JSON.stringify(await db.dailyClose.findUnique({ where: { id: ajeno.id } }));
r = await undo(B, ajeno.id);
check(r.s === 404 && JSON.stringify(await db.dailyClose.findUnique({ where: { id: ajeno.id } })) === fotoAjeno, "B no puede deshacer un cierre de A", r.s);
ok(await ingreso(A, "999"), "pendiente de A");
const corteA = (await caja(A)).corte;
r = await B.api("POST", "/api/daily-closes", { corte: corteA });
check(r.s === 409 && (await db.dailyClose.count({ where: { tallerId: B.id } })) === 0, "la huella de A no sirve en B", r.s);
check(tot(await resumen(B, day(-30), TODAY)) === "0/0/0/0/0", "el resumen de B no incluye datos de A");
check((await B.api("GET", `/api/work-orders/${orderId}`)).s === 404, "B no ve órdenes de A");

section("Talleres con cierres anteriores a esta versión");
const C = await newTaller("C");
const viejos = [await on(C, -10, "I", 1000), await on(C, -9, "I", 700), await on(C, -8, "I", 50)];
const recientes = [await on(C, -6, "I", 25)];
for (const [offset, ini, ing, fin] of [[-10, 0, 1000, 1000], [-8, 1000, 50, 1050]]) {
  await db.dailyClose.create({ data: { tallerId: C.id, fecha: new Date(`${day(offset)}T00:00:00.000Z`), estado: "CERRADO", saldoInicial: ini, totalIngresos: ing, totalEgresos: 0, saldoFinal: fin, closedAt: at(day(offset), "20:00") } });
}
const legacyRows = () => db.dailyClose.findMany({ where: { tallerId: C.id, numero: null }, orderBy: { fecha: "asc" } });
const legacyBefore = JSON.stringify(await legacyRows());
const movementsBefore = await huellaImportes(C);
s = await caja(C);
check(tot(s) === "25/0/0/25/1" && s.movimientos[0].id === recientes[0], "el período pendiente arranca después del último cierre anterior; el día que quedó afuera no entra", `${tot(s)}`);
check(s.ultimoCierre.numero === null && s.ultimoCierre.dia === day(-8), "muestra el último cierre anterior", JSON.stringify(s.ultimoCierre));
l = await lista(C);
check(l.length === 2 && l.every((c) => c.historico && !c.puedeDeshacer && c.cantidad === null) && l.map((c) => `${c.saldoInicial}>${c.saldoFinal}`).join() === "1000>1050,0>1000", "los anteriores se listan con sus saldos guardados y sin deshacer", JSON.stringify(l[0]));
let d = await detalle(C, l.find((c) => c.dia === day(-8)).id);
check(d.reconstruido === true && d.coincide === true && d.movimientos.map((m) => m.id).join() === viejos[2], "detalle reconstruido por fechas que coincide", JSON.stringify([d.coincide, d.movimientos.length]));
check((await resumen(C, day(-10), TODAY)).resultado === 1775, "el resumen por fechas incluye todo, también lo que ningún cierre incluyó");
r = await undo(C, l[0].id);
check(r.s === 409 && /anteriores/.test(r.d?.error), "un cierre anterior no se puede deshacer", `${r.s} ${r.d?.error}`);
r = await close(C);
check(r.s === 201 && r.d.numero === 1 && tot(r.d) === "25/0/0/25/1", "el primer cierre nuevo toma solo lo pendiente", `${r.s} ${JSON.stringify(r.d)}`);
const nuevoC = r.d.id;
ok(await undo(C, nuevoC), "deshacer el primero nuevo");
check(tot(await caja(C)) === "25/0/0/25/1", "al deshacerlo no aparecen movimientos históricos");
ok(await close(C), "volver a cerrar");
check(JSON.stringify(await legacyRows()) === legacyBefore, "los cierres existentes no se modificaron");
check((await huellaImportes(C)) === movementsBefore, "los movimientos existentes no se modificaron");
check((await db.cashMovement.count({ where: { id: { in: viejos }, closeId: null } })) === 3, "los movimientos antiguos siguen sin cierre asignado");

const H = await newTaller("H");
const antesDelCierre = ok(await ingreso(H, "1.000"), "antes").d.id;
await db.cashMovement.update({ where: { id: antesDelCierre }, data: { fecha: new Date(Date.now() - 120000) } });
await db.dailyClose.create({ data: { tallerId: H.id, fecha: new Date(`${TODAY}T00:00:00.000Z`), estado: "CERRADO", totalIngresos: 1000, saldoFinal: 1000, closedAt: new Date(Date.now() - 60000) } });
r = await ingreso(H, "300");
check(r.s === 201 && tot(await caja(H)) === "300/0/0/300/1", "cerrado hoy con la versión anterior: se sigue cargando y solo lo nuevo queda pendiente", `${r.s} ${tot(await caja(H))}`);
r = await close(H);
check(r.s === 201 && r.d.numero === 1 && r.d.resultado === 300, "y se puede volver a cerrar hoy", `${r.s} ${JSON.stringify(r.d)}`);
d = await detalle(H, (await lista(H)).find((c) => c.historico).id);
check(d.coincide === true && d.movimientos.map((m) => m.id).join() === antesDelCierre, "el detalle del cierre anterior no toma lo cargado después", JSON.stringify([d.coincide, d.movimientos.length]));

const I = await newTaller("I");
await on(I, -3, "I", 10); const ayer = await on(I, -1, "I", 40); const hoy = ok(await ingreso(I, "5"), "hoy").d.id;
await db.dailyClose.create({ data: { tallerId: I.id, fecha: new Date(`${day(-2)}T00:00:00.000Z`), fechaDesde: new Date(`${day(-3)}T00:00:00.000Z`), estado: "CERRADO", totalIngresos: 999, saldoFinal: 999, closedAt: new Date() } });
s = await caja(I);
check(s.movimientos.map((m) => m.id).sort().join() === [ayer, hoy].sort().join(), "cierre anterior hecho con fecha atrasada: lo posterior a su fecha sigue pendiente", tot(s));
d = await detalle(I, (await lista(I))[0].id);
check(d.reconstruido && d.coincide === false && d.ingresos === 999, "si la reconstrucción no coincide se avisa y se conservan los importes guardados", JSON.stringify([d.coincide, d.ingresos]));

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
s = await caja(B);
check(tot(s) === "40000/0/0/40000/1", "en Caja entra solo el pago real, no el cargo a cuenta", tot(s));
ok(await close(B), "cierre con pago de deuda");
const movDeuda = await db.cashMovement.findFirst({ where: { tallerId: B.id, clientId: cB, closeId: { not: null } } });
r = await B.api("POST", `/api/cash-movements/${movDeuda.id}/reverse`, { motivo: "Pago mal cargado" });
check(r.s === 201 && (await db.clientCredit.findFirst({ where: { tallerId: B.id, clientId: cB } })).saldo === -100000 && (await caja(B)).correcciones === -40000, "anular un pago de deuda ya cerrado repone la deuda", `${r.s}`);

section("Punto de partida configurado para un taller (y un taller gemelo sin configurar)");
/** Historia con un cierre anterior que contiene pruebas, anuladas después de cerrar */
async function conPruebasAnuladas(label) {
  const t = await newTaller(label);
  const reales = [await on(t, -4, "I", 700), await on(t, -4, "E", 450)];
  const pruebas = [await on(t, -2, "I", 100000, "11:53"), await on(t, -2, "E", 100000, "11:54"), await on(t, -2, "I", 200000, "12:02")];
  await db.dailyClose.create({ data: { tallerId: t.id, fecha: new Date(`${day(-2)}T00:00:00.000Z`), estado: "CERRADO", totalIngresos: 300000, totalEgresos: 100000, saldoFinal: 200000, closedAt: at(day(-2), "12:05") } });
  const anulaciones = [];
  for (const [i, id] of pruebas.entries()) {
    const x = ok(await t.api("POST", `/api/cash-movements/${id}/reverse`, { motivo: "prueba" }), "anular prueba").d;
    await db.cashMovement.update({ where: { id: x.id }, data: { fecha: at(day(-1), `09:3${i}`) } });
    anulaciones.push(x.id);
  }
  return { ...t, historicos: [...reales, ...pruebas, ...anulaciones] };
}
const P = await conPruebasAnuladas("P");
const Q = await conPruebasAnuladas("Q");
const desdeP = at(day(-1), "10:00");
const fijar = (t, desde) => db.cajaInicio.create({ data: { tallerId: t.id, desde, motivo: "Nueva etapa (QA)", autorizadoPor: "Pruebas QA" } });
s = await caja(P);
check(tot(s) === "0/0/-200000/-200000/3" && s.etapa === null, "sin configurar, las anulaciones aparecen en el período", tot(s));
const historiaP = await huellaImportes(P);
const cierresP = JSON.stringify(await db.dailyClose.findMany({ where: { tallerId: P.id } }));
const sinMarca = (x) => JSON.stringify({ ...x, inicioEtapa: undefined });
const resumenAntes = await resumen(P, day(-10), TODAY);
const gemeloAntes = JSON.stringify(await caja(Q));
await fijar(P, desdeP);
s = await caja(P);
check(tot(s) === "0/0/0/0/0" && s.registros === 0 && s.movimientos.length === 0, "con el punto de partida, el período nuevo empieza en cero", `${tot(s)} ${s.registros}`);
check(s.etapa?.esPeriodoActual === true && s.etapa.desde === desdeP.toISOString(), "la Caja informa desde cuándo empezó la nueva etapa", JSON.stringify(s.etapa));
check(JSON.stringify(await caja(Q)) === gemeloAntes, "el taller gemelo sin configurar no cambia en nada");
check((await huellaImportes(P)) === historiaP && JSON.stringify(await db.dailyClose.findMany({ where: { tallerId: P.id } })) === cierresP, "no cambia movimientos ni cierres, ni crea registros financieros");
const resumenDespues = await resumen(P, day(-10), TODAY);
check(sinMarca(resumenDespues) === sinMarca(resumenAntes), "el resumen por fechas da exactamente lo mismo", `${tot(resumenAntes)} | ${tot(resumenDespues)}`);
check(tot(resumenDespues) === "700/450/0/250/2" && resumenDespues.movimientos.length === 8, "el rango completo muestra todo el historial; los pares anulados se compensan", `${tot(resumenDespues)} ${resumenDespues.movimientos.length}`);
check(resumenDespues.inicioEtapa === desdeP.toISOString() && (await resumen(P, TODAY, TODAY)).inicioEtapa === null, "el resumen avisa solo cuando el rango incluye actividad anterior");
r = await close(P);
check(r.s === 409 && /No hay movimientos/.test(r.d?.error), "no se puede cerrar el historial: no hay nada pendiente", `${r.s} ${r.d?.error}`);
d = await detalle(P, (await lista(P))[0].id);
check(d.coincide === true && d.movimientos.length === 3 && d.movimientos.every((m) => m.anulado), "el cierre anterior se consulta con sus tres pruebas marcadas como anuladas", JSON.stringify([d.coincide, d.movimientos.length]));

ok(await ingreso(P, "1.000"), "nuevo"); ok(await egreso(P, "300"), "nuevo");
s = await caja(P);
check(tot(s) === "1000/300/0/700/2", "lo nuevo se contabiliza normalmente", tot(s));
const p1 = ok(await close(P), "primer cierre nuevo").d;
check(p1.numero === 1 && tot(p1) === "1000/300/0/700/2" && (await caja(P)).etapa.esPeriodoActual === false, "el primer cierre nuevo toma solo lo posterior al inicio", JSON.stringify(p1));
ok(await ingreso(P, "50"), "nuevo");
const p2 = ok(await close(P), "segundo cierre del día").d;
ok(await undo(P, p2.id), "deshacer el segundo");
s = await caja(P);
check(tot(s) === "50/0/0/50/1", "deshacer devuelve solo lo del último cierre, nunca el historial", tot(s));
check((await db.cashMovement.count({ where: { id: { in: P.historicos }, closeId: null } })) === P.historicos.length, "ningún movimiento histórico quedó dentro de un cierre");
await db.cashMovement.findFirstOrThrow({ where: { id: P.historicos[0] } });

const P2 = await conPruebasAnuladas("P2");
await fijar(P2, desdeP);
ok(await ingreso(P2, "10"), "nuevo");
const unico = ok(await close(P2), "cierre").d;
ok(await undo(P2, unico.id), "deshacer el único");
s = await caja(P2);
check(tot(s) === "10/0/0/10/1" && s.etapa.esPeriodoActual === true, "al deshacer el único cierre nuevo se vuelve a la etapa, sin historial", `${tot(s)} ${JSON.stringify(s.etapa)}`);
r = await P2.api("POST", `/api/cash-movements/${P2.historicos[0]}/reverse`, { motivo: "corrección posterior" });
s = await caja(P2);
check(r.s === 201 && tot(s) === "10/0/-700/-690/2", "anular después un movimiento histórico se ve como anulación en el período nuevo", `${r.s} ${tot(s)}`);

section("El punto de partida está protegido en la base");
const inicioSql = `INSERT INTO caja_inicios ("tallerId", desde, motivo, "autorizadoPor") VALUES ($1, $2, 'QA motivo', 'QA autor')`;
const utc = (v) => v.toISOString().replace("T", " ").replace("Z", "");
for (const [label, sql, params] of [
  ["editarlo", `UPDATE caja_inicios SET desde = desde - interval '1 day' WHERE "tallerId" = $1`, [P.id]],
  ["retirarlo después de un cierre nuevo", `DELETE FROM caja_inicios WHERE "tallerId" = $1`, [P.id]],
  ["fijarlo en un taller que ya tiene cierres nuevos", inicioSql, [A.id, utc(desdeP)]],
  ["fijarlo en el futuro", inicioSql, [Q.id, utc(new Date(Date.now() + 3600000))]],
]) {
  const out = await rechaza(sql, params);
  check(/CAJA_INICIO_PROTEGIDO/.test(out), `la base rechaza ${label}`, out);
}
let out = await rechaza(inicioSql, [P.id, utc(desdeP)]);
check(out !== "aceptado", "un taller no puede tener dos puntos de partida", out);
out = await rechaza(inicioSql, ["no-existe", utc(desdeP)]);
check(/caja_inicios_tallerId_fkey/.test(out), "no se puede fijar para un taller inexistente", out);
await fijar(Q, desdeP);
check(tot(await caja(Q)) === "0/0/0/0/0", "otro taller solo cambia si se configura expresamente");
await db.cajaInicio.delete({ where: { tallerId: Q.id } });
check(JSON.stringify(await caja(Q)) === gemeloAntes, "retirarlo antes del primer cierre vuelve exactamente al estado anterior");

const V = await newTaller("V");
await on(V, -3, "I", 5); await on(V, -1, "I", 8);
await db.dailyClose.create({ data: { tallerId: V.id, fecha: new Date(`${day(-1)}T00:00:00.000Z`), estado: "CERRADO", totalIngresos: 8, saldoFinal: 8, closedAt: at(day(-1), "20:00") } });
await fijar(V, at(day(-4)));
s = await caja(V);
check(tot(s) === "0/0/0/0/0" && s.etapa.esPeriodoActual === false, "un cierre anterior posterior al punto configurado manda: no revive nada", `${tot(s)} ${JSON.stringify(s.etapa)}`);

section("Saldo e historial completo: se calculan al leer y no modifican nada");
const historial = async (t) => ok(await t.api("GET", "/api/cash-movements/historial"), "historial de movimientos").d;
const S = await newTaller("SALDO");
const incluido = await on(S, -10, "I", 1000);
const sinCierre = [await on(S, -9, "I", 700), await on(S, -9, "E", 90)];
await on(S, -8, "I", 50);
for (const [offset, ini, ing, fin] of [[-10, 0, 1000, 1000], [-8, 1000, 50, 1050]]) {
  await db.dailyClose.create({ data: { tallerId: S.id, fecha: new Date(`${day(offset)}T00:00:00.000Z`), estado: "CERRADO", saldoInicial: ini, totalIngresos: ing, totalEgresos: 0, saldoFinal: fin, closedAt: at(day(offset), "20:00") } });
}
ok(await ingreso(S, "200"), "nuevo");
const todoAntes = async () => JSON.stringify([await movimientosDe(S), await db.dailyClose.findMany({ where: { tallerId: S.id }, orderBy: { id: "asc" } })]);
const fotoS = await todoAntes();
s = await caja(S);
let h = await historial(S);
await lista(S);
check((await todoAntes()) === fotoS, "consultar saldo, historial y cierres no modifica ningún dato");
check(s.saldo.actual === 1250 && s.saldo.hoy.saldoInicial === 1050 && s.saldo.hoy.ingresos === 200 && s.saldo.periodo.saldoInicial === 1050, "saldo: último cierre anterior más lo posterior", JSON.stringify(s.saldo));
check(s.saldo.sinCierreAnterior.cantidad === 2 && s.saldo.sinCierreAnterior.neto === 610, "los movimientos sin cierre anterior se informan y no se suman", JSON.stringify(s.saldo.sinCierreAnterior));
check(h.length === 5 && sinCierre.every((id) => { const m = h.find((x) => x.id === id); return m.estado.tipo === "sin-cierre-anterior" && !m.enSaldo; }), "el historial muestra todos los movimientos e identifica los sin cierre anterior", JSON.stringify(h.map((m) => m.estado.tipo)));
check(h.find((x) => x.id === incluido).estado.tipo === "cierre-anterior" && h.filter((x) => x.estado.tipo === "sin-cerrar").length === 1, "cada movimiento indica su estado de cierre");
r = await S.api("POST", `/api/cash-movements/${sinCierre[1]}/reverse`, { motivo: "reconciliación pendiente" });
s = await caja(S);
check(r.s === 201 && s.saldo.actual === 1250, "anular un movimiento sin cierre anterior no cambia el saldo", `${r.s} ${s.saldo.actual}`);
const s1 = ok(await close(S), "cierre").d;
ok(await egreso(S, "30"), "nuevo");
const s2 = ok(await close(S), "otro cierre el mismo día").d;
l = await lista(S);
const saldosDe = (id) => { const c = l.find((x) => x.id === id); return `${c.saldoInicial}>${c.saldoFinal}`; };
check(saldosDe(s1.id) === "1050>1250" && saldosDe(s2.id) === "1250>1220" && (await caja(S)).saldo.actual === 1220, "los cierres nuevos encadenan su saldo", `${saldosDe(s1.id)} ${saldosDe(s2.id)}`);
ok(await undo(S, s2.id), "deshacer");
l = await lista(S);
check(saldosDe(s2.id) === "null>null" && saldosDe(s1.id) === "1050>1250" && (await caja(S)).saldo.actual === 1220, "deshacer no cambia el saldo y el cierre deshecho no muestra saldos", saldosDe(s2.id));
h = await historial(S);
check(h.find((x) => x.estado.tipo === "cierre")?.estado.numero === 1, "el historial indica el número de cierre");
const otroS = await newTaller("SALDO-OTRO");
const hAjeno = await historial(otroS);
check(hAjeno.length === 0 && (await caja(otroS)).saldo.actual === 0, "otro taller no ve ningún movimiento ni saldo ajeno");
const anonimo = await fetch(`${BASE_URL}/api/cash-movements/historial`, { redirect: "manual" });
check(anonimo.status === 401, "sin sesión el historial responde 401", String(anonimo.status));
const lector = await newTaller("SALDO-LECTOR", "usuario");
check((await lector.api("GET", "/api/cash-movements/historial")).s === 200 && (await caja(lector)).puedeCerrar === false, "un usuario no administrador puede consultar y no puede cerrar");
check((await caja(P)).saldo.arrancaEnCero === true && (await historial(Q)).some((m) => m.estado.tipo === "antes-de-etapa") === false, "el punto de partida solo afecta al taller que lo tiene configurado");

section("Borrar un taller completo de prueba sigue funcionando con cierres");
const Z = await newTaller("Z");
await fijar(Z, new Date(Date.now() - 60000));
ok(await ingreso(Z, "1"), "carga");
ok(await close(Z), "cierre");
await db.auditLog.deleteMany({ where: { tallerId: Z.id } });
await db.idempotencyKey.deleteMany({ where: { tallerId: Z.id } });
let borrado = "ok";
try {
  await db.taller.delete({ where: { id: Z.id } });
} catch (error) {
  borrado = String(error.message).slice(-200);
}
check(borrado === "ok" && (await db.dailyClose.count({ where: { tallerId: Z.id } })) === 0 && (await db.cashMovement.count({ where: { tallerId: Z.id } })) === 0, "el borrado en cascada no queda trabado por la protección", borrado);

await pg.end();
finish();
await db.$disconnect();
