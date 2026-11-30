"use client";

import { formatCurrency } from "@/lib/utils";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { useEffect, useState, useCallback } from "react";
import { Plus, Minus, Download, Wallet, Lock } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/common/PageHeader";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { formatMoneyInput, moneyValue } from "@/lib/money";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { CajaTabs } from "@/components/caja/CajaTabs";
import { Totales, fechaHora, plural, type TotalesVista } from "@/components/caja/Totales";
import { CATEGORIA_LABELS, ListaMovimientos, exportarMovimientos } from "@/components/caja/Movimientos";
import type { VistaMovimiento } from "@/lib/caja-db";
import { formatDateOnly, dateStringAR, todayAR } from "@/lib/dates";
import { REPLAYED_MESSAGE, UNCERTAIN_MESSAGE, sendOnce, wasReplayed } from "@/lib/idempotent-fetch";

interface PaymentMethod {
  id: string;
  tipo: string;
  nombre: string;
}

interface WorkOrderOption {
  id: string;
  total: number;
  motivoIngreso: string;
  client: { nombre: string };
  vehicle: { patente: string };
  payments: Array<{ monto: number; status: string }>;
}

interface CajaAhora extends TotalesVista {
  ultimoCierre: { numero: number | null; closedAt: string | null; dia: string } | null;
  /** Solo en talleres con un punto de partida configurado */
  etapa: { desde: string; esPeriodoActual: boolean } | null;
  cantidad: number;
  /** Registros pendientes, incluidos los movimientos anulados y sus anulaciones */
  registros: number;
  corte: string;
  movimientos: VistaMovimiento[];
  puedeCerrar: boolean;
}

function textoUltimoCierre(cierre: CajaAhora["ultimoCierre"]) {
  if (!cierre) return "Todavía no hiciste ningún cierre";
  // Un cierre anterior pudo hacerse días después de la fecha que cubría: en ese caso se muestra la fecha que cubría
  if (cierre.numero === null && (!cierre.closedAt || dateStringAR(new Date(cierre.closedAt)) !== cierre.dia)) {
    return `Cierre del ${formatDateOnly(cierre.dia)}`;
  }
  return cierre.closedAt ? fechaHora(cierre.closedAt) : formatDateOnly(cierre.dia);
}

const EGRESO_CATEGORIAS = [
  "COMPRA_REPUESTOS",
  "COMPRA_MATERIALES",
  "GASTO_SERVICIOS",
  "GASTO_MANTENIMIENTO",
  "GASTO_SUELDOS",
  "GASTO_ALQUILER",
  "GASTO_SERVICIOS_UTILES",
  "GASTO_IMPUESTOS",
  "GASTO_OTROS",
];

export default function CashMovementsPage() {
  const { submitting, guard } = useSubmitGuard();
  const { showToast } = useToast();
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrderOption[]>([]);
  const [loading, setLoading] = useState(true);

  const [showIngreso, setShowIngreso] = useState(false);
  const [showEgreso, setShowEgreso] = useState(false);

  const [ingresoWorkOrderId, setIngresoWorkOrderId] = useState("");
  const [ingresoMethodId, setIngresoMethodId] = useState("");
  const [ingresoMonto, setIngresoMonto] = useState("");
  const [ingresoDescripcion, setIngresoDescripcion] = useState("");

  const [egresoCategoria, setEgresoCategoria] = useState("");
  const [egresoMonto, setEgresoMonto] = useState("");
  const [egresoDescripcion, setEgresoDescripcion] = useState("");

  const [caja, setCaja] = useState<CajaAhora | null>(null);
  const [showCierre, setShowCierre] = useState(false);
  const [notas, setNotas] = useState("");

  // El servidor calcula lo pendiente: todo lo que todavía no está en un cierre
  const loadCaja = useCallback(async (): Promise<CajaAhora | null> => {
    try {
      const response = await fetch("/api/cash-movements/summary", { cache: "no-store" });
      const data = response.ok ? ((await response.json()) as CajaAhora) : null;
      setCaja(data);
      return data;
    } catch (error) {
      console.error("Error loading cash summary:", error);
      setCaja(null);
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadCaja();
  }, [loadCaja]);

  // Se vuelve a pedir después de cobrar o anular: el saldo pendiente de cada orden cambia
  const loadWorkOrders = useCallback(async () => {
    try {
      const response = await fetch("/api/work-orders");
      if (response.ok) setWorkOrders(((await response.json()) as Array<WorkOrderOption & { anuladaAt?: string | null }>).filter((wo) => !wo.anuladaAt));
    } catch (error) {
      console.error("Error loading work orders:", error);
    }
  }, []);

  useEffect(() => {
    async function loadMethods() {
      try {
        const response = await fetch("/api/payment-methods");
        if (response.ok) setMethods(await response.json());
      } catch (error) {
        console.error("Error loading initial data:", error);
      }
    }
    loadMethods();
    loadWorkOrders();
  }, [loadWorkOrders]);

  async function abrirCierre() {
    // Se vuelve a leer al abrir la confirmación: lo que se muestra es lo que se va a cerrar
    const actual = await loadCaja();
    if (actual && actual.registros > 0) setShowCierre(true);
    else if (!actual) showToast("No se pudo leer la Caja. Reintentá en unos segundos.", "error");
  }

  async function confirmarCierre() {
    if (!caja) return;
    try {
      const response = await sendOnce("/api/daily-closes", { corte: caja.corte, notas: notas || undefined });
      if (response.ok) {
        const cierre = await response.json();
        setShowCierre(false);
        setNotas("");
        showToast(
          wasReplayed(response) ? `El cierre n.º ${cierre.numero} ya había quedado guardado: no se duplicó.` : `Cierre n.º ${cierre.numero} guardado. Empieza un período nuevo.`,
          wasReplayed(response) ? "info" : "success"
        );
      } else {
        // Si la Caja cambió, la confirmación queda abierta con los importes actualizados
        showToast(`Error: ${(await response.json()).error}`, "error");
      }
    } catch {
      showToast("No pudimos confirmar si se cerró. Revisá tu conexión y volvé a tocar el botón: no se va a duplicar.", "error");
    }
    await loadCaja();
    loadWorkOrders();
  }

  function pendienteDe(wo: WorkOrderOption) {
    const pagado = wo.payments
      .filter((p) => p.status === "PAGADO")
      .reduce((sum, p) => sum + p.monto, 0);
    return Math.round((wo.total - pagado) * 100) / 100;
  }

  async function handleIngresoSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const response = await sendOnce("/api/cash-movements/ingreso", {
          workOrderId: ingresoWorkOrderId || undefined,
          methodId: ingresoMethodId,
          monto: moneyValue(ingresoMonto),
          descripcion: ingresoDescripcion || undefined,
        });
      if (response.ok) {
        setIngresoWorkOrderId("");
        setIngresoMethodId("");
        setIngresoMonto("");
        setIngresoDescripcion("");
        setShowIngreso(false);
        showToast(wasReplayed(response) ? REPLAYED_MESSAGE : "Ingreso registrado correctamente", wasReplayed(response) ? "info" : "success");
        loadCaja();
        loadWorkOrders();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast(UNCERTAIN_MESSAGE, "error");
    }
  }

  async function handleEgresoSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const response = await sendOnce("/api/cash-movements/egreso", {
          categoria: egresoCategoria,
          monto: moneyValue(egresoMonto),
          descripcion: egresoDescripcion || undefined,
        });
      if (response.ok) {
        setEgresoCategoria("");
        setEgresoMonto("");
        setEgresoDescripcion("");
        setShowEgreso(false);
        showToast(wasReplayed(response) ? REPLAYED_MESSAGE : "Gasto registrado correctamente", wasReplayed(response) ? "info" : "success");
        loadCaja();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast(UNCERTAIN_MESSAGE, "error");
    }
  }

  const sinMovimientos = !caja || caja.registros === 0;

  return (
    <AppShell>
      <PageHeader title="Caja" />
      <CajaTabs />

      {loading ? (
        <Skeleton className="h-72 w-full max-w-xl" />
      ) : !caja ? (
        <Card className="max-w-xl">
          <CardContent>
            <p className="text-sm text-carbon-200">No se pudo cargar la Caja.</p>
            <Button variant="outline" className="mt-3" onClick={() => loadCaja()}>Reintentar</Button>
          </CardContent>
        </Card>
      ) : (
        <Card className="max-w-xl">
          <CardContent className="space-y-4">
            <div>
              <p className="text-sm font-semibold text-white">{caja.etapa?.esPeriodoActual ? "Nueva etapa de Caja" : "Desde el último cierre"}</p>
              <p className="text-sm text-carbon-300">
                {caja.etapa?.esPeriodoActual ? `Desde el ${fechaHora(caja.etapa.desde)}` : textoUltimoCierre(caja.ultimoCierre)}
              </p>
            </div>
            <Totales totales={caja} />
            <p className="text-sm text-carbon-300">
              {sinMovimientos ? (caja.etapa?.esPeriodoActual ? "Todavía no hay movimientos en esta etapa." : "No hay movimientos desde el último cierre.") : `${plural(caja.cantidad)} sin cerrar`}
            </p>
            <div className="grid grid-cols-2 gap-3">
              <Button size="lg" variant="success" onClick={() => { setShowIngreso(true); setShowEgreso(false); }}>
                <Plus className="h-4 w-4" /> Ingreso
              </Button>
              <Button size="lg" variant="danger" onClick={() => { setShowEgreso(true); setShowIngreso(false); }}>
                <Minus className="h-4 w-4" /> Gasto
              </Button>
            </div>
            {caja.puedeCerrar ? (
              <Button size="lg" className="w-full" onClick={abrirCierre} disabled={sinMovimientos}>
                <Lock className="h-4 w-4" /> Cerrar Caja
              </Button>
            ) : (
              <p className="text-center text-xs text-carbon-400">Solo un administrador del taller puede cerrar la Caja.</p>
            )}
          </CardContent>
        </Card>
      )}

      <Modal open={showCierre && caja !== null} onClose={() => setShowCierre(false)} title="Cerrar Caja">
        {caja && (
          <form onSubmit={guard(confirmarCierre)} className="space-y-4">
            <p className="text-sm text-carbon-300">{plural(caja.cantidad)} sin cerrar</p>
            <Totales totales={caja} />
            <p className="rounded-lg border border-carbon-700 bg-carbon-900 px-3 py-2 text-sm text-carbon-200">
              Cerrar Caja guarda los movimientos, no retira ni mueve dinero.
            </p>
            <Input type="text" placeholder="Nota (opcional)" value={notas} onChange={(e) => setNotas(e.target.value)} maxLength={500} />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setShowCierre(false)}>
                Cancelar
              </Button>
              <Button type="submit" loading={submitting} disabled={caja.registros === 0}>Confirmar cierre</Button>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={showIngreso} onClose={() => setShowIngreso(false)} title="Registrar Ingreso">
        <form onSubmit={guard(handleIngresoSubmit)} className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <Select
              value={ingresoWorkOrderId}
              onChange={(e) => {
                const id = e.target.value;
                const selected = workOrders.find((wo) => wo.id === id);
                setIngresoWorkOrderId(id);
                // Se propone cobrar solo lo que falta (descontando señas y pagos anteriores)
                setIngresoMonto(selected ? formatMoneyInput(pendienteDe(selected)) : "");
              }}
            >
              <option value="">Sin orden asociada (Anticipo)</option>
              {workOrders.filter((wo) => pendienteDe(wo) > 0.004).map((wo) => (
                <option key={wo.id} value={wo.id}>
                  Orden #{wo.id.slice(-6)} · {wo.client.nombre} · {wo.vehicle.patente} · Pendiente: {formatCurrency(pendienteDe(wo))}
                </option>
              ))}
            </Select>
            <Select value={ingresoMethodId} onChange={(e) => setIngresoMethodId(e.target.value)} required>
              <option value="">Método de Pago *</option>
              {methods.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.nombre}
                </option>
              ))}
            </Select>
          </div>
          {!ingresoWorkOrderId && (
            <p className="text-xs text-carbon-400">
              ¿Es la seña de un turno? Cargala desde el turno en Agenda: así se descuenta sola de la orden. Un anticipo
              suelto cargado acá no se vincula a ninguna orden.
            </p>
          )}
          <div className="grid grid-cols-2 gap-4 items-start">
            <MoneyInput positive placeholder="Monto *" value={ingresoMonto} onValueChange={setIngresoMonto} required />
            <Input type="text" placeholder="Descripción" value={ingresoDescripcion} onChange={(e) => setIngresoDescripcion(e.target.value)} />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setShowIngreso(false)}>
              Cancelar
            </Button>
            <Button type="submit" loading={submitting} variant="success">Registrar Ingreso</Button>
          </div>
        </form>
      </Modal>

      <Modal open={showEgreso} onClose={() => setShowEgreso(false)} title="Registrar Gasto">
        <form onSubmit={guard(handleEgresoSubmit)} className="space-y-4">
          <div className="grid grid-cols-2 gap-4 items-start">
            <Select value={egresoCategoria} onChange={(e) => setEgresoCategoria(e.target.value)} required>
              <option value="">Categoría *</option>
              {EGRESO_CATEGORIAS.map((c) => (
                <option key={c} value={c}>
                  {CATEGORIA_LABELS[c]}
                </option>
              ))}
            </Select>
            <MoneyInput positive placeholder="Monto *" value={egresoMonto} onValueChange={setEgresoMonto} required />
          </div>
          <Input type="text" placeholder="Descripción" value={egresoDescripcion} onChange={(e) => setEgresoDescripcion(e.target.value)} />
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setShowEgreso(false)}>
              Cancelar
            </Button>
            <Button type="submit" loading={submitting} variant="danger">Registrar Gasto</Button>
          </div>
        </form>
      </Modal>

      {caja && caja.movimientos.length > 0 ? (
        <section className="mt-8 max-w-3xl">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-white">Movimientos sin cerrar</h2>
            <Button variant="outline" size="sm" onClick={() => exportarMovimientos(`caja-sin-cerrar-${todayAR()}.csv`, caja.movimientos)}>
              <Download className="h-4 w-4" /> Exportar CSV
            </Button>
          </div>
          <ListaMovimientos movimientos={caja.movimientos} onAnulado={() => { loadCaja(); loadWorkOrders(); }} />
        </section>
      ) : caja ? (
        <Card className="mt-8 max-w-xl">
          <EmptyState icon={Wallet} title="Todavía no hay movimientos en este período" />
        </Card>
      ) : null}
    </AppShell>
  );
}
