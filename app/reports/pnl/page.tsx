"use client";

import { formatCurrency } from "@/lib/utils";
import { useEffect, useState } from "react";
import { Download, Printer } from "lucide-react";
import { downloadCsv } from "@/lib/csv";
import { AppShell } from "@/components/layout/AppShell";
import { PrintTallerLogo } from "@/components/common/TallerLogo";
import { PageHeader } from "@/components/common/PageHeader";
import { Card, CardContent } from "@/components/ui/Card";
import { Button } from "@/components/ui/Button";
import { Table, Thead, Tbody, Tr, Th, Td } from "@/components/ui/Table";
import { Skeleton } from "@/components/ui/EmptyState";
import { todayAR } from "@/lib/dates";

interface MonthlyPnl {
  mes: number;
  anio: number;
  ingresos: number;
  costos: number;
  costosFijos: number;
  costosVariables: number;
  resultadoCostos: number;
  egresosCaja: number;
  egresosPorGrupo: { compras: number; gastos: number; sinClasificar: number };
  flujoCaja: number;
}

interface PnlData {
  monthlyData: MonthlyPnl[];
  costosPorCategoriaMesActual: Array<{ categoria: string; monto: number }>;
  egresosPorCategoriaMesActual: Array<{ categoria: string; monto: number }>;
}

const MESES = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

const EGRESO_LABELS: Record<string, string> = {
  COMPRA_REPUESTOS: "Compra de Repuestos",
  COMPRA_MATERIALES: "Compra de Materiales",
  GASTO_SERVICIOS: "Gasto de Servicios",
  GASTO_MANTENIMIENTO: "Gasto de Mantenimiento",
  GASTO_SUELDOS: "Sueldos",
  GASTO_ALQUILER: "Alquiler",
  GASTO_SERVICIOS_UTILES: "Servicios (luz, agua, etc.)",
  GASTO_IMPUESTOS: "Impuestos",
  GASTO_OTROS: "Otros Gastos",
};

const signed = (n: number) => (n >= 0 ? "text-emerald-400" : "text-red-400");

function CategoryList({ rows, empty, label }: { rows: Array<{ categoria: string; monto: number }>; empty: string; label: (c: string) => string }) {
  const visible = rows.filter((r) => r.monto !== 0);
  if (visible.length === 0) return <p className="text-sm text-carbon-400">{empty}</p>;
  return (
    <ul className="divide-y divide-carbon-700 text-sm text-carbon-200">
      {visible.map((r) => (
        <li key={r.categoria} className="flex justify-between py-2">
          <span>{label(r.categoria)}</span>
          <span className="font-medium">{formatCurrency(r.monto)}</span>
        </li>
      ))}
    </ul>
  );
}

export default function PnlReportPage() {
  const [data, setData] = useState<PnlData | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    async function load() {
      try {
        const response = await fetch("/api/reports/pnl");
        if (response.ok) {
          setData(await response.json());
        }
      } catch (error) {
        console.error("Error loading P&L report:", error);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, []);

  function exportCsv() {
    if (!data) return;
    downloadCsv(
      `reporte-resultados-${todayAR()}.csv`,
      ["Mes", "Año", "Ingresos cobrados", "Costos fijos", "Costos variables", "Costos totales", "Resultado según Costos", "Caja: compras", "Caja: gastos", "Caja: otros sin clasificar", "Caja: egresos totales", "Flujo de Caja"],
      data.monthlyData.map((m) => [
        MESES[m.mes - 1],
        m.anio,
        ...[m.ingresos, m.costosFijos, m.costosVariables, m.costos, m.resultadoCostos, m.egresosPorGrupo.compras, m.egresosPorGrupo.gastos, m.egresosPorGrupo.sinClasificar, m.egresosCaja, m.flujoCaja].map((n) => n.toFixed(2)),
      ])
    );
  }

  return (
    <AppShell>
      <PrintTallerLogo />
      <PageHeader
        className="no-print"
        title="Resultados del taller"
        description="Lo cobrado, comparado con los costos registrados y con lo que salió de Caja"
        actions={
          data && (
            <>
              <Button variant="outline" onClick={exportCsv}>
                <Download className="h-4 w-4" /> Exportar CSV
              </Button>
              <Button variant="secondary" onClick={() => window.print()}>
                <Printer className="h-4 w-4" /> Imprimir / PDF
              </Button>
            </>
          )
        }
      />

      {loading ? (
        <Skeleton className="h-96 w-full" />
      ) : !data ? (
        <p className="text-sm text-carbon-400">Error cargando el reporte</p>
      ) : (
        <>
          <Card className="mb-6">
            <CardContent>
              <h2 className="mb-2 text-lg font-semibold text-white">Cómo leer este reporte</h2>
              <ul className="list-inside list-disc space-y-1 text-sm text-carbon-300">
                <li><strong>Ingresos cobrados:</strong> dinero que entró a Caja en el mes (cobros, señas, anticipos y pagos de cuenta corriente), menos las anulaciones. No incluye trabajos pendientes de cobro ni cargos a cuenta corriente.</li>
                <li><strong>Resultado según Costos</strong> = ingresos cobrados − costos cargados en la sección <em>Costos</em> para ese mes. No resta los egresos de Caja ni las compras de stock.</li>
                <li><strong>Flujo de Caja</strong> = ingresos cobrados − todos los egresos cargados en <em>Caja</em>. Incluye compras (aunque el repuesto siga en stock) y «Otros gastos», que pueden ser retiros de dinero. No resta lo cargado en Costos.</li>
              </ul>
              <p className="mt-3 rounded-lg border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-sm text-amber-300">
                No sumes las dos columnas: un mismo gasto puede estar cargado en Costos y en Caja. Ninguna de las dos cifras es por sí sola la ganancia del taller.
              </p>
            </CardContent>
          </Card>

          <Card className="mb-6">
            <CardContent>
              <h2 className="mb-4 text-lg font-semibold text-white">Según la sección Costos — últimos 6 meses</h2>
              <Table>
                <Thead>
                  <tr>
                    <Th>Mes</Th>
                    <Th>Ingresos cobrados</Th>
                    <Th>Costos fijos</Th>
                    <Th>Costos variables</Th>
                    <Th>Costos totales</Th>
                    <Th>Resultado según Costos</Th>
                  </tr>
                </Thead>
                <Tbody>
                  {data.monthlyData.map((m) => (
                    <Tr key={`${m.anio}-${m.mes}`}>
                      <Td>{MESES[m.mes - 1]} {m.anio}</Td>
                      <Td className="text-emerald-400">{formatCurrency(m.ingresos)}</Td>
                      <Td className="text-carbon-300">{formatCurrency(m.costosFijos)}</Td>
                      <Td className="text-carbon-300">{formatCurrency(m.costosVariables)}</Td>
                      <Td className="text-red-400">{formatCurrency(m.costos)}</Td>
                      <Td className={`font-bold ${signed(m.resultadoCostos)}`}>{formatCurrency(m.resultadoCostos)}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
            </CardContent>
          </Card>

          <Card className="mb-6">
            <CardContent>
              <h2 className="mb-4 text-lg font-semibold text-white">Según Caja — últimos 6 meses</h2>
              <Table>
                <Thead>
                  <tr>
                    <Th>Mes</Th>
                    <Th>Ingresos cobrados</Th>
                    <Th>Compras</Th>
                    <Th>Gastos</Th>
                    <Th>Otros sin clasificar</Th>
                    <Th>Flujo de Caja</Th>
                  </tr>
                </Thead>
                <Tbody>
                  {data.monthlyData.map((m) => (
                    <Tr key={`${m.anio}-${m.mes}`}>
                      <Td>{MESES[m.mes - 1]} {m.anio}</Td>
                      <Td className="text-emerald-400">{formatCurrency(m.ingresos)}</Td>
                      <Td className="text-carbon-300">{formatCurrency(m.egresosPorGrupo.compras)}</Td>
                      <Td className="text-carbon-300">{formatCurrency(m.egresosPorGrupo.gastos)}</Td>
                      <Td className="text-carbon-300">{formatCurrency(m.egresosPorGrupo.sinClasificar)}</Td>
                      <Td className={`font-bold ${signed(m.flujoCaja)}`}>{formatCurrency(m.flujoCaja)}</Td>
                    </Tr>
                  ))}
                </Tbody>
              </Table>
              <p className="mt-3 text-xs text-carbon-400">
                Compras: repuestos y materiales. Gastos: servicios, mantenimiento, sueldos, alquiler, servicios (luz, agua) e impuestos. El saldo disponible de la Caja se consulta en «Caja».
              </p>
            </CardContent>
          </Card>

          <div className="grid gap-6 md:grid-cols-2">
            <Card>
              <CardContent>
                <h2 className="mb-4 text-lg font-semibold text-white">Costos por categoría — mes actual</h2>
                <CategoryList rows={data.costosPorCategoriaMesActual} empty="Sin costos registrados este mes" label={(c) => c} />
              </CardContent>
            </Card>
            <Card>
              <CardContent>
                <h2 className="mb-4 text-lg font-semibold text-white">Egresos de Caja por categoría — mes actual</h2>
                <CategoryList rows={data.egresosPorCategoriaMesActual} empty="Sin egresos de Caja este mes" label={(c) => EGRESO_LABELS[c] ?? c} />
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </AppShell>
  );
}
