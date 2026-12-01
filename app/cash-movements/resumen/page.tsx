"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowDownCircle, ArrowUpCircle, Download, ListChecks, PiggyBank, Wallet } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { PageHeader } from "@/components/common/PageHeader";
import { StatCard } from "@/components/common/StatCard";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { CajaTabs } from "@/components/caja/CajaTabs";
import { fechaHora, type TotalesVista } from "@/components/caja/Totales";
import { TablaMovimientos, exportarMovimientos } from "@/components/caja/Movimientos";
import type { VistaMovimiento } from "@/lib/caja-db";
import { rangoResumen, type PresetResumen } from "@/lib/caja";
import { formatDateOnly, todayAR } from "@/lib/dates";
import { cn, formatCurrency } from "@/lib/utils";

interface Resumen extends TotalesVista {
  desde: string;
  hasta: string;
  cantidad: number;
  /** Con valor cuando el rango incluye actividad anterior al punto de partida de Caja del taller */
  inicioEtapa: string | null;
  movimientos: VistaMovimiento[];
}

const OPCIONES: Array<{ preset: PresetResumen; label: string }> = [
  { preset: "semana", label: "Esta semana" },
  { preset: "semana-pasada", label: "Semana pasada" },
  { preset: "ultimos-7", label: "Últimos 7 días" },
  { preset: "rango", label: "Elegir fechas" },
];

export default function ResumenCajaPage() {
  const [preset, setPreset] = useState<PresetResumen>("semana");
  const [desde, setDesde] = useState(() => rangoResumen("semana", todayAR()).desde);
  const [hasta, setHasta] = useState(() => todayAR());
  const [resumen, setResumen] = useState<Resumen | null>(null);
  const [error, setError] = useState("");
  // Si se cambia de opción rápido, una respuesta anterior que llega tarde se descarta
  const pedido = useRef(0);

  const cargar = useCallback(async () => {
    const actual = ++pedido.current;
    setResumen(null);
    setError("");
    const rango = preset === "rango" ? { desde, hasta } : rangoResumen(preset, todayAR());
    if (!rango.desde || !rango.hasta) return;
    try {
      const response = await fetch(`/api/cash-movements/resumen?desde=${rango.desde}&hasta=${rango.hasta}`, { cache: "no-store" });
      const data = await response.json();
      if (actual !== pedido.current) return;
      if (response.ok) setResumen(data);
      else setError(data.error);
    } catch {
      if (actual === pedido.current) setError("No se pudo cargar el resumen. Revisá tu conexión e intentá de nuevo.");
    }
  }, [preset, desde, hasta]);

  useEffect(() => {
    cargar();
  }, [cargar]);

  return (
    <AppShell>
      <PageHeader title="Resumen de Caja" description="Ingresos y egresos entre dos fechas" />
      <CajaTabs />

      <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Período del resumen">
        {OPCIONES.map((o) => (
          <button
            key={o.preset}
            type="button"
            aria-pressed={preset === o.preset}
            onClick={() => setPreset(o.preset)}
            className={cn(
              "rounded-full border px-3 py-1.5 text-sm font-medium transition-colors",
              preset === o.preset ? "border-brand-500 bg-brand-700 text-white" : "border-carbon-600 text-carbon-200 hover:bg-carbon-800"
            )}
          >
            {o.label}
          </button>
        ))}
      </div>

      {preset === "rango" && (
        <div className="mb-4 grid max-w-xl grid-cols-2 gap-3">
          <label className="text-xs text-carbon-300">
            Desde
            <Input type="date" className="mt-1" value={desde} onChange={(e) => setDesde(e.target.value)} />
          </label>
          <label className="text-xs text-carbon-300">
            Hasta
            <Input type="date" className="mt-1" value={hasta} onChange={(e) => setHasta(e.target.value)} />
          </label>
        </div>
      )}

      {error ? (
        <Card><CardContent><p className="text-sm text-amber-400">{error}</p></CardContent></Card>
      ) : !resumen ? (
        <Skeleton className="h-52 w-full" />
      ) : (
        <>
          <p className="mb-3 text-sm font-semibold text-white">
            Del {formatDateOnly(resumen.desde)} al {formatDateOnly(resumen.hasta)}
          </p>
          <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 xl:grid-cols-4">
            <StatCard className="tabular-nums" icon={ArrowUpCircle} label="Ingresos" value={formatCurrency(resumen.ingresos)} tone="success" />
            <StatCard className="tabular-nums" icon={ArrowDownCircle} label="Egresos" value={formatCurrency(resumen.egresos)} tone="danger" />
            <StatCard className="border-brand-500/60 tabular-nums shadow-glow" icon={PiggyBank} label="Resultado neto" value={formatCurrency(resumen.resultado)} tone="brand" />
            <StatCard className="tabular-nums" icon={ListChecks} label="Movimientos vigentes" value={String(resumen.cantidad)} />
          </div>
          {resumen.correcciones !== 0 && (
            <p className="mt-3 text-sm text-carbon-300">El resultado incluye anulaciones de movimientos anteriores por {formatCurrency(resumen.correcciones)}.</p>
          )}
          <p className="mt-2 text-xs text-carbon-400">Se calcula por la fecha de cada movimiento. No depende de tus cierres ni es el saldo de Caja.</p>
          {resumen.inicioEtapa && (
            <p className="mt-3 rounded-lg border border-carbon-700 bg-carbon-900 px-3 py-2 text-xs text-carbon-200">
              Este rango incluye actividad anterior a la nueva etapa de Caja, que empezó el {fechaHora(resumen.inicioEtapa)}.
            </p>
          )}

          <div className="mb-4 mt-8 flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-lg font-semibold text-white">Movimientos del período</h2>
            <Button variant="outline" onClick={() => exportarMovimientos(`caja-${resumen.desde}-a-${resumen.hasta}.csv`, resumen.movimientos)} disabled={resumen.movimientos.length === 0}>
              <Download className="h-4 w-4" /> Exportar CSV
            </Button>
          </div>
          {resumen.movimientos.length === 0 ? (
            <Card><EmptyState icon={Wallet} title="No hay movimientos en estas fechas" /></Card>
          ) : (
            <TablaMovimientos movimientos={resumen.movimientos} onAnulado={cargar} />
          )}
        </>
      )}
    </AppShell>
  );
}
