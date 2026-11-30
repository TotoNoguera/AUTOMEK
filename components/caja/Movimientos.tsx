"use client";

import { useState } from "react";
import { useToast } from "@/components/common/ToastProvider";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { downloadCsv } from "@/lib/csv";
import { formatDateTimeAR } from "@/lib/dates";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { cn, formatCurrency } from "@/lib/utils";
import type { VistaMovimiento } from "@/lib/caja-db";
import { fechaHora } from "./Totales";

export const CATEGORIA_LABELS: Record<string, string> = {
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

const categoria = (m: VistaMovimiento) => CATEGORIA_LABELS[m.categoria] || m.categoria;
/** Efecto real sobre el resultado: ingreso suma, egreso resta; una anulación tiene el signo contrario al original */
const efecto = (m: VistaMovimiento) => (m.tipo === "EGRESO" ? -m.monto : m.monto);

export function exportarMovimientos(nombre: string, movimientos: VistaMovimiento[]) {
  downloadCsv(
    nombre,
    ["Fecha y hora", "Tipo", "Categoría", "Cliente", "Vehículo", "Descripción", "Monto"],
    movimientos.map((m) => [
      formatDateTimeAR(m.fecha),
      m.tipo === "INGRESO" ? "Ingreso" : "Egreso",
      categoria(m),
      m.cliente || "",
      m.patente || "",
      m.descripcion || "",
      m.monto.toFixed(2),
    ])
  );
}

/** Lista de movimientos. Con `onAnulado` permite anular (el servidor exige un administrador). */
export function ListaMovimientos({ movimientos, onAnulado }: { movimientos: VistaMovimiento[]; onAnulado?: () => void }) {
  const { showToast } = useToast();
  const { submitting, guard } = useSubmitGuard();
  const [target, setTarget] = useState<VistaMovimiento | null>(null);
  const [motivo, setMotivo] = useState("");

  async function anular() {
    if (!target) return;
    try {
      const response = await fetch(`/api/cash-movements/${target.id}/reverse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo }),
      });
      if (response.ok) {
        showToast("Movimiento anulado. La anulación quedó en el período actual de Caja.", "success");
        setTarget(null);
        onAnulado?.();
      } else {
        showToast((await response.json()).error, "error");
      }
    } catch {
      showToast("No se pudo anular el movimiento. Revisá tu conexión e intentá de nuevo.", "error");
    }
  }

  return (
    <>
      <ul className="divide-y divide-carbon-700/70 overflow-hidden rounded-xl border border-carbon-700">
        {movimientos.map((m) => {
          const esAnulacion = Boolean(m.reversalOfId);
          const titulo = m.cliente ? `${m.cliente} · ${m.patente}` : m.descripcion || categoria(m);
          const detalle = [categoria(m), m.cliente || m.descripcion === titulo ? (m.cliente ? m.descripcion : null) : m.descripcion].filter(Boolean).join(" · ");
          return (
            <li key={m.id} className="flex items-start justify-between gap-3 px-4 py-3">
              <div className="min-w-0">
                <p className={cn("break-words text-sm font-medium", m.anulado ? "text-carbon-400 line-through" : "text-carbon-100")}>{titulo}</p>
                <p className="mt-0.5 break-words text-xs text-carbon-400">
                  {fechaHora(m.fecha)} · {detalle}
                </p>
              </div>
              <div className="shrink-0 text-right">
                <p className={cn("text-sm font-semibold tabular-nums", m.anulado ? "text-carbon-400 line-through" : efecto(m) >= 0 ? "text-emerald-400" : "text-red-400")}>
                  {efecto(m) > 0 ? "+" : ""}
                  {formatCurrency(efecto(m))}
                </p>
                {m.anulado ? (
                  <Badge variant="neutral" className="mt-1">Anulado</Badge>
                ) : !esAnulacion && onAnulado ? (
                  <button
                    onClick={() => {
                      setMotivo("");
                      setTarget(m);
                    }}
                    className="no-print mt-1 text-xs font-medium text-red-400 hover:text-red-300"
                  >
                    Anular
                  </button>
                ) : null}
              </div>
            </li>
          );
        })}
      </ul>

      <Modal open={target !== null} onClose={() => setTarget(null)} title="Anular movimiento">
        <form onSubmit={guard(anular)} className="space-y-4">
          <p className="text-sm text-carbon-300">
            Se va a anular {target ? `el movimiento de ${formatCurrency(target.monto)}` : ""}. No se borra: queda registrado con el motivo. Si ya está en un cierre, ese cierre no cambia y la anulación entra en el período actual.
          </p>
          <Input type="text" placeholder="Motivo de la anulación *" value={motivo} onChange={(e) => setMotivo(e.target.value)} maxLength={200} required />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setTarget(null)}>
              Cancelar
            </Button>
            <Button type="submit" loading={submitting} variant="danger">Anular movimiento</Button>
          </div>
        </form>
      </Modal>
    </>
  );
}
