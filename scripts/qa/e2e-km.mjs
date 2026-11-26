// E2E de kilometraje contra la base de QA (requiere la app: npm run qa:dev, y las cuentas de npm run qa:seed).
// Re-ejecutable: cada corrida crea sus propios datos. Verifica la respuesta HTTP, la fila real y la relectura.
import { BASE_URL, createChecker, createPrisma, loginAs, randomHex, target, todayAR } from "./lib/common.mjs";

const { check, section, finish } = createChecker();
const db = createPrisma();
const SUF = randomHex(3);
console.log(`[QA] e2e-km: endpoint=${target.endpoint}, app=${BASE_URL}`);

const A = await loginAs(db, "qa-alfa@example.invalid");
const clientId = (await A("POST", "/api/clients", { nombre: `Km ${SUF}` })).d.id;
const base = { clientId, marca: "Ford", modelo: "Ka", anio: 2018 };
const patente = () => "K" + randomHex(3).toUpperCase();
const vehicleKm = async (id) => (await db.vehicle.findUnique({ where: { id } })).kilometraje;
const orderKm = async (id) => {
  const o = await db.workOrder.findUnique({ where: { id } });
  return `${o.kmIngreso}/${o.kmEgreso}`;
};

section("Alta de vehículo");
for (const [input, expected] of [[102600, 102600], ["102.600", 102600], ["102600", 102600], [999999, 999999], ["85.000", 85000]]) {
  const r = await A("POST", "/api/vehicles", { ...base, patente: patente(), kilometraje: input });
  check(r.s === 201 && r.d.kilometraje === expected && (await vehicleKm(r.d.id)) === expected, `alta ${JSON.stringify(input)} → ${expected}`, `${r.s} ${JSON.stringify(r.d)}`);
}

section("Edición y persistencia del vehículo");
const pat = patente();
const v = await A("POST", "/api/vehicles", { ...base, patente: pat, kilometraje: 85000 });
const vehicleId = v.d.id;
const edit = (km) => A("PUT", `/api/vehicles/${vehicleId}`, { ...base, patente: pat, kilometraje: km });
let r = await edit("102.600");
check(r.s === 200 && r.d.kilometraje === 102600, "editar con 102.600", `${r.s} ${JSON.stringify(r.d)}`);
check((await vehicleKm(vehicleId)) === 102600, "fila en la base = 102600");
r = await A("GET", `/api/vehicles/${vehicleId}`);
check(r.d.kilometraje === 102600, "relectura del vehículo");
r = await A("GET", `/api/clients/${clientId}`);
check(r.d.vehicles.find((x) => x.id === vehicleId)?.kilometraje === 102600, "relectura desde la ficha del cliente");
r = await edit(150250);
check(r.s === 200 && (await vehicleKm(vehicleId)) === 150250, "segunda edición 150250");

section("Valores inválidos: se rechazan y no cambian nada");
for (const bad of [102.6, -1, 1000000, "102.6", "102,600", "abc", "-5", "1.000.000"]) {
  r = await edit(bad);
  check(r.s === 400 && typeof r.d?.error === "string" && /kil[oó]metr/i.test(r.d.error), `edición ${JSON.stringify(bad)} → 400`, `${r.s} ${JSON.stringify(r.d)}`);
}
check((await vehicleKm(vehicleId)) === 150250, "el valor anterior se conserva");

section("Orden de trabajo: ingreso y egreso");
const items = [{ descripcion: "Service", cantidad: 1, precioUnitario: 1000 }];
const orderBase = { clientId, vehicleId, motivoIngreso: "Service", items };
r = await A("POST", "/api/work-orders", { ...orderBase, kmIngreso: "102.600" });
const orderId = r.d.id;
check(r.s === 201 && (await orderKm(orderId)) === "102600/null", "alta con km de ingreso 102.600", `${r.s} ${JSON.stringify(r.d)}`);
r = await A("PUT", `/api/work-orders/${orderId}`, { ...orderBase, kmIngreso: 102600, kmEgreso: "102.650" });
check(r.s === 200 && (await orderKm(orderId)) === "102600/102650", "edición con egreso 102.650", `${r.s} ${JSON.stringify(r.d)}`);
r = await A("GET", `/api/work-orders/${orderId}`);
check(r.d.kmIngreso === 102600 && r.d.kmEgreso === 102650, "relectura de la orden");
r = await A("GET", "/api/work-orders");
const listed = r.d.find((o) => o.id === orderId);
check(listed?.kmIngreso === 102600 && listed?.kmEgreso === 102650, "relectura desde el listado");
r = await A("PUT", `/api/work-orders/${orderId}`, { ...orderBase, kmIngreso: 102600, kmEgreso: 102 });
check(r.s === 400 && (await orderKm(orderId)) === "102600/102650", "egreso menor al ingreso → 400 sin cambios", r.s);
r = await A("PUT", `/api/work-orders/${orderId}`, { ...orderBase, kmIngreso: "102,600" });
check(r.s === 400 && (await orderKm(orderId)) === "102600/102650", "ingreso con coma → 400 sin cambios", r.s);
r = await A("POST", "/api/work-orders", { ...orderBase, kmIngreso: 999999, kmEgreso: 999999 });
check(r.s === 201 && (await orderKm(r.d.id)) === "999999/999999", "tope 999.999 en ingreso y egreso", r.s);

section("Turno convertido en orden");
const turno = await A("POST", "/api/schedules", { clientId, vehicleId, fecha: todayAR(), hora: `0${randomHex(1).charCodeAt(0) % 8}:${10 + (parseInt(randomHex(1), 16) % 50)}`, motivo: `Km ${SUF}` });
r = await A("POST", `/api/schedules/${turno.d.id}/to-work-order`, { motivoIngreso: "Service", kmIngreso: "102.600", items });
check(r.s === 201 && (await orderKm(r.d.id)) === "102600/null", "conversión conserva 102600", `${r.s} ${JSON.stringify(r.d)}`);

section("Registros existentes");
// Datos como los que ya hay en producción: un valor corto (posiblemente truncado) y uno vacío, escritos directo en la base
const tallerId = (await db.client.findUnique({ where: { id: clientId } })).tallerId;
const oldPat = patente();
const old = await db.vehicle.create({ data: { ...base, tallerId, patente: oldPat, kilometraje: 102 } });
r = await A("GET", `/api/vehicles/${old.id}`);
check(r.s === 200 && r.d.kilometraje === 102, "un valor existente se lee tal cual, sin completarlo");
r = await A("PUT", `/api/vehicles/${old.id}`, { ...base, patente: oldPat, modelo: "Ka+", kilometraje: "102" });
check(r.s === 200 && (await vehicleKm(old.id)) === 102, "editar otro dato no altera el km existente", r.s);
r = await A("PUT", `/api/vehicles/${old.id}`, { ...base, patente: oldPat, kilometraje: "102.600" });
check(r.s === 200 && (await vehicleKm(old.id)) === 102600, "la clienta puede corregirlo a 102.600", r.s);
const empty = await db.vehicle.create({ data: { ...base, tallerId, patente: patente() } });
r = await A("GET", `/api/vehicles/${empty.id}`);
check(r.s === 200 && r.d.kilometraje === null, "vehículo sin kilometraje sigue sin kilometraje");
const oldOrder = await db.workOrder.create({ data: { tallerId, clientId, vehicleId: old.id, motivoIngreso: "Histórica", kmIngreso: 100, total: 1000, items: { create: [{ descripcion: "Service", cantidad: 1, precioUnitario: 1000, subtotal: 1000 }] } } });
r = await A("PUT", `/api/work-orders/${oldOrder.id}`, { clientId, vehicleId: old.id, motivoIngreso: "Histórica", kmIngreso: "100", kmEgreso: "102.600", items });
check(r.s === 200 && (await orderKm(oldOrder.id)) === "100/102600", "orden existente: admite egreso completo sin tocar el ingreso", `${r.s} ${JSON.stringify(r.d)}`);

finish();
await db.$disconnect();
