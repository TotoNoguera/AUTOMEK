"use client";

import { formatCurrency } from "@/lib/utils";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { useEffect, useState, useCallback } from "react";
import { Plus, Minus, Download, Wallet, Lock, ArrowDownCircle, ArrowUpCircle, PiggyBank } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/common/PageHeader";
import { StatCard } from "@/components/common/StatCard";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { formatMoneyInput, moneyValue } from "@/lib/money";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { CajaTabs } from "@/components/caja/CajaTabs";
import { plural } from "@/components/caja/Totales";
import { detallePeriodo, notaFueraDeSaldo, tituloPeriodo, useCaja, useCierreDeCaja } from "@/components/caja/CierreDeCaja";
import { CATEGORIA_LABELS, TablaMovimientos, exportarMovimientos, type MovimientoFila } from "@/components/caja/Movimientos";
import { todayAR } from "@/lib/dates";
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

const FILTROS_ESTADO = [
  { value: "", label: "Todos los estados" },
  { value: "sin-cerrar", label: "Sin cerrar" },
  { value: "cerrados", label: "Incluidos en un cierre" },
  { value: "sin-cierre-anterior", label: "Sin cierre anterior" },
  { value: "antes-de-etapa", label: "Anteriores a la nueva etapa" },
];

const coincideEstado = (m: MovimientoFila, filtro: string) =>
  !filtro || (filtro === "cerrados" ? m.estado?.tipo === "cierre" || m.estado?.tipo === "cierre-anterior" : m.estado?.tipo === filtro);

const registros = (n: number) => `${n} ${n === 1 ? "registro" : "registros"}`;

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

  const [showIngreso, setShowIngreso] = useState(false);
  const [showEgreso, setShowEgreso] = useState(false);

  const [ingresoWorkOrderId, setIngresoWorkOrderId] = useState("");
  const [ingresoMethodId, setIngresoMethodId] = useState("");
  const [ingresoMonto, setIngresoMonto] = useState("");
  const [ingresoDescripcion, setIngresoDescripcion] = useState("");

  const [egresoCategoria, setEgresoCategoria] = useState("");
  const [egresoMonto, setEgresoMonto] = useState("");
  const [egresoDescripcion, setEgresoDescripcion] = useState("");

  // El servidor calcula lo pendiente y el saldo
  const { caja, cargando, cargar: loadCaja } = useCaja();

  const [historial, setHistorial] = useState<MovimientoFila[] | null>(null);
  const [cargandoHistorial, setCargandoHistorial] = useState(true);
  const [tipoFilter, setTipoFilter] = useState("");
  const [estadoFilter, setEstadoFilter] = useState("");

  const loadHistorial = useCallback(async () => {
    try {
      const response = await fetch("/api/cash-movements/historial", { cache: "no-store" });
      setHistorial(response.ok ? await response.json() : null);
    } catch (error) {
      console.error("Error loading movements:", error);
      setHistorial(null);
    } finally {
      setCargandoHistorial(false);
    }
  }, []);

  useEffect(() => {
    loadHistorial();
  }, [loadHistorial]);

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

  function recargar() {
    loadCaja();
    loadHistorial();
    loadWorkOrders();
  }

  const cierre = useCierreDeCaja(caja, loadCaja, () => {
    loadHistorial();
    loadWorkOrders();
  });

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
        recargar();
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
        showToast(wasReplayed(response) ? REPLAYED_MESSAGE : "Egreso registrado correctamente", wasReplayed(response) ? "info" : "success");
        recargar();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast(UNCERTAIN_MESSAGE, "error");
    }
  }

  const sinMovimientos = !caja || caja.registros === 0;
  const visibles = (historial ?? []).filter((m) => (!tipoFilter || m.tipo === tipoFilter) && coincideEstado(m, estadoFilter));
  const nota = caja ? notaFueraDeSaldo(caja) : null;
  // Los estados propios de datos anteriores solo se ofrecen si el taller tiene movimientos así
  const filtrosDisponibles = FILTROS_ESTADO.filter(
    (f) => (f.value !== "sin-cierre-anterior" && f.value !== "antes-de-etapa") || historial?.some((m) => m.estado?.tipo === f.value)
  );

  return (
    <AppShell>
      <PageHeader
        title="Caja y Movimientos"
        description="Ingresos y egresos de tu taller"
        actions={
          <>
            <Button variant="success" onClick={() => { setShowIngreso(true); setShowEgreso(false); }}>
              <Plus className="h-4 w-4" /> Nuevo Ingreso
            </Button>
            <Button variant="danger" onClick={() => { setShowEgreso(true); setShowIngreso(false); }}>
              <Minus className="h-4 w-4" /> Nuevo Egreso
            </Button>
          </>
        }
      />
      <CajaTabs />

      {cargando ? (
        <Skeleton className="mb-8 h-64 w-full" />
      ) : !caja ? (
        <Card className="mb-8">
          <CardContent>
            <p className="text-sm text-carbon-200">No se pudo cargar la Caja.</p>
            <Button variant="outline" className="mt-3" onClick={() => loadCaja()}>Reintentar</Button>
          </CardContent>
        </Card>
      ) : (
        <div className="mb-8 space-y-4">
          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 xl:grid-cols-4">
            <StatCard className="tabular-nums" icon={Wallet} label="Saldo Inicial (hoy)" value={formatCurrency(caja.saldo.hoy.saldoInicial)} tone="neutral" />
            <StatCard className="tabular-nums" icon={ArrowUpCircle} label="Ingresos de Hoy" value={formatCurrency(caja.saldo.hoy.ingresos)} tone="success" />
            <StatCard className="tabular-nums" icon={ArrowDownCircle} label="Egresos de Hoy" value={formatCurrency(caja.saldo.hoy.egresos)} tone="danger" />
            <StatCard className="border-brand-500/60 tabular-nums shadow-glow" icon={PiggyBank} label="Saldo Actual" value={formatCurrency(caja.saldo.actual)} tone="brand" />
          </div>

          <Card>
            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-white">{tituloPeriodo(caja)}</h2>
                  <p className="mt-0.5 text-sm text-carbon-400">
                    {detallePeriodo(caja)} · {sinMovimientos ? "no hay movimientos para cerrar" : `${plural(caja.cantidad)} sin cerrar`}
                  </p>
                </div>
                {caja.puedeCerrar ? (
                  <Button onClick={cierre.abrir} disabled={sinMovimientos}>
                    <Lock className="h-4 w-4" /> Cerrar Caja
                  </Button>
                ) : (
                  <p className="text-xs text-carbon-400">Solo un administrador del taller puede cerrar la Caja.</p>
                )}
              </div>
              <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
                <StatCard className="bg-carbon-900 tabular-nums" label="Ingresos sin cerrar" value={formatCurrency(caja.ingresos)} />
                <StatCard className="bg-carbon-900 tabular-nums" label="Egresos sin cerrar" value={formatCurrency(caja.egresos)} />
                <StatCard className="bg-carbon-900 tabular-nums" label="Resultado sin cerrar" value={formatCurrency(caja.resultado)} />
              </div>
              {caja.correcciones !== 0 && (
                <p className="text-sm text-carbon-300">El resultado incluye anulaciones de movimientos anteriores por {formatCurrency(caja.correcciones)}.</p>
              )}
              {nota && <p className="text-sm text-amber-300">{nota}</p>}
            </CardContent>
          </Card>

          <p className="text-xs text-carbon-400">
            {caja.saldo.arrancaEnCero
              ? "El saldo arranca en $0 al comenzar la nueva etapa de Caja y suma los movimientos posteriores, estén o no cerrados."
              : "El saldo parte del último cierre anterior y suma todos los movimientos posteriores, estén o no cerrados."}{" "}
            Cerrar Caja guarda los movimientos: no retira ni mueve dinero.
          </p>

          {caja.saldo.sinCierreAnterior.cantidad > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-500/30 bg-amber-500/10 px-4 py-3">
              <p className="min-w-0 flex-1 text-sm text-amber-300">
                Hay {registros(caja.saldo.sinCierreAnterior.cantidad)} sin cierre anterior (neto {formatCurrency(caja.saldo.sinCierreAnterior.neto)}).
                Se muestran en el historial y no están sumados al saldo.
              </p>
              <Button variant="outline" size="sm" onClick={() => { setEstadoFilter("sin-cierre-anterior"); setTipoFilter(""); }}>
                Ver esos movimientos
              </Button>
            </div>
          )}
        </div>
      )}

      {cierre.modal}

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

      <Modal open={showEgreso} onClose={() => setShowEgreso(false)} title="Registrar Egreso">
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
            <Button type="submit" loading={submitting} variant="danger">Registrar Egreso</Button>
          </div>
        </form>
      </Modal>

      <h2 className="mb-4 text-lg font-semibold text-white">Historial de Movimientos</h2>
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex flex-col gap-3 sm:flex-row">
          <Select aria-label="Filtrar por tipo" value={tipoFilter} onChange={(e) => setTipoFilter(e.target.value)} className="sm:w-56">
            <option value="">Todos los movimientos</option>
            <option value="INGRESO">Solo Ingresos</option>
            <option value="EGRESO">Solo Egresos</option>
          </Select>
          <Select aria-label="Filtrar por estado de cierre" value={estadoFilter} onChange={(e) => setEstadoFilter(e.target.value)} className="sm:w-56">
            {filtrosDisponibles.map((f) => (
              <option key={f.value} value={f.value}>
                {f.label}
              </option>
            ))}
          </Select>
        </div>
        <Button variant="outline" onClick={() => exportarMovimientos(`movimientos-caja-${todayAR()}.csv`, visibles)} disabled={visibles.length === 0}>
          <Download className="h-4 w-4" /> Exportar CSV
        </Button>
      </div>

      {cargandoHistorial ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : historial === null ? (
        <Card>
          <CardContent>
            <p className="text-sm text-carbon-200">No se pudo cargar el historial.</p>
            <Button variant="outline" className="mt-3" onClick={loadHistorial}>Reintentar</Button>
          </CardContent>
        </Card>
      ) : visibles.length === 0 ? (
        <Card>
          <EmptyState icon={Wallet} title={historial.length === 0 ? "No hay movimientos registrados" : "Ningún movimiento coincide con el filtro"} />
        </Card>
      ) : (
        <>
          <p className="mb-2 text-xs text-carbon-400">{registros(visibles.length)}</p>
          <TablaMovimientos movimientos={visibles} onAnulado={recargar} />
        </>
      )}
    </AppShell>
  );
}
