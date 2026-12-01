"use client";

import { Fragment, useCallback, useEffect, useState } from "react";
import { History, Lock, Printer, Undo2 } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { PrintTallerLogo } from "@/components/common/TallerLogo";
import { PageHeader } from "@/components/common/PageHeader";
import { StatCard } from "@/components/common/StatCard";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { Modal } from "@/components/ui/Modal";
import { Badge } from "@/components/ui/Badge";
import { Table, Thead, Tbody, Tr, Th, Td } from "@/components/ui/Table";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { CajaTabs } from "@/components/caja/CajaTabs";
import { fechaHora, plural } from "@/components/caja/Totales";
import { detallePeriodo, notaFueraDeSaldo, tituloPeriodo, useCaja, useCierreDeCaja } from "@/components/caja/CierreDeCaja";
import { TablaMovimientos } from "@/components/caja/Movimientos";
import type { CierreResumen } from "@/lib/caja-historial";
import type { VistaMovimiento } from "@/lib/caja-db";
import { formatDateOnly } from "@/lib/dates";
import { sendOnce, wasReplayed } from "@/lib/idempotent-fetch";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { cn, formatCurrency } from "@/lib/utils";

type Detalle = CierreResumen & { reconstruido: boolean; coincide: boolean; movimientos: VistaMovimiento[] };

const periodo = (c: CierreResumen) =>
  c.desdeDia && c.desdeDia !== c.dia ? `${formatDateOnly(c.desdeDia)} al ${formatDateOnly(c.dia)}` : formatDateOnly(c.dia);

const importe = (valor: number | null) => (valor === null ? "—" : formatCurrency(valor));
const CIFRA = "whitespace-nowrap text-right tabular-nums";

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
  const { caja, cargando, cargar: cargarCaja } = useCaja();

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

  const nuevoCierre = useCierreDeCaja(caja, cargarCaja, () => {
    setAbierto(null);
    cargar();
  });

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
    const actual = await cargarCaja();
    if (!actual) {
      showToast("No se pudo leer la Caja. Reintentá en unos segundos.", "error");
      return;
    }
    setMotivo("");
    setDeshacer({ cierre, pendientes: actual.registros });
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
    await cargarCaja();
  }

  const manuales = cierres?.filter((c) => !c.historico) ?? [];
  const anteriores = cierres?.filter((c) => c.historico) ?? [];
  const inicioEtapa = caja?.etapa?.desde ?? null;
  const sinMovimientos = !caja || caja.registros === 0;
  const nota = caja ? notaFueraDeSaldo(caja) : null;

  function separador(titulo: string, texto?: string) {
    return (
      <tr className="bg-carbon-900">
        <td colSpan={6} className="px-4 py-2">
          <p className="text-xs font-semibold uppercase tracking-wide text-carbon-300">{titulo}</p>
          {texto && <p className="mt-0.5 text-xs text-carbon-400">{texto}</p>}
        </td>
      </tr>
    );
  }

  function fila(c: CierreResumen) {
    const desplegado = abierto === c.id;
    return (
      <Fragment key={c.id}>
        <Tr className={cn("align-top", c.anulado && "bg-amber-500/5")}>
          <Td className="min-w-[15rem]">
            <p className="font-medium text-white">{c.historico ? periodo(c) : `Cierre n.º ${c.numero} · ${periodo(c)}`}</p>
            <p className="mt-0.5 text-xs text-carbon-400">
              {c.closedAt ? `Hecho el ${fechaHora(c.closedAt)}` : "Sin hora registrada"}
              {c.cerradoPor ? ` · ${c.cerradoPor}` : ""}
              {c.cantidad !== null ? ` · ${plural(c.cantidad)}` : ""}
            </p>
            {c.notas && <p className="mt-0.5 break-words text-xs text-carbon-400">Nota: {c.notas}</p>}
            {c.anulado && (
              <p className="mt-1 max-w-sm break-words text-xs text-amber-300">
                Deshecho el {fechaHora(c.anulado.fecha)}
                {c.anulado.por ? ` por ${c.anulado.por}` : ""}. Motivo: {c.anulado.motivo}. Sus movimientos volvieron a quedar sin cerrar.
              </p>
            )}
            <div className="no-print mt-2 flex flex-wrap gap-x-4 gap-y-1">
              <button type="button" aria-expanded={desplegado} onClick={() => (desplegado ? setAbierto(null) : verDetalle(c.id))} className="text-xs font-medium text-brand-400 hover:underline">
                {desplegado ? "Ocultar movimientos" : "Ver movimientos"}
              </button>
              {c.puedeDeshacer && (
                <button type="button" onClick={() => pedirDeshacer(c)} className="inline-flex items-center gap-1 text-xs font-medium text-amber-400 hover:underline">
                  <Undo2 className="h-3 w-3" /> Deshacer último cierre
                </button>
              )}
            </div>
          </Td>
          <Td className={cn(CIFRA, "text-carbon-300")}>{importe(c.saldoInicial)}</Td>
          <Td className={cn(CIFRA, "text-emerald-400")}>{formatCurrency(c.ingresos)}</Td>
          <Td className={cn(CIFRA, "text-red-400")}>{formatCurrency(c.egresos)}</Td>
          <Td className={cn(CIFRA, "font-semibold text-white")}>
            {importe(c.saldoFinal)}
            {c.correcciones !== 0 && <span className="mt-0.5 block text-xs font-normal text-carbon-400">Anulaciones anteriores: {formatCurrency(c.correcciones)}</span>}
          </Td>
          <Td>{c.anulado ? <Badge variant="warning">ANULADO</Badge> : <Badge variant="neutral">CERRADO</Badge>}</Td>
        </Tr>
        {desplegado && (
          <tr>
            <td colSpan={6} className="bg-carbon-900 px-4 py-3">
              {!detalle || detalle.id !== c.id ? (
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
                    <TablaMovimientos
                      movimientos={detalle.movimientos}
                      onAnulado={c.anulado ? undefined : () => { verDetalle(c.id); cargarCaja(); }}
                    />
                  )}
                </div>
              )}
            </td>
          </tr>
        )}
      </Fragment>
    );
  }

  const marcaEtapa = inicioEtapa
    ? separador("Inicio de la nueva etapa de Caja", `${fechaHora(inicioEtapa)}. La actividad anterior se conserva completa en el historial.`)
    : null;

  return (
    <AppShell>
      <PrintTallerLogo />
      <PageHeader
        className="no-print"
        title="Cierre de Caja"
        description="Cerrá la caja cuando quieras y consultá el historial"
        actions={
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" /> Imprimir / PDF
          </Button>
        }
      />
      <CajaTabs />

      {cargando ? (
        <Skeleton className="no-print mb-8 h-56 w-full" />
      ) : !caja ? (
        <Card className="no-print mb-8">
          <CardContent>
            <p className="text-sm text-carbon-200">No se pudo cargar la Caja.</p>
            <Button variant="outline" className="mt-3" onClick={() => cargarCaja()}>Reintentar</Button>
          </CardContent>
        </Card>
      ) : (
        <Card className="no-print mb-8">
          <CardContent className="space-y-4">
            <div>
              <h2 className="font-semibold text-white">Cerrar Caja</h2>
              <p className="mt-0.5 text-sm text-carbon-400">
                {tituloPeriodo(caja)} · {detallePeriodo(caja)} · {sinMovimientos ? "no hay movimientos para cerrar" : `${plural(caja.cantidad)} sin cerrar`}
              </p>
            </div>
            <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 xl:grid-cols-4">
              <StatCard className="bg-carbon-900 tabular-nums" label="Saldo inicial" value={formatCurrency(caja.saldo.periodo.saldoInicial)} />
              <StatCard className="bg-carbon-900 tabular-nums" label="Ingresos sin cerrar" value={formatCurrency(caja.ingresos)} />
              <StatCard className="bg-carbon-900 tabular-nums" label="Egresos sin cerrar" value={formatCurrency(caja.egresos)} />
              <StatCard className="border-brand-500/60 bg-carbon-900 tabular-nums" label="Saldo final" value={formatCurrency(caja.saldo.periodo.saldoFinal)} />
            </div>
            {caja.correcciones !== 0 && (
              <p className="text-sm text-carbon-300">Incluye anulaciones de movimientos anteriores por {formatCurrency(caja.correcciones)}.</p>
            )}
            {nota && <p className="text-sm text-amber-300">{nota}</p>}
            {caja.puedeCerrar ? (
              <div className="flex flex-col gap-3 sm:flex-row">
                <Input aria-label="Notas del cierre" type="text" placeholder="Notas (opcional)" value={nuevoCierre.notas} onChange={(e) => nuevoCierre.setNotas(e.target.value)} maxLength={500} />
                <Button className="shrink-0" onClick={nuevoCierre.abrir} disabled={sinMovimientos}>
                  <Lock className="h-4 w-4" /> Cerrar Caja
                </Button>
              </div>
            ) : (
              <p className="text-xs text-carbon-400">Solo un administrador del taller puede cerrar la Caja.</p>
            )}
          </CardContent>
        </Card>
      )}
      {nuevoCierre.modal}

      <h2 className="mb-4 text-lg font-semibold text-white">Historial de Cierres</h2>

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
        <Card>
          <EmptyState icon={History} title="No hay cierres registrados" />
        </Card>
      ) : (
        <Table>
          <Thead>
            <tr>
              <Th>Período</Th>
              <Th className="text-right">Saldo Inicial</Th>
              <Th className="text-right">Ingresos</Th>
              <Th className="text-right">Egresos</Th>
              <Th className="text-right">Saldo Final</Th>
              <Th>Estado</Th>
            </tr>
          </Thead>
          <Tbody>
            {manuales.map(fila)}
            {marcaEtapa}
            {manuales.length > 0 && anteriores.length > 0 && separador("Cierres anteriores", "Muestran los importes tal como se guardaron.")}
            {anteriores.map(fila)}
          </Tbody>
        </Table>
      )}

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
