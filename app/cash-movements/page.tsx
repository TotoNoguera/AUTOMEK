"use client";

import { formatCurrency } from "@/lib/utils";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { useEffect, useState, useCallback } from "react";
import { Plus, Minus, Download, Wallet } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { downloadCsv } from "@/lib/csv";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/common/PageHeader";
import { Card } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Badge } from "@/components/ui/Badge";
import { Table, Thead, Tbody, Tr, Th, Td } from "@/components/ui/Table";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { StatCard } from "@/components/common/StatCard";
import { formatDateAR, todayAR } from "@/lib/dates";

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

interface CashMovement {
  id: string;
  tipo: "INGRESO" | "EGRESO";
  categoria: string;
  monto: number;
  descripcion?: string;
  fecha: string;
  workOrder?: { id: string; client: { nombre: string }; vehicle: { patente: string } } | null;
  reversalOfId?: string | null;
  reversedBy?: { id: string } | null;
  motivo?: string | null;
}

const CATEGORIA_LABELS: Record<string, string> = {
  PAGO_ORDEN: "Pago de Orden",
  ANTICIPO: "Anticipo",
  COMPRA_REPUESTOS: "Compra de Repuestos",
  COMPRA_MATERIALES: "Compra de Materiales",
  GASTO_SERVICIOS: "Gasto de Servicios",
  GASTO_MANTENIMIENTO: "Gasto de Mantenimiento",
  GASTO_SUELDOS: "Sueldos",
  GASTO_ALQUILER: "Alquiler",
  GASTO_SERVICIOS_UTILES: "Servicios (luz, agua, etc.)",
  GASTO_IMPUESTOS: "Impuestos",
  GASTO_OTROS: "Otros Gastos",
  REVERSION: "Anulación",
};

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
  const [movements, setMovements] = useState<CashMovement[]>([]);
  const [methods, setMethods] = useState<PaymentMethod[]>([]);
  const [workOrders, setWorkOrders] = useState<WorkOrderOption[]>([]);
  const [tipoFilter, setTipoFilter] = useState("");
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

  const [todaySummary, setTodaySummary] = useState<{ saldoInicial: number; ingresos: number; egresos: number } | null>(null);

  const loadTodaySummary = useCallback(async () => {
    try {
      const today = todayAR();
      const url = new URL("/api/cash-movements", window.location.origin);
      url.searchParams.set("from", today);
      url.searchParams.set("to", today);
      const [movsRes, closesRes] = await Promise.all([fetch(url), fetch("/api/daily-closes")]);
      const todayMovs: CashMovement[] = movsRes.ok ? await movsRes.json() : [];
      const closes = closesRes.ok ? await closesRes.json() : [];
      // Saldo inicial de hoy = saldo final del último cierre ANTERIOR a hoy (el cierre de hoy, si existe, ya incluye los movimientos de hoy)
      const previousClose = (closes as Array<{ fecha: string; saldoFinal: number }>)
        .filter((c) => c.fecha.slice(0, 10) < today)
        .sort((a, b) => b.fecha.localeCompare(a.fecha))[0];
      const saldoInicial = previousClose ? previousClose.saldoFinal : 0;
      const ingresos = todayMovs.filter((m) => m.tipo === "INGRESO").reduce((s, m) => s + m.monto, 0);
      const egresos = todayMovs.filter((m) => m.tipo === "EGRESO").reduce((s, m) => s + m.monto, 0);
      setTodaySummary({ saldoInicial, ingresos, egresos });
    } catch (error) {
      console.error("Error loading today's cash summary:", error);
    }
  }, []);

  const loadMovements = useCallback(async () => {
    try {
      setLoading(true);
      const url = new URL("/api/cash-movements", window.location.origin);
      if (tipoFilter) url.searchParams.set("tipo", tipoFilter);
      const response = await fetch(url);
      if (response.ok) {
        setMovements(await response.json());
      }
    } catch (error) {
      console.error("Error loading movements:", error);
    } finally {
      setLoading(false);
    }
  }, [tipoFilter]);

  useEffect(() => {
    loadMovements();
  }, [loadMovements]);

  useEffect(() => {
    loadTodaySummary();
  }, [loadTodaySummary]);

  // Se vuelve a pedir después de cobrar o anular: el saldo pendiente de cada orden cambia
  const loadWorkOrders = useCallback(async () => {
    try {
      const response = await fetch("/api/work-orders");
      if (response.ok) setWorkOrders(await response.json());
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

  const [reverseTarget, setReverseTarget] = useState<CashMovement | null>(null);
  const [reverseMotivo, setReverseMotivo] = useState("");

  function openReverse(m: CashMovement) {
    setReverseMotivo("");
    setReverseTarget(m);
  }

  async function handleReverse(e: React.FormEvent) {
    e.preventDefault();
    if (!reverseTarget) return;
    try {
      const response = await fetch(`/api/cash-movements/${reverseTarget.id}/reverse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo: reverseMotivo }),
      });
      if (response.ok) {
        showToast("Movimiento anulado. Quedó registrada la anulación en Caja.", "success");
        setReverseTarget(null);
        loadMovements();
        loadTodaySummary();
        loadWorkOrders();
      } else {
        const error = await response.json();
        showToast(error.error, "error");
      }
    } catch {
      showToast("No se pudo anular el movimiento. Revisá tu conexión e intentá de nuevo.", "error");
    }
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
      const response = await fetch("/api/cash-movements/ingreso", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          workOrderId: ingresoWorkOrderId || undefined,
          methodId: ingresoMethodId,
          monto: Number(ingresoMonto),
          descripcion: ingresoDescripcion || undefined,
        }),
      });
      if (response.ok) {
        setIngresoWorkOrderId("");
        setIngresoMethodId("");
        setIngresoMonto("");
        setIngresoDescripcion("");
        setShowIngreso(false);
        showToast("Ingreso registrado correctamente", "success");
        loadMovements();
        loadTodaySummary();
        loadWorkOrders();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error registrando ingreso", "error");
    }
  }

  async function handleEgresoSubmit(e: React.FormEvent) {
    e.preventDefault();
    try {
      const response = await fetch("/api/cash-movements/egreso", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categoria: egresoCategoria,
          monto: Number(egresoMonto),
          descripcion: egresoDescripcion || undefined,
        }),
      });
      if (response.ok) {
        setEgresoCategoria("");
        setEgresoMonto("");
        setEgresoDescripcion("");
        setShowEgreso(false);
        showToast("Egreso registrado correctamente", "success");
        loadMovements();
        loadTodaySummary();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error registrando egreso", "error");
    }
  }

  function exportCsv() {
    downloadCsv(
      `movimientos-caja-${todayAR()}.csv`,
      ["Fecha", "Tipo", "Categoría", "Cliente", "Vehículo", "Descripción", "Monto"],
      movements.map((m) => [
        formatDateAR(m.fecha),
        m.tipo === "INGRESO" ? "Ingreso" : "Egreso",
        CATEGORIA_LABELS[m.categoria] || m.categoria,
        m.workOrder?.client.nombre || "",
        m.workOrder?.vehicle.patente || "",
        m.descripcion || "",
        m.monto.toFixed(2),
      ])
    );
  }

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

      {todaySummary && (
        <div className="mb-6 grid grid-cols-2 gap-4 md:grid-cols-4">
          <StatCard label="Saldo Inicial (hoy)" value={formatCurrency(todaySummary.saldoInicial)} tone="neutral" />
          <StatCard label="Ingresos de Hoy" value={formatCurrency(todaySummary.ingresos)} tone="success" />
          <StatCard label="Egresos de Hoy" value={formatCurrency(todaySummary.egresos)} tone="danger" />
          <StatCard
            label="Saldo Actual"
            value={formatCurrency((todaySummary.saldoInicial + todaySummary.ingresos - todaySummary.egresos))}
            tone="brand"
          />
        </div>
      )}

      <Modal open={reverseTarget !== null} onClose={() => setReverseTarget(null)} title="Anular movimiento">
        <form onSubmit={guard(handleReverse)} className="space-y-4">
          <p className="text-sm text-carbon-300">
            Se va a anular {reverseTarget ? `el movimiento de ${formatCurrency(reverseTarget.monto)}` : ""}. No se borra: queda registrado con su contraasiento y el motivo.
          </p>
          <Input
            type="text"
            placeholder="Motivo de la anulación *"
            value={reverseMotivo}
            onChange={(e) => setReverseMotivo(e.target.value)}
            maxLength={200}
            required
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setReverseTarget(null)}>
              Cancelar
            </Button>
            <Button type="submit" loading={submitting} variant="danger">Anular movimiento</Button>
          </div>
        </form>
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
                setIngresoMonto(selected ? pendienteDe(selected).toFixed(2) : "");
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
          <div className="grid grid-cols-2 gap-4">
            <Input type="number" placeholder="Monto *" min="0.01" step="0.01" value={ingresoMonto} onChange={(e) => setIngresoMonto(e.target.value)} required />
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
          <div className="grid grid-cols-2 gap-4">
            <Select value={egresoCategoria} onChange={(e) => setEgresoCategoria(e.target.value)} required>
              <option value="">Categoría *</option>
              {EGRESO_CATEGORIAS.map((c) => (
                <option key={c} value={c}>
                  {CATEGORIA_LABELS[c]}
                </option>
              ))}
            </Select>
            <Input type="number" placeholder="Monto *" min="0.01" step="0.01" value={egresoMonto} onChange={(e) => setEgresoMonto(e.target.value)} required />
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

      <div className="mb-5 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Select value={tipoFilter} onChange={(e) => setTipoFilter(e.target.value)} className="sm:max-w-xs">
          <option value="">Todos los movimientos</option>
          <option value="INGRESO">Solo Ingresos</option>
          <option value="EGRESO">Solo Egresos</option>
        </Select>
        <Button variant="outline" onClick={exportCsv} disabled={movements.length === 0}>
          <Download className="h-4 w-4" /> Exportar CSV
        </Button>
      </div>

      {loading ? (
        <div className="space-y-2">
          {Array.from({ length: 6 }).map((_, i) => (
            <Skeleton key={i} className="h-12 w-full" />
          ))}
        </div>
      ) : movements.length === 0 ? (
        <Card>
          <EmptyState icon={Wallet} title="No hay movimientos registrados" />
        </Card>
      ) : (
        <Table>
          <Thead>
            <tr>
              <Th>Fecha</Th>
              <Th>Tipo</Th>
              <Th>Categoría</Th>
              <Th>Orden</Th>
              <Th>Descripción</Th>
              <Th>Monto</Th>
              <Th>Acciones</Th>
            </tr>
          </Thead>
          <Tbody>
            {movements.map((m) => (
              <Tr key={m.id}>
                <Td className="text-carbon-400">{formatDateAR(m.fecha)}</Td>
                <Td>
                  <Badge variant={m.tipo === "INGRESO" ? "success" : "danger"}>{m.tipo === "INGRESO" ? "Ingreso" : "Egreso"}</Badge>
                </Td>
                <Td className="text-carbon-400">{CATEGORIA_LABELS[m.categoria] || m.categoria}</Td>
                <Td className="text-carbon-400">{m.workOrder ? `${m.workOrder.client.nombre} - ${m.workOrder.vehicle.patente}` : "-"}</Td>
                <Td className="text-carbon-400">{m.descripcion || "-"}</Td>
                {(() => {
                  // Efecto real sobre la caja: ingreso suma, egreso resta; una anulación tiene el signo contrario al original
                  const efecto = m.tipo === "EGRESO" ? -m.monto : m.monto;
                  return (
                    <Td className={`font-semibold ${efecto >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                      {efecto > 0 ? "+" : ""}{formatCurrency(efecto)}
                    </Td>
                  );
                })()}
                <Td>
                  {m.reversedBy ? (
                    <Badge variant="neutral">Anulado</Badge>
                  ) : m.categoria === "REVERSION" ? (
                    <span className="text-xs text-carbon-400">{m.motivo || "Anulación"}</span>
                  ) : (
                    <button
                      onClick={() => openReverse(m)}
                      className="text-xs font-medium text-red-400 hover:text-red-300"
                    >
                      Anular
                    </button>
                  )}
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}
    </AppShell>
  );
}
