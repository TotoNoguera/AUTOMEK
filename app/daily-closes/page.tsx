"use client";

import { formatCurrency } from "@/lib/utils";
import { useSubmitGuard } from "@/lib/useSubmitGuard";
import { useEffect, useRef, useState } from "react";
import { Printer, Lock, History } from "lucide-react";
import { useToast } from "@/components/common/ToastProvider";
import { AppShell } from "@/components/layout/AppShell";
import { PrintTallerLogo } from "@/components/common/TallerLogo";
import { PageHeader } from "@/components/common/PageHeader";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Input, Select } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { StatCard } from "@/components/common/StatCard";
import { Table, Thead, Tbody, Tr, Th, Td } from "@/components/ui/Table";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { formatDateOnly, todayAR } from "@/lib/dates";

interface DailyClose {
  id: string;
  fecha: string;
  /** Primer día incluido. Vacío en cierres anteriores, que cubrían solo su día */
  fechaDesde?: string | null;
  estado: "ABIERTO" | "CERRADO" | "REABIERTO";
  saldoInicial: number;
  totalIngresos: number;
  totalEgresos: number;
  saldoFinal: number;
  notas?: string;
  closedAt?: string;
}

type Modalidad = "DIARIO" | "SEMANAL";

interface Preview {
  hoy: string;
  ultimoCierre: string | null;
  periodo: { desde: string; hasta: string; dias: number; incluyeDiasAnteriores: boolean; saldoInicial: number; ingresos: number; egresos: number; saldoFinal: number };
}

const periodLabel = (desde: string | null | undefined, hasta: string) => {
  const from = desde?.slice(0, 10);
  const to = hasta.slice(0, 10);
  return from && from !== to ? `${formatDateOnly(from)} al ${formatDateOnly(to)}` : formatDateOnly(to);
};

function todayStr() {
  return todayAR();
}

export default function DailyClosesPage() {
  const { submitting, guard } = useSubmitGuard();
  const { showToast } = useToast();
  const [closes, setCloses] = useState<DailyClose[]>([]);
  const [loading, setLoading] = useState(true);
  const [fecha, setFecha] = useState(todayStr());
  const [notas, setNotas] = useState("");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [modalidad, setModalidad] = useState<Modalidad>("DIARIO");

  useEffect(() => {
    loadCloses();
  }, []);

  useEffect(() => {
    loadPreview();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fecha]);

  async function loadCloses() {
    try {
      setLoading(true);
      const response = await fetch("/api/daily-closes");
      if (response.ok) {
        setCloses(await response.json());
      }
    } catch (error) {
      console.error("Error loading daily closes:", error);
    } finally {
      setLoading(false);
    }
  }

  // Cada consulta lleva un número: si se cambia la fecha rápido, una respuesta anterior que llega tarde se descarta
  const previewRequest = useRef(0);

  async function loadPreview() {
    const request = ++previewRequest.current;
    setPreview(null);
    if (!fecha) return;
    try {
      const response = await fetch(`/api/cash-movements/summary?fecha=${fecha}`, { cache: "no-store" });
      if (response.ok) {
        const data = await response.json();
        if (request !== previewRequest.current) return;
        setPreview(data);
        setModalidad(data.modalidad);
      }
    } catch (error) {
      console.error("Error loading preview:", error);
    }
  }

  async function changeModalidad(next: Modalidad) {
    const previous = modalidad;
    setModalidad(next);
    try {
      const response = await fetch("/api/taller", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ modalidadCierre: next }),
      });
      if (!response.ok) throw new Error((await response.json()).error);
      showToast(next === "SEMANAL" ? "Tu taller ahora usa cierre semanal" : "Tu taller ahora usa cierre diario", "success");
    } catch (error) {
      setModalidad(previous);
      // El motivo del servidor (por ejemplo, falta de permiso); un corte de red no trae uno entendible
      const reason = error instanceof Error && !(error instanceof TypeError) ? error.message : "";
      showToast(reason ? `Error: ${reason}` : "No se pudo cambiar la modalidad de cierre", "error");
    }
  }

  // Un día ya incluido en un cierre no puede volver a cerrarse: no se cuenta dos veces
  const alreadyClosed = Boolean(preview?.ultimoCierre && fecha <= preview.ultimoCierre);
  // Solo se habla de "período" si hay movimientos de días anteriores; un día sin actividad en el medio no cambia nada
  const spansSeveralDays = Boolean(preview?.periodo.incluyeDiasAnteriores);
  const closeLabel = modalidad === "SEMANAL" ? "Cerrar la semana" : spansSeveralDays ? "Cerrar Caja de este período" : "Cerrar Caja de este Día";

  async function handleClose(e: React.FormEvent) {
    e.preventDefault();
    if (!preview || preview.periodo.hasta !== fecha) return;
    const { desde, saldoFinal } = preview.periodo;
    const aviso = fecha === preview.hoy ? " Después no vas a poder cargar más movimientos de Caja con fecha de hoy." : "";
    const alcance = preview.periodo.incluyeDiasAnteriores ? periodLabel(desde, fecha) : periodLabel(null, fecha);
    if (!confirm(`¿Cerrar la caja del ${alcance}? Saldo final: ${formatCurrency(saldoFinal)}.${aviso} Esta acción no se puede deshacer.`)) return;
    try {
      const response = await fetch("/api/daily-closes", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ fecha, notas: notas || undefined }),
      });
      if (response.ok) {
        setNotas("");
        showToast("Caja cerrada correctamente", "success");
        loadCloses();
        loadPreview();
      } else {
        const error = await response.json();
        showToast(`Error: ${error.error}`, "error");
      }
    } catch (error) {
      showToast("Error cerrando caja", "error");
    }
  }

  return (
    <AppShell>
      <PrintTallerLogo />
      <PageHeader
        className="no-print"
        title="Cierre de Caja"
        description="Cerrá la caja por día o por semana y consultá el historial"
        actions={
          <Button variant="secondary" onClick={() => window.print()}>
            <Printer className="h-4 w-4" /> Imprimir / PDF
          </Button>
        }
      />

      <Card className="no-print mb-8">
        <CardContent>
          <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <h3 className="font-semibold text-white">Cerrar Caja</h3>
            <label className="flex items-center gap-2 text-xs text-carbon-300">
              Modalidad de cierre
              <Select value={modalidad} onChange={(e) => changeModalidad(e.target.value as Modalidad)} className="w-auto" disabled={!preview}>
                <option value="DIARIO">Diario</option>
                <option value="SEMANAL">Semanal</option>
              </Select>
            </label>
          </div>
          {modalidad === "SEMANAL" && (
            <p className="mb-4 text-xs text-carbon-400">
              Cargá los movimientos durante la semana y hacé un solo cierre (por ejemplo, el viernes). Incluye todo lo
              posterior al cierre anterior hasta la fecha que elijas.
            </p>
          )}
          <form onSubmit={guard(handleClose)} className="space-y-4">
            <div className="grid grid-cols-2 gap-4">
              <Input type="date" value={fecha} onChange={(e) => setFecha(e.target.value)} required />
              <Input type="text" placeholder="Notas (opcional)" value={notas} onChange={(e) => setNotas(e.target.value)} />
            </div>

            {preview && !alreadyClosed && (
              <>
                <p className="text-sm text-carbon-200">
                  {spansSeveralDays ? "Período incluido" : "Día a cerrar"}:{" "}
                  <span className="font-semibold text-white">{periodLabel(spansSeveralDays ? preview.periodo.desde : null, preview.periodo.hasta)}</span>
                  {spansSeveralDays && ` · ${preview.periodo.dias} día(s) con movimientos`}
                </p>
                <div className="grid grid-cols-1 gap-4 min-[480px]:grid-cols-2 md:grid-cols-4">
                  <StatCard label="Saldo inicial" value={formatCurrency(preview.periodo.saldoInicial)} tone="neutral" />
                  <StatCard label={spansSeveralDays ? "Ingresos del período" : "Ingresos del día"} value={formatCurrency(preview.periodo.ingresos)} tone="success" />
                  <StatCard label={spansSeveralDays ? "Egresos del período" : "Egresos del día"} value={formatCurrency(preview.periodo.egresos)} tone="danger" />
                  <StatCard label="Saldo final" value={formatCurrency(preview.periodo.saldoFinal)} tone={preview.periodo.saldoFinal >= 0 ? "brand" : "warning"} />
                </div>
              </>
            )}

            <Button type="submit" loading={submitting} disabled={alreadyClosed || !preview}>
              <Lock className="h-4 w-4" /> {alreadyClosed ? "Esa fecha ya está incluida en un cierre" : closeLabel}
            </Button>
          </form>
        </CardContent>
      </Card>

      <h2 className="mb-4 text-lg font-semibold text-white">Historial de Cierres</h2>

      {loading ? (
        <Skeleton className="h-40 w-full" />
      ) : closes.length === 0 ? (
        <Card>
          <EmptyState icon={History} title="No hay cierres registrados" />
        </Card>
      ) : (
        <Table>
          <Thead>
            <tr>
              <Th>Período</Th>
              <Th>Saldo Inicial</Th>
              <Th>Ingresos</Th>
              <Th>Egresos</Th>
              <Th>Saldo Final</Th>
              <Th>Estado</Th>
            </tr>
          </Thead>
          <Tbody>
            {closes.map((c) => (
              <Tr key={c.id}>
                <Td className="font-medium">{periodLabel(c.fechaDesde, c.fecha)}</Td>
                <Td className="text-carbon-400">{formatCurrency(c.saldoInicial)}</Td>
                <Td className="text-emerald-400">{formatCurrency(c.totalIngresos)}</Td>
                <Td className="text-red-400">{formatCurrency(c.totalEgresos)}</Td>
                <Td className="font-semibold">{formatCurrency(c.saldoFinal)}</Td>
                <Td>
                  <Badge variant="neutral">{c.estado}</Badge>
                </Td>
              </Tr>
            ))}
          </Tbody>
        </Table>
      )}
    </AppShell>
  );
}
