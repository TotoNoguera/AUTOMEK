"use client";

import { useCallback, useEffect, useState } from "react";
import { History, Printer, Undo2 } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { PrintTallerLogo } from "@/components/common/TallerLogo";
import { PageHeader } from "@/components/common/PageHeader";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { CajaTabs } from "@/components/caja/CajaTabs";
import { Totales, fechaHora, plural } from "@/components/caja/Totales";
import { ListaMovimientos } from "@/components/caja/Movimientos";
import type { CierreResumen } from "@/lib/caja-historial";
import type { VistaMovimiento } from "@/lib/caja-db";
import { formatDateOnly } from "@/lib/dates";
import { sendOnce, wasReplayed } from "@/lib/idempotent-fetch";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { cn } from "@/lib/utils";

type Detalle = CierreResumen & { reconstruido: boolean; coincide: boolean; movimientos: VistaMovimiento[] };

const periodo = (c: CierreResumen) =>
  c.desdeDia && c.desdeDia !== c.dia ? `${formatDateOnly(c.desdeDia)} al ${formatDateOnly(c.dia)}` : formatDateOnly(c.dia);

/** Qué va a pasar al deshacer. Cuenta registros, incluidos los movimientos anulados y sus anulaciones. */
function textoDeshacer(numero: number | null, delCierre: number, pendientes: number) {
  const vuelve = `${plural(delCierre)} del cierre n.º ${numero} ${delCierre === 1 ? "vuelve" : "vuelven"} a quedar sin cerrar`;
  if (pendientes === 0) return `${vuelve}.`;
  return `${vuelve} y ${delCierre === 1 ? "se junta" : "se juntan"} con ${plural(pendientes)} que ya ${pendientes === 1 ? "estaba" : "estaban"} sin cerrar. Van a quedar ${delCierre + pendientes}.`;
}

export default function CierresPage() {
  const { showToast } = useToast();
  const { submitting, guard } = useSubmitGuard();
  const [cierres, setCierres] = useState<CierreResumen[] | null>(null);
  const [error, setError] = useState(false);
  const [abierto, setAbierto] = useState<string | null>(null);
  const [detalle, setDetalle] = useState<Detalle | null>(null);
  const [deshacer, setDeshacer] = useState<{ cierre: CierreResumen; pendientes: number } | null>(null);
  const [motivo, setMotivo] = useState("");
  const [inicioEtapa, setInicioEtapa] = useState<string | null>(null);

  useEffect(() => {
    // Solo los talleres con un punto de partida configurado muestran la marca de nueva etapa
    fetch("/api/cash-movements/summary", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => setInicioEtapa(data?.etapa?.desde ?? null))
      .catch(() => setInicioEtapa(null));
  }, []);

  const cargar = useCallback(async () => {
    try {
      const response = await fetch("/api/daily-closes", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setCierres(await response.json());
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    cargar();
  }, [cargar]);

  async function verDetalle(id: string) {
    setDetalle(null);
    setAbierto(id);
    try {
      const response = await fetch(`/api/daily-closes/${id}`, { cache: "no-store" });
      if (!response.ok) throw new Error((await response.json()).error);
      setDetalle(await response.json());
    } catch {
      setAbierto(null);
      showToast("No se pudo cargar el detalle del cierre. Reintentá en unos segundos.", "error");
    }
  }

  async function pedirDeshacer(cierre: CierreResumen) {
    try {
      const response = await fetch("/api/cash-movements/summary", { cache: "no-store" });
      if (!response.ok) throw new Error();
      setMotivo("");
      setDeshacer({ cierre, pendientes: (await response.json()).registros });
    } catch {
      showToast("No se pudo leer la Caja. Reintentá en unos segundos.", "error");
    }
  }

  async function confirmarDeshacer() {
    if (!deshacer) return;
    try {
      const response = await sendOnce(`/api/daily-closes/${deshacer.cierre.id}/undo`, { motivo });
      if (response.ok) {
        showToast(wasReplayed(response) ? "El cierre ya se había deshecho." : "Cierre deshecho. Sus movimientos volvieron a quedar sin cerrar.", wasReplayed(response) ? "info" : "success");
        setDeshacer(null);
        setAbierto(null);
      } else {
        showToast(`Error: ${(await response.json()).error}`, "error");
      }
    } catch {
      showToast("No pudimos confirmar si se deshizo. Revisá tu conexión y volvé a tocar el botón: no se va a repetir.", "error");
    }
    await cargar();
  }

  const manuales = cierres?.filter((c) => !c.historico) ?? [];
  const anteriores = cierres?.filter((c) => c.historico) ?? [];

  function tarjeta(c: CierreResumen) {
    const desplegado = abierto === c.id;
    return (
      <li key={c.id}>
        <Card className={cn(c.anulado && "border-amber-500/40")}>
          <CardContent className="space-y-3">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h3 className="text-sm font-semibold text-white">
                  {c.historico ? `Cierre del ${periodo(c)}` : `Cierre n.º ${c.numero}`}
                </h3>
                <p className="text-xs text-carbon-400">
                  {c.closedAt ? `${c.historico ? "Hecho el " : ""}${fechaHora(c.closedAt)}` : "Sin hora registrada"}
                  {c.cerradoPor ? ` · ${c.cerradoPor}` : ""}
                </p>
              </div>
              {c.anulado && <Badge variant="warning">Anulado</Badge>}
            </div>

            <div className={cn(c.anulado && "opacity-70")}>
              <Totales totales={c} />
            </div>
            <p className="text-sm text-carbon-300">
              {c.cantidad === null ? "Cierre anterior: no guardó la cantidad de movimientos" : plural(c.cantidad)}
            </p>
            {c.notas && <p className="break-words text-xs text-carbon-400">Nota: {c.notas}</p>}
            {c.anulado && (
              <p className="break-words rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                Deshecho el {fechaHora(c.anulado.fecha)}
                {c.anulado.por ? ` por ${c.anulado.por}` : ""}. Motivo: {c.anulado.motivo}. Sus movimientos volvieron a quedar sin cerrar.
              </p>
            )}

            <div className="no-print flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" aria-expanded={desplegado} onClick={() => (desplegado ? setAbierto(null) : verDetalle(c.id))}>
                {desplegado ? "Ocultar movimientos" : "Ver movimientos"}
              </Button>
              {c.puedeDeshacer && (
                <Button variant="outline" size="sm" onClick={() => pedirDeshacer(c)}>
                  <Undo2 className="h-4 w-4" /> Deshacer último cierre
                </Button>
              )}
            </div>

            {desplegado &&
              (!detalle || detalle.id !== c.id ? (
                <Skeleton className="h-24 w-full" />
              ) : (
                <div className="space-y-2">
                  {detalle.reconstruido && (
                    <p className="text-xs text-carbon-300">
                      Este cierre es anterior y no guardó sus movimientos. Esta lista se arma por las fechas que cubría
                      {detalle.coincide ? " y coincide con sus importes." : " y NO coincide con sus importes guardados, que se conservan tal como estaban."}
                    </p>
                  )}
                  {detalle.movimientos.length === 0 ? (
                    <p className="text-sm text-carbon-400">No hay movimientos para esas fechas.</p>
                  ) : (
                    <ListaMovimientos movimientos={detalle.movimientos} onAnulado={c.anulado ? undefined : () => verDetalle(c.id)} />
                  )}
                </div>
              ))}
          </CardContent>
        </Card>
      </li>
    );
  }

  // Marca informativa: no es un cierre y no tiene importes
  const marcaEtapa = inicioEtapa && (
    <div className="mt-4 rounded-xl border border-dashed border-carbon-600 px-4 py-3">
      <p className="text-sm font-semibold text-white">Inicio de la nueva etapa de Caja</p>
      <p className="mt-1 text-xs text-carbon-300">
        {fechaHora(inicioEtapa)}. La actividad anterior se conserva completa: podés consultarla por fechas en Resumen.
      </p>
    </div>
  );

  return (
    <AppShell>
      <PrintTallerLogo />
      <PageHeader
        className="no-print"
        title="Caja"
        actions={
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" /> Imprimir / PDF
          </Button>
        }
      />
      <CajaTabs />

      <div className="max-w-3xl">
        {error ? (
          <Card>
            <CardContent>
              <p className="text-sm text-carbon-200">No se pudo cargar el historial.</p>
              <Button variant="outline" className="mt-3" onClick={cargar}>Reintentar</Button>
            </CardContent>
          </Card>
        ) : !cierres ? (
          <Skeleton className="h-40 w-full" />
        ) : cierres.length === 0 ? (
          <>
            <Card>
              <EmptyState icon={History} title="Todavía no hay cierres" />
            </Card>
            {marcaEtapa}
          </>
        ) : (
          <>
            {manuales.length > 0 && <ul className="space-y-3">{manuales.map(tarjeta)}</ul>}
            {inicioEtapa && marcaEtapa}
            {anteriores.length > 0 && (
              <>
                <h2 className="mb-3 mt-8 text-sm font-semibold uppercase tracking-wide text-carbon-300">Cierres anteriores</h2>
                <ul className="space-y-3">{anteriores.map(tarjeta)}</ul>
              </>
            )}
          </>
        )}
      </div>

      <Modal open={deshacer !== null} onClose={() => setDeshacer(null)} title="Deshacer último cierre">
        {deshacer && (
          <form onSubmit={guard(confirmarDeshacer)} className="space-y-4">
            <p className="text-sm text-carbon-200">
              {textoDeshacer(deshacer.cierre.numero, deshacer.cierre.registros ?? 0, deshacer.pendientes)}
            </p>
            <p className="text-xs text-carbon-400">
              No se cambian importes ni se crean movimientos. El cierre queda en el historial como Anulado.
            </p>
            <Input type="text" placeholder="Motivo *" value={motivo} onChange={(e) => setMotivo(e.target.value)} minLength={3} maxLength={200} required />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="secondary" onClick={() => setDeshacer(null)}>
                Cancelar
              </Button>
              <Button type="submit" loading={submitting} variant="danger">Deshacer cierre</Button>
            </div>
          </form>
        )}
      </Modal>
    </AppShell>
  );
}
