// Integridad financiera de Caja con CINCO talleres ficticios que reproducen las cinco situaciones reales: cierres
// anteriores con movimientos sin cierre y egresos repetidos, punto de partida configurado, caja con pendientes, sin
// cierres y sin actividad. Requiere la app: npm run qa:dev. Cada corrida crea sus propios talleres.
import { BASE_URL, createChecker, createPrisma, loginAs, randomHex, round2, target, todayAR } from "./lib/common.mjs";

const { check, info, section, finish } = createChecker();
const db = createPrisma();
const SUF = randomHex(3);
console.log(`[QA] e2e-cash-integridad: endpoint=${target.endpoint}, app=${BASE_URL}`);

const day = (offset) => {
  const d = new Date(`${todayAR()}T00:00:00.000Z`);
  d.setUTCDate(d.getUTCDate() + offset);
  return d.toISOString().slice(0, 10);
};
const at = (d, hora) => new Date(`${d}T${hora}:00-03:00`);
const ok = (r, what) => {
  if (r.s !== 200 && r.s !== 201) throw new Error(`${what}: ${r.s} ${JSON.stringify(r.d)}`);
  return r.d;
};

async function nuevoTaller(label) {
  const taller = await db.taller.create({ data: { nombre: `QA Integridad ${label} ${SUF}` } });
  const email = `qa-integ-${label}-${SUF}@example.invalid`.toLowerCase();
  await db.user.create({ data: { email, name: `QA ${label}`, password: "x", userTallers: { create: { tallerId: taller.id, role: "admin" } } } });
  const api = await loginAs(db, email);
  const metodo = (await api("GET", "/api/payment-methods")).d.find((m) => m.tipo === "EFECTIVO").id;
  return { id: taller.id, label, api, metodo };
}
async function mov(t, offset, tipo, monto, hora = "12:00") {
  const r = tipo === "I"
    ? await t.api("POST", "/api/cash-movements/ingreso", { methodId: t.metodo, monto: String(monto).replace(".", ",") })
    : await t.api("POST", "/api/cash-movements/egreso", { categoria: "GASTO_OTROS", monto: String(monto).replace(".", ",") });
  const id = ok(r, "movimiento").id;
  if (offset !== 0) await db.cashMovement.update({ where: { id }, data: { fecha: at(day(offset), hora) } });
  return id;
}
const cierreAnterior = (t, offset, saldoInicial, totalIngresos, totalEgresos) =>
  db.dailyClose.create({ data: { tallerId: t.id, fecha: new Date(`${day(offset)}T00:00:00.000Z`), estado: "CERRADO", saldoInicial, totalIngresos, totalEgresos, saldoFinal: saldoInicial + totalIngresos - totalEgresos, closedAt: at(day(offset), "20:00") } });

const resumenCaja = async (t) => ok(await t.api("GET", "/api/cash-movements/summary"), "caja");
const historial = async (t) => ok(await t.api("GET", "/api/cash-movements/historial"), "historial");
const lista = async (t) => ok(await t.api("GET", "/api/daily-closes"), "cierres");
const cerrar = async (t) => ok(await t.api("POST", "/api/daily-closes", { corte: (await resumenCaja(t)).corte }), "cerrar");
const deshacer = async (t, id) => ok(await t.api("POST", `/api/daily-closes/${id}/undo`, { motivo: "Prueba de integridad" }), "deshacer");
const anular = (t, id) => t.api("POST", `/api/cash-movements/${id}/reverse`, { motivo: "Prueba de integridad" });

const filas = (tallerId) => db.cashMovement.findMany({ where: { tallerId }, orderBy: { id: "asc" } });
const cierresDe = (tallerId) => db.dailyClose.findMany({ where: { tallerId }, orderBy: { id: "asc" } });
/** Todas las columnas, incluidas updatedAt y closeId */
const foto = async (t) => JSON.stringify([await filas(t.id), await cierresDe(t.id)]);
const fotoDe = async (t, ids) => JSON.stringify((await filas(t.id)).filter((m) => ids.includes(m.id)));
const contenido = async (t) => JSON.stringify((await filas(t.id)).map((m) => [m.id, m.tipo, m.categoria, m.monto, m.fecha.toISOString(), m.descripcion, m.motivo, m.reversalOfId, m.paymentId]));

section("Cinco talleres de prueba");
const [A, B, C, D, E] = [await nuevoTaller("A"), await nuevoTaller("B"), await nuevoTaller("C"), await nuevoTaller("D"), await nuevoTaller("E")];
const talleres = [A, B, C, D, E];

// A: como MT Mecánica. Dos cierres de un día y, entre ellos, movimientos sin cierre con dos pares de egresos iguales
const enCierre = [await mov(A, -30, "I", 900000), await mov(A, -30, "E", 250000)];
await cierreAnterior(A, -30, 0, 900000, 250000);
const huerfanos = [
  await mov(A, -25, "I", 446, "09:00"),
  await mov(A, -20, "E", 653000, "17:21"), await mov(A, -20, "E", 869, "17:22"),
  await mov(A, -16, "I", 940027),
  await mov(A, -12, "E", 653000, "10:19"), await mov(A, -12, "E", 869, "10:20"),
];
enCierre.push(await mov(A, -5, "I", 290000));
await cierreAnterior(A, -5, 650000, 290000, 0);

// B: como Canelas. Pruebas dentro de un cierre anterior y punto de partida configurado
await mov(B, -4, "I", 700); await mov(B, -2, "I", 200000, "12:02");
await cierreAnterior(B, -2, 0, 200000, 0);
await db.cajaInicio.create({ data: { tallerId: B.id, desde: at(day(-1), "10:00"), motivo: "Nueva etapa (QA)", autorizadoPor: "Pruebas QA" } });
// C: cierres anteriores y un movimiento pendiente. D: sin cierres. E: sin actividad
await mov(C, -10, "I", 1000); await cierreAnterior(C, -10, 0, 1000, 0); await mov(C, -3, "E", 160);
await mov(D, -3, "I", 15000.5); await mov(D, -2, "I", 5000);

const saldos = async () => (await Promise.all(talleres.map(async (t) => (await resumenCaja(t)).saldo.actual))).join(" | ");
check((await saldos()) === "940000 | 0 | 840 | 20000.5 | 0", "saldos de partida de los cinco talleres", await saldos());
let s = await resumenCaja(A);
check(s.saldo.sinCierreAnterior.cantidad === 6 && s.saldo.sinCierreAnterior.neto === round2(446 + 940027 - 2 * 653869), "A: los 6 movimientos sin cierre se informan aparte", JSON.stringify(s.saldo.sinCierreAnterior));
let h = await historial(A);
check(h.length === 9 && huerfanos.every((id) => { const m = h.find((x) => x.id === id); return m.estado.tipo === "sin-cierre-anterior" && !m.enSaldo; }), "A: aparecen todos en el historial, identificados y fuera del saldo");
check(h.filter((m) => m.monto === 653000).length === 2 && h.filter((m) => m.monto === 869).length === 2, "A: los egresos de igual importe se muestran los cuatro, sin fusionarse");

const otros = [B, C, D, E];
const fotosOtros = await Promise.all(otros.map(foto));
const fotoHuerfanos = await fotoDe(A, huerfanos);
const cierresAnterioresA = JSON.stringify((await cierresDe(A.id)).filter((c) => c.numero === null));
const intactos = async (momento) => {
  check((await fotoDe(A, huerfanos)) === fotoHuerfanos, `${momento}: los movimientos sin cierre no cambiaron en ninguna columna ni entraron a un cierre`);
  check(JSON.stringify((await cierresDe(A.id)).filter((c) => c.numero === null)) === cierresAnterioresA, `${momento}: los cierres anteriores no cambiaron`);
};

section("Cierres múltiples el mismo día");
const cierres = [];
const montos = [["I", 100], ["E", 40], ["I", 25.25]];
const nuevos = [];
for (const [tipo, monto] of montos) {
  nuevos.push(await mov(A, 0, tipo, monto));
  cierres.push(await cerrar(A));
}
let l = await lista(A);
const saldoDe = (id) => { const c = l.find((x) => x.id === id); return `${c.saldoInicial}>${c.saldoFinal}`; };
check(cierres.map((c) => c.numero).join() === "1,2,3", "tres cierres seguidos, numerados 1, 2 y 3", cierres.map((c) => c.numero).join());
check(cierres.map((c) => saldoDe(c.id)).join(" ") === "940000>940100 940100>940060 940060>940085.25", "los saldos encadenan sin saltos", cierres.map((c) => saldoDe(c.id)).join(" "));
check((await resumenCaja(A)).saldo.actual === 940085.25, "saldo actual = saldo final del último cierre");
const asignados = (await filas(A.id)).filter((m) => m.closeId);
check(asignados.length === 3 && new Set(asignados.map((m) => m.closeId)).size === 3 && nuevos.every((id) => asignados.some((m) => m.id === id)), "cada movimiento quedó en un solo cierre");
await intactos("después de cerrar tres veces");

section("Deshacer el último cierre, varias veces");
let ultimo = cierres[2];
for (let vuelta = 1; vuelta <= 3; vuelta++) {
  const antes = await contenido(A);
  const cantidad = (await filas(A.id)).length;
  await deshacer(A, ultimo.id);
  check((await filas(A.id)).length === cantidad && (await contenido(A)) === antes, `vuelta ${vuelta}: deshacer no crea, borra ni altera movimientos`);
  check((await resumenCaja(A)).saldo.actual === 940085.25, `vuelta ${vuelta}: deshacer no cambia el saldo actual`);
  check((await resumenCaja(A)).registros === 1, `vuelta ${vuelta}: vuelve a quedar pendiente solo lo de ese cierre`, String((await resumenCaja(A)).registros));
  await intactos(`vuelta ${vuelta} al deshacer`);
  const otro = await A.api("POST", `/api/daily-closes/${cierres[1].id}/undo`, { motivo: "Intento en cadena" });
  check(otro.s === 409, `vuelta ${vuelta}: no permite seguir deshaciendo hacia atrás`, String(otro.s));
  ultimo = await cerrar(A);
  check((await filas(A.id)).length === cantidad && (await contenido(A)) === antes, `vuelta ${vuelta}: volver a cerrar tampoco duplica ni altera`);
}
await intactos("después de tres ciclos de deshacer y cerrar");
const ids = (await filas(A.id)).map((m) => m.id);
check(ids.length === 12 && new Set(ids).size === 12, "siguen siendo 12 movimientos, sin duplicados", String(ids.length));

section("Anulaciones y su efecto en el saldo");
const originales = await contenido(A);
const caso = async (nombre, id, cambioSaldo) => {
  const antes = (await resumenCaja(A)).saldo.actual;
  const copia = await fotoDe(A, [id]);
  const r = await anular(A, id);
  const despues = (await resumenCaja(A)).saldo.actual;
  check(r.s === 201 && round2(despues - antes) === cambioSaldo, `anular ${nombre}: el saldo cambia ${cambioSaldo}`, `${r.s} ${round2(despues - antes)}`);
  check((await fotoDe(A, [id])) === copia, `anular ${nombre}: el original queda intacto`);
  const repetida = await anular(A, id);
  check(repetida.s === 409 && (await resumenCaja(A)).saldo.actual === despues, `anular ${nombre} dos veces: se rechaza`, String(repetida.s));
  return r.d.id;
};
const pendiente = await mov(A, 0, "I", 500);
await caso("un movimiento sin cerrar", pendiente, -500);
await caso("un movimiento de un cierre nuevo", nuevos[0], -100);
await caso("un movimiento de un cierre anterior", enCierre[1], 250000);
const totalesCierres = JSON.stringify((await lista(A)).map((c) => [c.numero, c.saldoInicial, c.saldoFinal, c.ingresos, c.egresos]));
const saldoAntesHuerfano = (await resumenCaja(A)).saldo.actual;
const copiaHuerfanos = await fotoDe(A, huerfanos);
const anulacionHuerfano = await anular(A, huerfanos[1]);
s = await resumenCaja(A);
check(anulacionHuerfano.s === 201 && s.saldo.actual === saldoAntesHuerfano, "anular un movimiento sin cierre: el saldo NO cambia", `${anulacionHuerfano.s} ${saldoAntesHuerfano} ${s.saldo.actual}`);
check((await fotoDe(A, huerfanos)) === copiaHuerfanos, "anular un movimiento sin cierre: los originales quedan intactos");
check(round2(s.resultado - (s.saldo.periodo.saldoFinal - s.saldo.periodo.saldoInicial)) === 653000, "la diferencia entre resultado y saldo es exactamente esa anulación (la pantalla la explica)", `${s.resultado} ${JSON.stringify(s.saldo.periodo)}`);
check(JSON.stringify((await lista(A)).map((c) => [c.numero, c.saldoInicial, c.saldoFinal, c.ingresos, c.egresos])) === totalesCierres, "anular no modifica ningún cierre ya hecho");
check((await contenido(A)).length > originales.length, "las anulaciones agregan registros; no reemplazan");

const conAnulaciones = await cerrar(A);
const saldoCerrado = (await resumenCaja(A)).saldo.actual;
l = await lista(A);
check(l.find((c) => c.id === conAnulaciones.id).saldoFinal === saldoCerrado, "cerrar con anulaciones: el saldo final del cierre es el saldo actual");
const antesDeshacer = await contenido(A);
await deshacer(A, conAnulaciones.id);
check((await contenido(A)) === antesDeshacer && (await resumenCaja(A)).saldo.actual === saldoCerrado, "deshacer un cierre con la anulación de un movimiento sin cierre: nada cambia ni se duplica");
await intactos("después de deshacer un cierre con anulaciones");

section("Aislamiento entre los cinco talleres");
const despuesOtros = await Promise.all(otros.map(foto));
otros.forEach((t, i) => check(despuesOtros[i] === fotosOtros[i], `taller ${t.label}: idéntico en todas las columnas después de operar en A`));
check((await resumenCaja(B)).saldo.actual === 0 && (await resumenCaja(B)).registros === 0, "el taller con punto de partida sigue en 0 y sin pendientes");
const idsDe = new Map(await Promise.all(talleres.map(async (t) => [t.label, (await filas(t.id)).map((m) => m.id).sort().join()])));
for (const t of talleres) {
  const visto = (await historial(t)).map((m) => m.id).sort().join();
  const cierresVistos = (await lista(t)).map((c) => c.id).sort().join();
  check(visto === idsDe.get(t.label) && cierresVistos === (await cierresDe(t.id)).map((c) => c.id).sort().join(), `taller ${t.label}: ve exactamente sus movimientos y sus cierres`);
}
const fotosTodos = await Promise.all(talleres.map(foto));
let intentos = 0, rechazados = 0;
for (const intruso of talleres) {
  for (const victima of talleres.filter((v) => v !== intruso)) {
    const cierre = (await cierresDe(victima.id))[0];
    const movimiento = (await filas(victima.id))[0];
    const pruebas = [];
    if (cierre) pruebas.push(intruso.api("GET", `/api/daily-closes/${cierre.id}`), intruso.api("POST", `/api/daily-closes/${cierre.id}/undo`, { motivo: "Intento ajeno" }));
    if (movimiento) pruebas.push(anular(intruso, movimiento.id));
    for (const r of await Promise.all(pruebas)) { intentos++; if (r.s === 404) rechazados++; else info(`respuesta ${r.s} de ${intruso.label} sobre ${victima.label}`); }
  }
}
check(intentos > 0 && rechazados === intentos, `ver, deshacer o anular algo de otro taller responde 404 (${rechazados} de ${intentos})`);
const fotosDespues = await Promise.all(talleres.map(foto));
check(fotosDespues.every((f, i) => f === fotosTodos[i]), "los intentos cruzados no cambiaron ningún dato en ningún taller");
for (const ruta of ["/api/cash-movements/summary", "/api/cash-movements/historial", "/api/daily-closes"]) {
  const r = await fetch(`${BASE_URL}${ruta}`, { redirect: "manual" });
  check(r.status === 401, `sin sesión, ${ruta} responde 401`, String(r.status));
}

finish();
await db.$disconnect();
