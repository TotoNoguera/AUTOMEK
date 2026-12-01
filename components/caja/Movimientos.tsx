"use client";

import { useState } from "react";
import { useToast } from "@/components/common/ToastProvider";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Table, Thead, Tbody, Tr, Th, Td } from "@/components/ui/Table";
import { downloadCsv } from "@/lib/csv";
import { formatDateOnly, formatDateTimeAR } from "@/lib/dates";
import { fechaTabla } from "./fecha";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { cn, formatCurrency } from "@/lib/utils";
import type { VistaMovimiento } from "@/lib/caja-db";
import type { EstadoMovimiento } from "@/lib/caja-saldo";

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

/** `estado` y `enSaldo` solo vienen en el historial completo de la pestaña Caja */
export type MovimientoFila = VistaMovimiento & { estado?: EstadoMovimiento; enSaldo?: boolean };

const categoria = (m: VistaMovimiento) => CATEGORIA_LABELS[m.categoria] || m.categoria;
/** Efecto real sobre la caja: ingreso suma, egreso resta; una anulación tiene el signo contrario al original */
const efecto = (m: VistaMovimiento) => (m.tipo === "EGRESO" ? -m.monto : m.monto);

export function textoEstado(estado: EstadoMovimiento) {
  switch (estado.tipo) {
    case "sin-cerrar":
      return "Sin cerrar";
    case "cierre":
      return `Cierre n.º ${estado.numero}`;
    case "cierre-anterior":
      return `Cierre del ${formatDateOnly(estado.dia)}`;
    case "sin-cierre-anterior":
      return "Sin cierre anterior";
    case "antes-de-etapa":
      return "Anterior a la nueva etapa";
  }
}

const VARIANTE_ESTADO = {
  "sin-cerrar": "brand",
  cierre: "neutral",
  "cierre-anterior": "neutral",
  "sin-cierre-anterior": "warning",
  "antes-de-etapa": "info",
} as const;

export function exportarMovimientos(nombre: string, movimientos: MovimientoFila[]) {
  const conEstado = movimientos.some((m) => m.estado);
  downloadCsv(
    nombre,
    ["Fecha y hora", "Tipo", "Categoría", "Cliente", "Vehículo", "Descripción", "Monto", "Motivo de anulación", "Anulado", ...(conEstado ? ["Cierre", "Suma en el saldo"] : [])],
    movimientos.map((m) => [
      formatDateTimeAR(m.fecha),
      m.tipo === "INGRESO" ? "Ingreso" : "Egreso",
      categoria(m),
      m.cliente || "",
      m.patente || "",
      m.descripcion || "",
      m.monto.toFixed(2),
      m.motivo || "",
      m.anulado ? "Sí" : "No",
      ...(conEstado ? [m.estado ? textoEstado(m.estado) : "", m.enSaldo ? "Sí" : "No"] : []),
    ])
  );
}

/** Tabla de movimientos. Con `onAnulado` permite anular (el servidor exige un administrador). */
export function TablaMovimientos({ movimientos, onAnulado }: { movimientos: MovimientoFila[]; onAnulado?: () => void }) {
  const { showToast } = useToast();
  const { submitting, guard } = useSubmitGuard();
  const [target, setTarget] = useState<VistaMovimiento | null>(null);
  const [motivo, setMotivo] = useState("");
  const conEstado = movimientos.some((m) => m.estado);

  async function anular() {
    if (!target) return;
    try {
      const response = await fetch(`/api/cash-movements/${target.id}/reverse`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ motivo }),
      });
      if (response.ok) {
        showToast("Movimiento anulado. Quedó registrada la anulación en Caja.", "success");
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
      <Table stickyActions={Boolean(onAnulado)} className="[&_td]:px-2.5 [&_th]:px-2.5">
        <Thead>
          <tr>
            <Th>Fecha</Th>
            <Th>Tipo</Th>
            <Th>Categoría</Th>
            <Th>Orden</Th>
            <Th>Descripción</Th>
            <Th className="text-right">Monto</Th>
            {conEstado && <Th>Cierre</Th>}
            {onAnulado && <Th className="no-print">Acciones</Th>}
          </tr>
        </Thead>
        <Tbody>
          {movimientos.map((m) => (
            <Tr key={m.id}>
              <Td className="whitespace-nowrap tabular-nums text-carbon-300">
                {fechaTabla(m.fecha)}
                {/* En celular el importe se ve sin deslizar la tabla; la columna Monto se conserva */}
                <span className={cn("mt-1 block text-sm font-semibold md:hidden", m.anulado ? "text-carbon-400 line-through" : efecto(m) >= 0 ? "text-emerald-400" : "text-red-400")}>
                  {efecto(m) > 0 ? "+" : ""}
                  {formatCurrency(efecto(m))}
                </span>
              </Td>
              <Td>
                <Badge variant={m.tipo === "INGRESO" ? "success" : "danger"}>{m.tipo === "INGRESO" ? "Ingreso" : "Egreso"}</Badge>
              </Td>
              <Td className="whitespace-nowrap text-carbon-300">{categoria(m)}</Td>
              <Td className="text-carbon-300">{m.cliente ? `${m.cliente} - ${m.patente}` : "-"}</Td>
              <Td className="min-w-[8rem] break-words text-carbon-300">
                {m.descripcion || "-"}
                {m.reversalOfId && m.motivo && <span className="mt-0.5 block text-xs text-carbon-400">Motivo: {m.motivo}</span>}
              </Td>
              <Td
                className={cn(
                  "whitespace-nowrap text-right text-[0.95rem] font-semibold tabular-nums",
                  m.anulado ? "text-carbon-400 line-through" : efecto(m) >= 0 ? "text-emerald-400" : "text-red-400"
                )}
              >
                {efecto(m) > 0 ? "+" : ""}
                {formatCurrency(efecto(m))}
              </Td>
              {conEstado && (
                <Td className="whitespace-nowrap">
                  {m.estado && <Badge variant={VARIANTE_ESTADO[m.estado.tipo]}>{textoEstado(m.estado)}</Badge>}
                </Td>
              )}
              {onAnulado && (
                <Td className="no-print whitespace-nowrap">
                  {m.anulado ? (
                    <Badge variant="neutral">Anulado</Badge>
                  ) : m.reversalOfId ? (
                    <span className="text-xs text-carbon-400">Anulación</span>
                  ) : (
                    <button
                      onClick={() => {
                        setMotivo("");
                        setTarget(m);
                      }}
                      className="text-xs font-medium text-red-400 hover:text-red-300"
                    >
                      Anular
                    </button>
                  )}
                </Td>
              )}
            </Tr>
          ))}
        </Tbody>
      </Table>

      <Modal open={target !== null} onClose={() => setTarget(null)} title="Anular movimiento">
        <form onSubmit={guard(anular)} className="space-y-4">
          <p className="text-sm text-carbon-300">
            Se va a anular {target ? `el movimiento de ${formatCurrency(target.monto)}` : ""}. No se borra: queda registrado con su contraasiento y el motivo. Si ya está en un cierre, ese cierre no cambia y la anulación entra en el período actual.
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
