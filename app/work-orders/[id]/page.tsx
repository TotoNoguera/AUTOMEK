"use client";

import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Printer, Pencil, Trash2, Plus, MessageCircle, Package } from "lucide-react";
import { ProductLink, type ProductOption } from "@/components/stock/ProductLink";
import { OrderStockCard } from "@/components/stock/OrderStockCard";
import { formatQuantity } from "@/lib/units";
import { TallerLogo } from "@/components/common/TallerLogo";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { formatMoneyInput, moneyValue } from "@/lib/money";
import { Input, Textarea } from "@/components/ui/Input";
import { KM_ERROR, formatKm, parseKm } from "@/lib/km";
import { Badge } from "@/components/ui/Badge";
import { Table, Thead, Tbody, Tr, Th, Td } from "@/components/ui/Table";
import { Skeleton } from "@/components/ui/EmptyState";
import { cn, formatCurrency } from "@/lib/utils";
import { pendingAmount } from "@/lib/money";
import { buildWhatsAppLink, whatsAppVehiculoListo, whatsAppRecordatorioPago } from "@/lib/whatsapp";
import { formatDateAR } from "@/lib/dates";
import { PaymentForm, type PaymentFormValues } from "@/components/payments/PaymentForm";
import { REPLAYED_MESSAGE, UNCERTAIN_MESSAGE, sendOnce, wasReplayed } from "@/lib/idempotent-fetch";

interface WorkOrderItem {
  id: string;
  productId?: string | null;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  subtotal: number;
}

interface Payment {
  id?: string;
  monto: number;
  status: string;
  fecha?: string;
  method?: { nombre: string };
  anuladoMotivo?: string | null;
  /** Presente si el pago se recibió como seña en un turno */
  scheduleId?: string | null;
}

interface WorkOrder {
  id: string;
  status: "PRESUPUESTA" | "APROBADA" | "EN_PROCESO" | "TERMINADA" | "ENTREGADA";
  total: number;
  fecha: string;
  motivoIngreso: string;
  diagnostico?: string;
  observaciones?: string;
  kmIngreso?: number;
  kmEgreso?: number;
  anuladaAt?: string | null;
  anuladaMotivo?: string | null;
  client: { id: string; nombre: string; telefono?: string };
  vehicle: { id: string; patente: string; marca: string; modelo: string };
  items: WorkOrderItem[];
  payments?: Payment[];
  margen?: number;
  taller?: { nombre: string; logo?: string | null };
}

const STATUS_LABELS: Record<string, string> = {
  PRESUPUESTA: "Presupuestada",
  APROBADA: "Aprobada",
  EN_PROCESO: "En Proceso",
  TERMINADA: "Terminada",
  ENTREGADA: "Entregada",
};

const STATUS_VARIANT: Record<string, "neutral" | "info" | "warning" | "success" | "brand"> = {
  PRESUPUESTA: "neutral",
  APROBADA: "info",
  EN_PROCESO: "warning",
  TERMINADA: "success",
  ENTREGADA: "brand",
};

const STATUS_ORDER = ["PRESUPUESTA", "APROBADA", "EN_PROCESO", "TERMINADA", "ENTREGADA"];

export default function WorkOrderDetailPage() {
  const { submitting, guard } = useSubmitGuard();
  const params = useParams();
  const { showToast } = useToast();
  const workOrderId = params.id as string;

  const [workOrder, setWorkOrder] = useState<WorkOrder | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showPayment, setShowPayment] = useState(false);

  const [motivoIngreso, setMotivoIngreso] = useState("");
  const [diagnostico, setDiagnostico] = useState("");
  const [observaciones, setObservaciones] = useState("");
  const [kmIngreso, setKmIngreso] = useState("");
  const [kmEgreso, setKmEgreso] = useState("");

  const [newItemDesc, setNewItemDesc] = useState("");
  const [newItemCant, setNewItemCant] = useState("1");
  const [newItemPrecio, setNewItemPrecio] = useState("0");
  const [newItemProductId, setNewItemProductId] = useState<string | undefined>();
  const [newItemProduct, setNewItemProduct] = useState<ProductOption | undefined>();

  useEffect(() => {
    loadWorkOrder();
  }, [workOrderId]);

  async function loadWorkOrder({ silent = false } = {}) {
    try {
      if (!silent) setLoading(true);
      const response = await fetch(`/api/work-orders/${workOrderId}`);
      if (response.ok) {
        const data = await response.json();
        setWorkOrder(data);
        setMotivoIngreso(data.motivoIngreso);
        setDiagnostico(data.diagnostico || "");
        setObservaciones(data.observaciones || "");
        setKmIngreso(formatKm(data.kmIngreso, ""));
        setKmEgreso(formatKm(data.kmEgreso, ""));
      } else {
        setNotFound(true);
      }
    } catch (error) {
      console.error("Error loading work order:", error);
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!workOrder) return;
    const ingreso = parseKm(kmIngreso);
    const egreso = parseKm(kmEgreso);
    if (ingreso === null || egreso === null) {
      showToast(KM_ERROR, "error");
      return;
    }
    try {
      const response = await fetch(`/api/work-orders/${workOrderId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: workOrder.client.id,
          vehicleId: workOrder.vehicle.id,
          motivoIngreso,
          diagnostico: diagnostico || undefined,
          observaciones: observaciones || undefined,
          kmIngreso: ingreso,
          kmEgreso: egreso,
          items: workOrder.items.map((item) => ({
            // El producto vinculado viaja con el ítem: al guardar se reemplazan todos los ítems
            productId: item.productId ?? undefined,
            descripcion: item.descripcion,
            cantidad: item.cantidad,
            precioUnitario: item.precioUnitario,
          })),
        }),
      });

      if (response.ok) {
        setEditing(false);
        showToast("Orden actualizada correctamente", "success");
        loadWorkOrder();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error actualizando orden de trabajo", "error");
    }
  }

  async function annulPayment(paymentId: string) {
    const motivo = window.prompt("Motivo de la anulación (obligatorio). El pago no se borra: queda registrado como anulado.");
    if (motivo === null) return;
    try {
      const response = await fetch(`/api/payments/${paymentId}/annul`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo }),
      });
      if (response.ok) {
        showToast("Pago anulado correctamente", "success");
        loadWorkOrder();
      } else {
        const error = await response.json();
        showToast(error.error, "error");
      }
    } catch {
      showToast("No se pudo anular el pago. Revisá tu conexión e intentá de nuevo.", "error");
    }
  }

  // Mismo endpoint que Caja: crea el pago y su movimiento, y rechaza montos mayores al saldo
  async function registerPayment({ methodId, monto }: PaymentFormValues) {
    try {
      const response = await sendOnce("/api/cash-movements/ingreso", { workOrderId, methodId, monto });
      if (response.ok) {
        showToast(wasReplayed(response) ? REPLAYED_MESSAGE : "Cobro registrado correctamente", wasReplayed(response) ? "info" : "success");
        setShowPayment(false);
        await loadWorkOrder({ silent: true });
        return true;
      }
      const error = await response.json();
      showToast(error.error, "error");
      await loadWorkOrder({ silent: true });
    } catch {
      showToast(UNCERTAIN_MESSAGE, "error");
    }
    return false;
  }

  async function changeStatus(status: string) {
    if (status === "ENTREGADA" && workOrder) {
      const pagado = (workOrder.payments ?? []).filter((p) => p.status === "PAGADO").reduce((s, p) => s + p.monto, 0);
      const falta = workOrder.total - pagado;
      const salteados = STATUS_ORDER.slice(STATUS_ORDER.indexOf(workOrder.status) + 1, -1).map((s) => STATUS_LABELS[s]);
      const aviso = [
        `¿Marcar como ENTREGADA la orden #${workOrder.id.slice(-6)} de ${workOrder.client.nombre} (${workOrder.vehicle.patente})?`,
        salteados.length ? `Se saltean: ${salteados.join(", ")}.` : "",
        falta > 0.004 ? `Queda un saldo sin cobrar de ${formatCurrency(falta)}.` : "",
        "Después no vas a poder editarla ni volver a un estado anterior.",
      ].filter(Boolean).join("\n");
      if (!window.confirm(aviso)) return;
    }
    try {
      const response = await fetch(`/api/work-orders/${workOrderId}/status`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ status }),
      });
      if (response.ok) {
        showToast("Estado actualizado correctamente", "success");
        loadWorkOrder();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error cambiando estado", "error");
    }
  }

  async function addItem(e: React.FormEvent) {
    e.preventDefault();
    try {
      const response = await sendOnce(`/api/work-orders/${workOrderId}/add-item`, {
          productId: newItemProductId,
          descripcion: newItemDesc,
          cantidad: Number(newItemCant) || 1,
          precioUnitario: moneyValue(newItemPrecio),
        });
      if (response.ok) {
        setNewItemDesc("");
        setNewItemCant("1");
        setNewItemPrecio("0");
        setNewItemProductId(undefined);
        setNewItemProduct(undefined);
        showToast(wasReplayed(response) ? REPLAYED_MESSAGE : "Trabajo agregado correctamente", wasReplayed(response) ? "info" : "success");
        loadWorkOrder();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast(UNCERTAIN_MESSAGE, "error");
    }
  }

  async function removeItem(itemId: string) {
    if (!confirm("¿Quitar este trabajo?")) return;
    try {
      const response = await fetch(`/api/work-orders/${workOrderId}/items/${itemId}`, {
        method: "DELETE",
      });
      if (response.ok) {
        showToast("Trabajo quitado", "success");
        loadWorkOrder();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error quitando trabajo", "error");
    }
  }

  async function cancelOrder() {
    const motivo = window.prompt("Anular esta orden (por ejemplo, si se cargó por error). No se borra: queda registrada como anulada, deja de contar como deuda y no admite cambios. Escribí el motivo:");
    if (motivo === null) return;
    const send = (devolverStock: boolean) =>
      fetch(`/api/work-orders/${workOrderId}/cancel`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo, devolverStock }),
      });
    try {
      let response = await send(false);
      if (!response.ok) {
        const error = await response.json();
        if (response.status === 409 && /stock/i.test(error.error) && window.confirm("Esta orden descontó repuestos del stock.\n\n¿Confirmás que NO se usaron y que vuelven al stock?")) {
          response = await send(true);
          if (!response.ok) return showToast((await response.json()).error, "error");
        } else {
          return showToast(error.error, "error");
        }
      }
      showToast("Orden anulada", "success");
      loadWorkOrder();
    } catch {
      showToast("No pudimos confirmar la anulación. Recargá la orden para ver si quedó anulada.", "error");
    }
  }

  const currentIndex = workOrder ? STATUS_ORDER.indexOf(workOrder.status) : -1;

  return (
    <AppShell>
      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : notFound || !workOrder ? (
        <p className="text-sm text-carbon-400">Orden de trabajo no encontrada</p>
      ) : (
        <>
          <div className="no-print mb-6 flex items-center justify-between">
            <Link href="/work-orders" className="inline-flex items-center gap-1.5 text-sm font-medium text-brand-400 hover:text-brand-300">
              <ArrowLeft className="h-4 w-4" /> Volver a Órdenes de Trabajo
            </Link>
            <Button variant="secondary" onClick={() => window.print()}>
              <Printer className="h-4 w-4" /> Imprimir / PDF
            </Button>
          </div>

          <Card className="mb-8">
            <CardContent>
              <div className="mb-4 flex items-start justify-between">
                <div>
                  {workOrder.taller && <TallerLogo nombre={workOrder.taller.nombre} logo={workOrder.taller.logo} className="mb-2" />}
                  <h1 className="text-xl font-bold text-white">Orden #{workOrder.id.slice(-6)}</h1>
                  <p className="text-sm text-carbon-400">{formatDateAR(workOrder.fecha)}</p>
                </div>
                {workOrder.anuladaAt ? (
                  <Badge variant="danger">Anulada</Badge>
                ) : (
                  <Badge variant={STATUS_VARIANT[workOrder.status]}>{STATUS_LABELS[workOrder.status]}</Badge>
                )}
              </div>

              <div className="mb-4 grid grid-cols-2 gap-4">
                <div>
                  <span className="text-xs text-carbon-400">Cliente</span>
                  <p className="font-medium text-carbon-100">{workOrder.client.nombre}</p>
                </div>
                <div>
                  <span className="text-xs text-carbon-400">Vehículo</span>
                  <p className="font-medium text-carbon-100">
                    {workOrder.vehicle.patente} - {workOrder.vehicle.marca} {workOrder.vehicle.modelo}
                  </p>
                </div>
              </div>

              {workOrder.anuladaAt && (
                <p className="mb-4 rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-300">
                  Orden anulada el {formatDateAR(workOrder.anuladaAt)}. Motivo: {workOrder.anuladaMotivo}. No cuenta como deuda y no admite cambios ni cobros.
                </p>
              )}

              <div className={cn("no-print mb-4 flex flex-wrap gap-2", workOrder.anuladaAt && "hidden")}>
                {STATUS_ORDER.map((status, index) => (
                  <button
                    key={status}
                    onClick={() => changeStatus(status)}
                    disabled={index <= currentIndex}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40",
                      index === currentIndex
                        ? "border-brand-500/40 bg-brand-500/10 text-brand-400"
                        : "border-carbon-600 text-carbon-300 hover:bg-carbon-800 hover:text-white"
                    )}
                  >
                    {STATUS_LABELS[status]}
                  </button>
                ))}
              </div>

              {!workOrder.anuladaAt && (() => {
                const pendiente = (workOrder.payments || []).length
                  ? workOrder.total - (workOrder.payments || []).filter((p) => p.status === "PAGADO").reduce((s, p) => s + p.monto, 0)
                  : workOrder.total;
                const listoLink =
                  (workOrder.status === "TERMINADA" || workOrder.status === "ENTREGADA") &&
                  buildWhatsAppLink(workOrder.client.telefono, whatsAppVehiculoListo(workOrder.client.nombre, workOrder.vehicle.patente));
                const cobroLink =
                  pendiente > 0.01 && buildWhatsAppLink(workOrder.client.telefono, whatsAppRecordatorioPago(workOrder.client.nombre, pendiente, `orden #${workOrder.id.slice(-6)}`));
                if (!listoLink && !cobroLink) return null;
                return (
                  <div className="no-print mb-4 flex flex-wrap gap-2">
                    {listoLink && (
                      <a
                        href={listoLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-500/30 bg-emerald-500/10 px-3 py-1.5 text-xs font-medium text-emerald-400 hover:bg-emerald-500/20"
                      >
                        <MessageCircle className="h-3.5 w-3.5" /> Avisar por WhatsApp que está listo
                      </a>
                    )}
                    {cobroLink && (
                      <a
                        href={cobroLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-1.5 text-xs font-medium text-amber-400 hover:bg-amber-500/20"
                      >
                        <MessageCircle className="h-3.5 w-3.5" /> Recordar pago pendiente
                      </a>
                    )}
                  </div>
                );
              })()}

              {editing ? (
                <form onSubmit={guard(handleSaveEdit)} className="space-y-4 border-t border-carbon-700 pt-4">
                  <div className="grid grid-cols-2 gap-4">
                    <Input type="text" placeholder="Motivo de ingreso *" value={motivoIngreso} onChange={(e) => setMotivoIngreso(e.target.value)} required className="col-span-2" />
                    <Input type="text" inputMode="numeric" placeholder="Km ingreso" value={kmIngreso} onChange={(e) => setKmIngreso(e.target.value)} />
                    <Input type="text" inputMode="numeric" placeholder="Km egreso" value={kmEgreso} onChange={(e) => setKmEgreso(e.target.value)} />
                  </div>
                  <Textarea placeholder="Diagnóstico" value={diagnostico} onChange={(e) => setDiagnostico(e.target.value)} rows={2} />
                  <Textarea placeholder="Observaciones" value={observaciones} onChange={(e) => setObservaciones(e.target.value)} rows={2} />
                  <div className="flex gap-2">
                    <Button type="submit" loading={submitting} variant="success">Guardar</Button>
                    <Button type="button" variant="secondary" onClick={() => setEditing(false)}>
                      Cancelar
                    </Button>
                  </div>
                </form>
              ) : (
                <div className="border-t border-carbon-700 pt-4">
                  <div className="mb-2 grid grid-cols-2 gap-4">
                    <div>
                      <span className="text-xs text-carbon-400">Motivo de ingreso</span>
                      <p className="text-carbon-100">{workOrder.motivoIngreso}</p>
                    </div>
                    <div>
                      <span className="text-xs text-carbon-400">Km ingreso / egreso</span>
                      <p className="text-carbon-100">{formatKm(workOrder.kmIngreso)} / {formatKm(workOrder.kmEgreso)}</p>
                    </div>
                  </div>
                  {workOrder.diagnostico && (
                    <div className="mb-2">
                      <span className="text-xs text-carbon-400">Diagnóstico</span>
                      <p className="text-carbon-100">{workOrder.diagnostico}</p>
                    </div>
                  )}
                  {workOrder.observaciones && (
                    <div className="mb-2">
                      <span className="text-xs text-carbon-400">Observaciones</span>
                      <p className="text-carbon-100">{workOrder.observaciones}</p>
                    </div>
                  )}
                  {!workOrder.anuladaAt && workOrder.status !== "ENTREGADA" && (
                    <div className="no-print mt-3 flex justify-end">
                      <button type="button" onClick={cancelOrder} className="text-xs font-medium text-red-400 hover:text-red-300">
                        Anular orden (cargada por error)
                      </button>
                    </div>
                  )}
                  {workOrder.status === "ENTREGADA" ? (
                    <p className="mt-2 text-xs text-carbon-400">
                      La orden ya fue entregada y no se puede modificar. Los cobros pendientes se registran en la sección Pagos o en Caja.
                    </p>
                  ) : !workOrder.anuladaAt && (
                    <Button variant="secondary" className="mt-2" onClick={() => setEditing(true)}>
                      <Pencil className="h-4 w-4" /> Editar Orden
                    </Button>
                  )}
                </div>
              )}
            </CardContent>
          </Card>

          <h2 className="mb-4 text-lg font-semibold text-white">Trabajos Realizados</h2>

          <Card className="mb-6">
            <Table stickyActions>
              <Thead>
                <tr>
                  <Th>Descripción</Th>
                  <Th>Cantidad</Th>
                  <Th>Precio Unit.</Th>
                  <Th>Subtotal</Th>
                  <Th className="text-right">Acciones</Th>
                </tr>
              </Thead>
              <Tbody>
                {workOrder.items.map((item) => (
                  <Tr key={item.id}>
                    <Td>
                      {item.descripcion}
                      {item.productId && <span className="ml-2 inline-flex items-center gap-1 align-middle text-[11px] text-brand-400"><Package className="h-3 w-3" /> Inventario</span>}
                    </Td>
                    <Td className="text-carbon-400">{formatQuantity(item.cantidad)}</Td>
                    <Td className="text-carbon-400">{formatCurrency(item.precioUnitario)}</Td>
                    <Td className="font-medium">{formatCurrency(item.subtotal)}</Td>
                    <Td>
                      <div className="flex justify-end">
                        {/* No usar el atributo hidden: la clase inline-flex lo anula y el botón queda visible */}
                        {workOrder.status !== "ENTREGADA" && !workOrder.anuladaAt && (
                          <button
                            onClick={() => removeItem(item.id)}
                            disabled={workOrder.items.length === 1}
                            className="inline-flex items-center gap-1 text-xs font-medium text-red-400 hover:text-red-300 disabled:opacity-30"
                          >
                            <Trash2 className="h-3.5 w-3.5" /> Quitar
                          </button>
                        )}
                      </div>
                    </Td>
                  </Tr>
                ))}
              </Tbody>
              <tfoot>
                <tr className="bg-carbon-800/60">
                  <td colSpan={3} className="px-4 py-3 text-right font-bold text-white">
                    Total:
                  </td>
                  <td colSpan={2} className="px-4 py-3 font-bold text-white">
                    {formatCurrency(workOrder.total)}
                  </td>
                </tr>
              </tfoot>
            </Table>
          </Card>

          <Card className="mb-6">
            <CardContent>
              <h3 className="mb-3 font-semibold text-white">Pagos</h3>
              {(() => {
                const todosLosPagos = workOrder.payments || [];
                const pagos = todosLosPagos.filter((p) => p.status === "PAGADO");
                const pagado = pagos.reduce((sum, p) => sum + p.monto, 0);
                const pendiente = pendingAmount(workOrder.total, workOrder.payments || []);
                const sena = pagos.filter((p) => p.scheduleId).reduce((sum, p) => sum + p.monto, 0);
                return (
                  <>
                    <div className="mb-3 grid grid-cols-1 gap-3 min-[480px]:grid-cols-3 min-[480px]:gap-4">
                      <div>
                        <span className="text-xs text-carbon-400">Total</span>
                        <p className="font-semibold text-white">{formatCurrency(workOrder.total)}</p>
                      </div>
                      <div>
                        <span className="text-xs text-carbon-400">{sena > 0 ? "Seña / abonado" : "Abonado"}</span>
                        <p className="font-semibold text-emerald-400">{formatCurrency(pagado)}</p>
                        {sena > 0 && <p className="text-xs text-carbon-400">Incluye seña de {formatCurrency(sena)}</p>}
                      </div>
                      <div>
                        <span className="text-xs text-carbon-400">{pendiente < -0.004 ? "A favor del cliente" : "Saldo pendiente"}</span>
                        {workOrder.anuladaAt ? (
                          <p className="font-semibold text-carbon-300">No se cobra</p>
                        ) : (
                          <p className={`font-semibold ${pendiente > 0.004 ? "text-red-400" : "text-emerald-400"}`}>
                            {formatCurrency(Math.abs(pendiente) <= 0.004 ? 0 : Math.abs(pendiente))}
                          </p>
                        )}
                      </div>
                    </div>
                    {todosLosPagos.length === 0 ? (
                      <p className="text-sm text-carbon-400">Todavía no hay pagos registrados.</p>
                    ) : (
                      <ul className="divide-y divide-carbon-700 text-sm">
                        {todosLosPagos.map((p, i) => (
                          <li key={p.id ?? i} className="flex items-center justify-between gap-3 py-2">
                            <span className={p.status === "PAGADO" ? "text-carbon-300" : "text-carbon-500 line-through"}>
                              {p.scheduleId ? "Seña · " : ""}
                              {p.fecha ? formatDateAR(p.fecha) : ""} {p.method ? `· ${p.method.nombre}` : ""}
                              {p.status === "ANULADO" && p.anuladoMotivo ? ` — anulado: ${p.anuladoMotivo}` : ""}
                            </span>
                            <span className="flex items-center gap-3">
                              <span className={p.status === "PAGADO" ? "font-medium text-carbon-100" : "text-carbon-500 line-through"}>{formatCurrency(p.monto)}</span>
                              {p.status === "PAGADO" && p.id && (
                                <button onClick={() => annulPayment(p.id!)} className="text-xs font-medium text-red-400 hover:text-red-300">
                                  Anular
                                </button>
                              )}
                            </span>
                          </li>
                        ))}
                      </ul>
                    )}
                    {!workOrder.anuladaAt && pendiente > 0.004 && (
                      <div className="no-print mt-3 border-t border-carbon-700 pt-3">
                        {showPayment ? (
                          <>
                            <p className="mb-3 text-sm text-carbon-400">
                              El importe viene completado con el saldo pendiente. Podés bajarlo para un pago parcial o una seña.
                            </p>
                            <PaymentForm onSubmit={registerPayment} submitLabel="Confirmar Cobro" initialAmount={formatMoneyInput(pendiente)} />
                            <button type="button" onClick={() => setShowPayment(false)} className="mt-2 text-xs font-medium text-carbon-400 hover:text-white">
                              Cancelar
                            </button>
                          </>
                        ) : (
                          <Button variant="success" onClick={() => setShowPayment(true)}>
                            <Plus className="h-4 w-4" /> Registrar Cobro
                          </Button>
                        )}
                      </div>
                    )}
                  </>
                );
              })()}
            </CardContent>
          </Card>

          <OrderStockCard workOrderId={workOrderId} refreshKey={`${workOrder.status}:${workOrder.items.map((i) => i.id).join(",")}`} />

          {workOrder.margen !== undefined && !workOrder.anuladaAt && (
            <Card className="no-print mb-8">
              <CardContent className="flex items-center justify-between">
                <span className="text-sm text-carbon-400">Margen (total de la orden - costos asociados)</span>
                <span className={`font-bold ${workOrder.margen >= 0 ? "text-emerald-400" : "text-red-400"}`}>
                  {formatCurrency(workOrder.margen)}
                </span>
              </CardContent>
            </Card>
          )}

          {workOrder.status !== "ENTREGADA" && !workOrder.anuladaAt && (
          <Card>
            <CardContent>
              <h3 className="mb-3 font-semibold text-white">Agregar Trabajo</h3>
              <form onSubmit={guard(addItem)} className="grid grid-cols-12 gap-2 items-start">
                <Input
                  type="text"
                  placeholder="Descripción *"
                  value={newItemDesc}
                  onChange={(e) => setNewItemDesc(e.target.value)}
                  className="col-span-12 sm:col-span-6"
                  required
                />
                <Input
                  type="number"
                  placeholder="Cant."
                  min="0.001"
                  step="0.001"
                  value={newItemCant}
                  onChange={(e) => setNewItemCant(e.target.value)}
                  className="col-span-4 sm:col-span-2"
                  required
                />
                <MoneyInput
                  placeholder="Precio Unit."
                  value={newItemPrecio}
                  onValueChange={setNewItemPrecio}
                  containerClassName="col-span-6 sm:col-span-3"
                  required
                />
                <Button type="submit" loading={submitting} className="col-span-2 sm:col-span-1 px-0">
                  <Plus className="h-4 w-4" />
                </Button>
                <div className="col-span-12">
                  <ProductLink
                    productId={newItemProductId}
                    product={newItemProduct}
                    cantidad={Number(newItemCant) || 0}
                    contexto="orden"
                    onSelect={(p) => {
                      setNewItemProductId(p.id);
                      setNewItemProduct(p);
                      setNewItemDesc(p.nombre);
                      setNewItemPrecio(formatMoneyInput(p.precioVenta));
                    }}
                    onClear={() => {
                      setNewItemProductId(undefined);
                      setNewItemProduct(undefined);
                    }}
                  />
                </div>
              </form>
            </CardContent>
          </Card>
          )}
        </>
      )}
    </AppShell>
  );
}
