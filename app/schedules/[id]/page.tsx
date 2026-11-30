"use client";

import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { ArrowLeft, Pencil, ArrowRightCircle, Wrench, Trash2, X } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { MoneyInput } from "@/components/ui/MoneyInput";
import { formatMoneyInput, moneyValue } from "@/lib/money";
import { Input } from "@/components/ui/Input";
import { ProductLink, type ProductOption } from "@/components/stock/ProductLink";
import { Badge } from "@/components/ui/Badge";
import { Skeleton } from "@/components/ui/EmptyState";
import { PaymentForm, type PaymentFormValues } from "@/components/payments/PaymentForm";
import { formatDateAR } from "@/lib/dates";
import { round2 } from "@/lib/money";
import { cn, formatCurrency } from "@/lib/utils";

interface Schedule {
  id: string;
  fecha: string;
  hora: string;
  motivo: string;
  status: "PENDIENTE" | "CONFIRMADO" | "EN_ESPERA" | "CANCELADO" | "COMPLETADO";
  workOrderId: string | null;
  client: { id: string; nombre: string };
  vehicle: { id: string; patente: string; marca: string; modelo: string };
  payments: Array<{
    id: string;
    monto: number;
    status: string;
    fecha: string;
    observaciones?: string | null;
    anuladoMotivo?: string | null;
    method: { nombre: string };
  }>;
}

interface WorkOrderItemForm {
  descripcion: string;
  cantidad: string;
  precioUnitario: string;
  /** Producto del inventario vinculado (opcional) */
  productId?: string;
  producto?: ProductOption;
}

const STATUS_LABELS: Record<string, string> = {
  PENDIENTE: "Pendiente",
  CONFIRMADO: "Confirmado",
  EN_ESPERA: "En Espera",
  CANCELADO: "Cancelado",
  COMPLETADO: "Completado",
};

const STATUS_VARIANT: Record<string, "warning" | "info" | "neutral" | "danger" | "success"> = {
  PENDIENTE: "warning",
  CONFIRMADO: "info",
  EN_ESPERA: "neutral",
  CANCELADO: "danger",
  COMPLETADO: "success",
};

const STATUS_OPTIONS = ["PENDIENTE", "CONFIRMADO", "EN_ESPERA", "CANCELADO", "COMPLETADO"];

export default function ScheduleDetailPage() {
  const { submitting, guard } = useSubmitGuard();
  const params = useParams();
  const router = useRouter();
  const { showToast } = useToast();
  const scheduleId = params.id as string;

  const [schedule, setSchedule] = useState<Schedule | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [editing, setEditing] = useState(false);
  const [showConvert, setShowConvert] = useState(false);

  const [fecha, setFecha] = useState("");
  const [hora, setHora] = useState("");
  const [motivo, setMotivo] = useState("");

  const [motivoIngreso, setMotivoIngreso] = useState("");
  const [items, setItems] = useState<WorkOrderItemForm[]>([
    { descripcion: "", cantidad: "1", precioUnitario: "0" },
  ]);

  useEffect(() => {
    loadSchedule();
  }, [scheduleId]);

  async function loadSchedule({ silent = false } = {}) {
    try {
      if (!silent) setLoading(true);
      const response = await fetch(`/api/schedules/${scheduleId}`);
      if (response.ok) {
        const data = await response.json();
        setSchedule(data);
        setFecha(data.fecha.split("T")[0]);
        setHora(data.hora);
        setMotivo(data.motivo);
      } else {
        setNotFound(true);
      }
    } catch (error) {
      console.error("Error loading schedule:", error);
      setNotFound(true);
    } finally {
      setLoading(false);
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!schedule) return;
    try {
      const response = await fetch(`/api/schedules/${scheduleId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: schedule.client.id,
          vehicleId: schedule.vehicle.id,
          fecha,
          hora,
          motivo,
        }),
      });

      if (response.ok) {
        setEditing(false);
        showToast("Turno actualizado correctamente", "success");
        loadSchedule();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error actualizando turno", "error");
    }
  }

  async function changeStatus(status: string) {
    if (!schedule) return;
    try {
      const response = await fetch(`/api/schedules/${scheduleId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          clientId: schedule.client.id,
          vehicleId: schedule.vehicle.id,
          fecha: schedule.fecha.split("T")[0],
          hora: schedule.hora,
          motivo: schedule.motivo,
          status,
        }),
      });
      if (response.ok) {
        showToast("Estado del turno actualizado", "success");
        loadSchedule();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error cambiando estado", "error");
    }
  }

  async function deleteSchedule() {
    if (!confirm("¿Eliminar este turno?")) return;
    try {
      const response = await fetch(`/api/schedules/${scheduleId}`, { method: "DELETE" });
      if (response.ok) {
        showToast("Turno eliminado", "success");
        router.push("/schedules");
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error eliminando turno", "error");
    }
  }

  async function registerDeposit({ methodId, monto, nota }: PaymentFormValues) {
    try {
      const response = await fetch(`/api/schedules/${scheduleId}/deposit`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ methodId, monto, observaciones: nota }),
      });
      if (response.ok) {
        showToast("Seña registrada. El ingreso quedó cargado en Caja.", "success");
        await loadSchedule({ silent: true });
        return true;
      }
      const error = await response.json();
      showToast(error.error, "error");
      await loadSchedule({ silent: true });
    } catch {
      showToast("No se pudo registrar la seña. Revisá tu conexión y comprobá en Caja antes de reintentar.", "error");
    }
    return false;
  }

  async function annulDeposit(paymentId: string) {
    const motivo = window.prompt("Motivo de la anulación (obligatorio). Se registra la salida del dinero en la caja de hoy.");
    if (motivo === null) return;
    try {
      const response = await fetch(`/api/payments/${paymentId}/annul`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo }),
      });
      if (response.ok) {
        showToast("Seña anulada. Quedó registrada la anulación en Caja.", "success");
        loadSchedule({ silent: true });
      } else {
        const error = await response.json();
        showToast(error.error, "error");
      }
    } catch {
      showToast("No se pudo anular la seña. Revisá tu conexión e intentá de nuevo.", "error");
    }
  }

  function addItem() {
    setItems([...items, { descripcion: "", cantidad: "1", precioUnitario: "0" }]);
  }

  function selectProduct(index: number, product: ProductOption) {
    const newItems = [...items];
    newItems[index] = { ...newItems[index], productId: product.id, producto: product, descripcion: product.nombre, precioUnitario: formatMoneyInput(product.precioVenta) };
    setItems(newItems);
  }

  function clearProduct(index: number) {
    const newItems = [...items];
    newItems[index] = { ...newItems[index], productId: undefined, producto: undefined };
    setItems(newItems);
  }

  function removeItem(index: number) {
    setItems(items.filter((_, i) => i !== index));
  }

  function updateItem(index: number, field: keyof WorkOrderItemForm, value: string | number) {
    const newItems = [...items];
    newItems[index] = { ...newItems[index], [field]: value };
    setItems(newItems);
  }

  const total = items.reduce((sum, item) => sum + (Number(item.cantidad) || 0) * moneyValue(item.precioUnitario), 0);

  const deposits = schedule?.payments ?? [];
  const depositTotal = round2(deposits.filter((p) => p.status === "PAGADO").reduce((sum, p) => sum + p.monto, 0));
  const balance = round2(total - depositTotal);

  async function convertToWorkOrder(e: React.FormEvent) {
    e.preventDefault();
    try {
      const response = await fetch(`/api/schedules/${scheduleId}/to-work-order`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          motivoIngreso,
          items: items.map((item) => ({
            descripcion: item.descripcion,
            productId: item.productId,
            cantidad: Number(item.cantidad) || 1,
            precioUnitario: moneyValue(item.precioUnitario),
          })),
        }),
      });
      if (response.ok) {
        const workOrder = await response.json();
        showToast("Turno convertido a orden de trabajo", "success");
        router.push(`/work-orders/${workOrder.id}`);
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error convirtiendo a orden de trabajo", "error");
    }
  }

  return (
    <AppShell>
      {loading ? (
        <Skeleton className="h-64 w-full" />
      ) : notFound || !schedule ? (
        <p className="text-sm text-carbon-400">Turno no encontrado</p>
      ) : (
        <div className="mx-auto max-w-3xl">
          <Link href="/schedules" className="mb-6 inline-flex items-center gap-1.5 text-sm font-medium text-brand-400 hover:text-brand-300">
            <ArrowLeft className="h-4 w-4" /> Volver a Agenda
          </Link>

          <Card className="mb-8">
            <CardContent>
              <div className="mb-4 flex items-start justify-between">
                <div>
                  <h1 className="text-xl font-bold text-white">Turno #{schedule.id.slice(-6)}</h1>
                  <p className="text-sm text-carbon-400">
                    {new Date(`${schedule.fecha.split("T")[0]}T00:00:00`).toLocaleDateString("es-AR")} - {schedule.hora}
                  </p>
                </div>
                <Badge variant={STATUS_VARIANT[schedule.status]}>{STATUS_LABELS[schedule.status]}</Badge>
              </div>

              <div className="mb-4 grid grid-cols-2 gap-4">
                <div>
                  <span className="text-xs text-carbon-400">Cliente</span>
                  <p className="font-medium text-carbon-100">{schedule.client.nombre}</p>
                </div>
                <div>
                  <span className="text-xs text-carbon-400">Vehículo</span>
                  <p className="font-medium text-carbon-100">
                    {schedule.vehicle.patente} - {schedule.vehicle.marca} {schedule.vehicle.modelo}
                  </p>
                </div>
              </div>

              <div className="mb-4">
                <span className="text-xs text-carbon-400">Motivo</span>
                <p className="text-carbon-100">{schedule.motivo}</p>
              </div>

              <div className="mb-4 flex flex-wrap gap-2">
                {STATUS_OPTIONS.map((s) => (
                  <button
                    key={s}
                    onClick={() => changeStatus(s)}
                    disabled={schedule.status === s}
                    className={cn(
                      "rounded-full border px-3 py-1 text-xs font-medium transition-colors disabled:opacity-40",
                      schedule.status === s
                        ? "border-brand-500/40 bg-brand-500/10 text-brand-400"
                        : "border-carbon-600 text-carbon-300 hover:bg-carbon-800 hover:text-white"
                    )}
                  >
                    {STATUS_LABELS[s]}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <Button variant="secondary" onClick={() => setEditing(!editing)}>
                  <Pencil className="h-4 w-4" /> {editing ? "Cancelar" : "Editar Turno"}
                </Button>
                {!schedule.workOrderId && (
                  <Button onClick={() => setShowConvert(!showConvert)}>
                    <ArrowRightCircle className="h-4 w-4" /> {showConvert ? "Cancelar Conversión" : "Convertir a Orden de Trabajo"}
                  </Button>
                )}
                {schedule.workOrderId && (
                  <Link href={`/work-orders/${schedule.workOrderId}`}>
                    <Button variant="success">
                      <Wrench className="h-4 w-4" /> Ver Orden de Trabajo
                    </Button>
                  </Link>
                )}
                {!schedule.workOrderId && deposits.length === 0 && (
                  <Button variant="danger" onClick={deleteSchedule}>
                    <Trash2 className="h-4 w-4" /> Eliminar Turno
                  </Button>
                )}
              </div>
            </CardContent>
          </Card>

          <Card className="mb-8">
            <CardContent>
              <h3 className="mb-3 font-semibold text-white">Seña</h3>
              {deposits.length > 0 && (
                <ul className="mb-3 divide-y divide-carbon-700 text-sm">
                  {deposits.map((p) => (
                    <li key={p.id} className="flex items-center justify-between gap-3 py-2">
                      <span className={p.status === "PAGADO" ? "text-carbon-300" : "text-carbon-500 line-through"}>
                        {formatDateAR(p.fecha)} · {p.method.nombre}
                        {p.observaciones ? ` · ${p.observaciones}` : ""}
                        {p.status === "ANULADO" && p.anuladoMotivo ? ` — anulada: ${p.anuladoMotivo}` : ""}
                      </span>
                      <span className="flex items-center gap-3">
                        <span className={p.status === "PAGADO" ? "font-semibold text-emerald-400" : "text-carbon-500 line-through"}>
                          {formatCurrency(p.monto)}
                        </span>
                        {p.status === "PAGADO" && (
                          <button onClick={() => annulDeposit(p.id)} className="text-xs font-medium text-red-400 hover:text-red-300">
                            Anular
                          </button>
                        )}
                      </span>
                    </li>
                  ))}
                </ul>
              )}
              {schedule.workOrderId ? (
                <p className="text-sm text-carbon-400">
                  {depositTotal > 0 ? "La seña ya está aplicada a la orden de trabajo." : "Este turno ya tiene orden de trabajo."}{" "}
                  Los cobros siguientes se registran desde la orden.
                </p>
              ) : schedule.status === "CANCELADO" ? (
                <p className="text-sm text-carbon-400">
                  {depositTotal > 0
                    ? "El turno está cancelado y la seña sigue en Caja. Si devolvés el dinero, anulala."
                    : "El turno está cancelado: no admite señas."}
                </p>
              ) : depositTotal > 0 ? (
                <p className="text-sm text-carbon-400">Al crear la orden de trabajo, la seña se descuenta del total automáticamente.</p>
              ) : (
                <>
                  <p className="mb-3 text-sm text-carbon-400">
                    Si el cliente dejó dinero para reservar, registralo acá: ingresa en Caja ahora y se descuenta de la orden.
                  </p>
                  <PaymentForm onSubmit={registerDeposit} submitLabel="Registrar Seña" excludeCuentaCorriente withNote />
                </>
              )}
            </CardContent>
          </Card>

          {editing && (
            <Card className="mb-8">
              <CardContent>
                <h3 className="mb-4 font-semibold text-white">Editar Turno</h3>
                <form onSubmit={guard(handleSaveEdit)} className="space-y-4">
                  <div className="grid grid-cols-2 gap-4">
                    <Input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} required />
                    <Input type="time" value={hora} onChange={(e) => setHora(e.target.value)} required />
                  </div>
                  <Input type="text" placeholder="Motivo *" value={motivo} onChange={(e) => setMotivo(e.target.value)} required />
                  <Button type="submit" loading={submitting} variant="success">Guardar Cambios</Button>
                </form>
              </CardContent>
            </Card>
          )}

          {showConvert && (
            <Card>
              <CardContent>
                <h3 className="mb-4 font-semibold text-white">Convertir a Orden de Trabajo</h3>
                <form onSubmit={guard(convertToWorkOrder)} className="space-y-4">
                  <Input type="text" placeholder="Motivo de ingreso *" value={motivoIngreso} onChange={(e) => setMotivoIngreso(e.target.value)} required />
                  <div className="space-y-2">
                    {items.map((item, index) => (
                      <div key={index} className="grid grid-cols-12 gap-2 items-start">
                        <Input
                          type="text"
                          placeholder="Descripción *"
                          value={item.descripcion}
                          onChange={(e) => updateItem(index, "descripcion", e.target.value)}
                          className="col-span-6"
                          required
                        />
                        <Input
                          type="number"
                          placeholder="Cant."
                          min="0.001"
                          step="0.001"
                          value={item.cantidad}
                          onChange={(e) => updateItem(index, "cantidad", e.target.value)}
                          className="col-span-2"
                          required
                        />
                        <MoneyInput
                          placeholder="Precio Unit."
                          value={item.precioUnitario}
                          onValueChange={(v) => updateItem(index, "precioUnitario", v)}
                          containerClassName="col-span-3"
                          required
                        />
                        <button
                          type="button"
                          onClick={() => removeItem(index)}
                          disabled={items.length === 1}
                          className="col-span-1 flex items-center justify-center text-red-400 hover:text-red-300 disabled:opacity-30"
                        >
                          <X className="h-4 w-4" />
                        </button>
                        <div className="col-span-12">
                          <ProductLink
                            productId={item.productId}
                            product={item.producto}
                            cantidad={Number(item.cantidad) || 0}
                            contexto="orden"
                            onSelect={(p) => selectProduct(index, p)}
                            onClear={() => clearProduct(index)}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                  <button type="button" onClick={addItem} className="text-sm font-medium text-brand-400 hover:text-brand-300">
                    + Agregar ítem
                  </button>
                  <div className="flex items-center justify-between border-t border-carbon-700 pt-4">
                    <div>
                      <p className="text-lg font-bold text-white">Total: {formatCurrency(total)}</p>
                      {depositTotal > 0 && (
                        <>
                          <p className="text-sm text-emerald-400">Seña recibida: {formatCurrency(depositTotal)}</p>
                          <p className={cn("text-sm font-semibold", balance < 0 ? "text-amber-400" : "text-carbon-100")}>
                            {balance < 0 ? "A favor del cliente" : "Saldo pendiente"}: {formatCurrency(Math.abs(balance))}
                          </p>
                        </>
                      )}
                    </div>
                    <Button type="submit" loading={submitting}>Crear Orden de Trabajo</Button>
                  </div>
                </form>
              </CardContent>
            </Card>
          )}
        </div>
      )}
    </AppShell>
  );
}
