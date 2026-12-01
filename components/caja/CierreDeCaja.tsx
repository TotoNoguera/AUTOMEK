"use client";

// Lo común a las pestañas Caja y Cierres: leer lo pendiente y confirmar un cierre.
import { useCallback, useEffect, useState } from "react";
import { useToast } from "@/components/common/ToastProvider";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import type { VistaMovimiento } from "@/lib/caja-db";
import { dateStringAR, formatDateOnly } from "@/lib/dates";
import { sendOnce, wasReplayed } from "@/lib/idempotent-fetch";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { formatCurrency } from "@/lib/utils";
import { Totales, fechaHora, plural, type TotalesVista } from "./Totales";

export interface CajaAhora extends TotalesVista {
  saldo: {
    actual: number;
    periodo: { saldoInicial: number; saldoFinal: number };
    hoy: { saldoInicial: number; ingresos: number; egresos: number; saldoFinal: number };
    arrancaEnCero: boolean;
    sinCierreAnterior: { cantidad: number; neto: number };
  };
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

export const tituloPeriodo = (caja: CajaAhora) => (caja.etapa?.esPeriodoActual ? "Nueva etapa de Caja" : "Sin cerrar desde el último cierre");

export function detallePeriodo(caja: CajaAhora) {
  if (caja.etapa?.esPeriodoActual) return `Desde el ${fechaHora(caja.etapa.desde)}`;
  const cierre = caja.ultimoCierre;
  if (!cierre) return "Todavía no hiciste ningún cierre";
  // Un cierre anterior pudo hacerse días después de la fecha que cubría: en ese caso se muestra la fecha que cubría
  if (cierre.numero === null && (!cierre.closedAt || dateStringAR(new Date(cierre.closedAt)) !== cierre.dia)) {
    return `Último cierre: el del ${formatDateOnly(cierre.dia)}`;
  }
  return `Último cierre: ${cierre.closedAt ? fechaHora(cierre.closedAt) : formatDateOnly(cierre.dia)}`;
}

/** Aviso cuando el resultado del período no explica el cambio de saldo (anulación de algo que no estaba en el saldo). */
export function notaFueraDeSaldo(caja: CajaAhora) {
  const diferencia = Math.round((caja.resultado - (caja.saldo.periodo.saldoFinal - caja.saldo.periodo.saldoInicial)) * 100) / 100;
  return diferencia === 0
    ? null
    : `El resultado incluye ${formatCurrency(diferencia)} por anulaciones de movimientos que no estaban en el saldo: el saldo no cambia por ellas.`;
}

export function useCaja() {
  const [caja, setCaja] = useState<CajaAhora | null>(null);
  const [cargando, setCargando] = useState(true);

  const cargar = useCallback(async (): Promise<CajaAhora | null> => {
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
      setCargando(false);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  return { caja, cargando, cargar };
}

/** Confirmación del cierre. `abrir` vuelve a leer la Caja: lo que se muestra es lo que se va a cerrar. */
export function useCierreDeCaja(caja: CajaAhora | null, cargar: () => Promise<CajaAhora | null>, alCerrar: () => void) {
  const { showToast } = useToast();
  const { submitting, guard } = useSubmitGuard();
  const [abierto, setAbierto] = useState(false);
  const [notas, setNotas] = useState("");

  async function abrir() {
    const actual = await cargar();
    if (actual && actual.registros > 0) setAbierto(true);
    else if (!actual) showToast("No se pudo leer la Caja. Reintentá en unos segundos.", "error");
  }

  async function confirmar() {
    if (!caja) return;
    try {
      const response = await sendOnce("/api/daily-closes", { corte: caja.corte, notas: notas || undefined });
      if (response.ok) {
        const cierre = await response.json();
        setAbierto(false);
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
    await cargar();
    alCerrar();
  }

  const modal = (
    <Modal open={abierto && caja !== null} onClose={() => setAbierto(false)} title="Cerrar Caja">
      {caja && (
        <form onSubmit={guard(confirmar)} className="space-y-4">
          <p className="text-sm text-carbon-300">{plural(caja.cantidad)} sin cerrar</p>
          <Totales totales={caja} />
          <dl className="space-y-1 rounded-lg border border-carbon-700 bg-carbon-900 px-3 py-2 text-sm tabular-nums">
            <div className="flex justify-between gap-4"><dt className="text-carbon-300">Saldo inicial</dt><dd className="text-white">{formatCurrency(caja.saldo.periodo.saldoInicial)}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-carbon-300">Saldo final</dt><dd className="font-semibold text-white">{formatCurrency(caja.saldo.periodo.saldoFinal)}</dd></div>
          </dl>
          {notaFueraDeSaldo(caja) && <p className="text-xs text-amber-300">{notaFueraDeSaldo(caja)}</p>}
          <p className="text-sm text-carbon-200">Cerrar Caja guarda los movimientos, no retira ni mueve dinero.</p>
          <Input type="text" placeholder="Notas (opcional)" value={notas} onChange={(e) => setNotas(e.target.value)} maxLength={500} />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={() => setAbierto(false)}>
              Cancelar
            </Button>
            <Button type="submit" loading={submitting} disabled={caja.registros === 0}>Confirmar cierre</Button>
          </div>
        </form>
      )}
    </Modal>
  );

  return { abrir, modal, notas, setNotas };
}
