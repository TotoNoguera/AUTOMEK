"use client";

import { formatCurrency } from "@/lib/utils";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useParams } from "next/navigation";
import { ArrowLeft, Wrench, FileText, CalendarDays } from "lucide-react";
import { AppShell } from "@/components/layout/AppShell";
import { Card, CardContent } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { EmptyState, Skeleton } from "@/components/ui/EmptyState";
import { formatDateAR, formatDateOnly } from "@/lib/dates";
import { formatKm } from "@/lib/km";

interface Item {
  id: string;
  descripcion: string;
  cantidad: number;
  precioUnitario: number;
  subtotal: number;
}

interface WorkOrder {
  id: string;
  status: string;
  total: number;
  motivoIngreso: string;
  diagnostico?: string;
  observaciones?: string;
  anuladaAt?: string | null;
  kmIngreso?: number;
  kmEgreso?: number;
  fecha: string;
  items: Item[];
}

interface Quote {
  id: string;
  status: string;
  total: number;
  fecha: string;
  items: Item[];
}

interface Schedule {
  id: string;
  fecha: string;
  hora: string;
  motivo: string;
  status: string;
}

interface Vehicle {
  id: string;
  patente: string;
  marca: string;
  modelo: string;
  anio: number;
  kilometraje?: number;
  client: { id: string; nombre: string };
}

interface HistoryData {
  vehicle: Vehicle;
  workOrders: WorkOrder[];
  quotes: Quote[];
  schedules: Schedule[];
}

export default function VehicleHistoryPage() {
  const params = useParams();
  const vehicleId = params.id as string;

  const [data, setData] = useState<HistoryData | null>(null);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);

  useEffect(() => {
    async function load() {
      try {
        setLoading(true);
        const response = await fetch(`/api/vehicles/${vehicleId}/history`);
        if (response.ok) {
          setData(await response.json());
        } else {
          setNotFound(true);
        }
      } catch (error) {
        console.error("Error loading vehicle history:", error);
        setNotFound(true);
      } finally {
        setLoading(false);
      }
    }
    load();
  }, [vehicleId]);

  return (
    <AppShell>
      <Link href="/vehicles" className="mb-6 inline-flex items-center gap-1.5 text-sm font-medium text-brand-400 hover:text-brand-300">
        <ArrowLeft className="h-4 w-4" /> Volver a Vehículos
      </Link>

      {loading ? (
        <Skeleton className="h-40 w-full" />
      ) : notFound || !data ? (
        <p className="text-sm text-carbon-400">Vehículo no encontrado</p>
      ) : (
        <>
          {(() => {
            const { vehicle, workOrders, quotes, schedules } = data;
            const allDates = [
              ...workOrders.map((w) => w.fecha),
              ...quotes.map((q) => q.fecha),
              ...schedules.map((s) => s.fecha),
            ];
            const ultimaVisita = allDates.length
              ? new Date(Math.max(...allDates.map((d) => new Date(d).getTime())))
              : null;
            const trabajosRealizados = workOrders.reduce((sum, w) => sum + w.items.length, 0);
            return (
              <>
                <Card className="mb-8">
                  <CardContent>
                    <h1 className="mb-2 text-xl font-bold text-white">Historial — {vehicle.patente}</h1>
                    <p className="text-sm text-carbon-300">
                      {vehicle.marca} {vehicle.modelo} ({vehicle.anio}) — Cliente:{" "}
                      <Link href={`/clients/${vehicle.client.id}`} className="text-brand-400 hover:text-brand-300">
                        {vehicle.client.nombre}
                      </Link>
                    </p>
                    <div className="mt-4 grid grid-cols-3 gap-4 border-t border-carbon-700 pt-4">
                      <div>
                        <span className="text-xs text-carbon-400">Kilometraje actual</span>
                        <p className="text-carbon-100">{formatKm(vehicle.kilometraje)}</p>
                      </div>
                      <div>
                        <span className="text-xs text-carbon-400">Última visita</span>
                        <p className="text-carbon-100">{ultimaVisita ? ultimaVisita.toLocaleDateString("es-AR") : "Sin visitas registradas"}</p>
                      </div>
                      <div>
                        <span className="text-xs text-carbon-400">Trabajos realizados</span>
                        <p className="text-carbon-100">{trabajosRealizados}</p>
                      </div>
                    </div>
                  </CardContent>
                </Card>

                <h2 className="mb-4 text-lg font-semibold text-white">Órdenes de Trabajo ({workOrders.length})</h2>
                {workOrders.length === 0 ? (
                  <Card className="mb-8">
                    <EmptyState icon={Wrench} title="Sin órdenes de trabajo" />
                  </Card>
                ) : (
                  <div className="mb-8 space-y-3">
                    {workOrders.map((wo) => (
                      <Card key={wo.id}>
                        <CardContent className="flex items-start justify-between gap-4">
                          <div className="min-w-0">
                            <p className="font-medium text-carbon-100">{wo.motivoIngreso}</p>
                            <p className="mt-0.5 flex items-center gap-2 text-sm text-carbon-400">
                              {formatDateAR(wo.fecha)} <Badge variant={wo.anuladaAt ? "danger" : "neutral"}>{wo.anuladaAt ? "ANULADA" : wo.status}</Badge>
                            </p>
                            <p className="mt-1 text-sm text-carbon-400">
                              Km ingreso/egreso: {formatKm(wo.kmIngreso)} / {formatKm(wo.kmEgreso)}
                            </p>
                            {wo.diagnostico && <p className="text-sm text-carbon-400">Diagnóstico: {wo.diagnostico}</p>}
                            <ul className="mt-1 list-inside list-disc text-sm text-carbon-500">
                              {wo.items.map((item) => (
                                <li key={item.id}>
                                  {item.descripcion} ({item.cantidad} x {formatCurrency(item.precioUnitario)})
                                </li>
                              ))}
                            </ul>
                          </div>
                          <div className="shrink-0 text-right">
                            <p className="font-bold text-white">{formatCurrency(wo.total)}</p>
                            <Link href={`/work-orders/${wo.id}`} className="text-sm text-brand-400 hover:text-brand-300">
                              Ver →
                            </Link>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}

                <h2 className="mb-4 text-lg font-semibold text-white">Presupuestos ({quotes.length})</h2>
                {quotes.length === 0 ? (
                  <Card className="mb-8">
                    <EmptyState icon={FileText} title="Sin presupuestos" />
                  </Card>
                ) : (
                  <div className="mb-8 space-y-3">
                    {quotes.map((q) => (
                      <Card key={q.id}>
                        <CardContent className="flex items-center justify-between">
                          <p className="flex items-center gap-2 text-sm text-carbon-400">
                            {formatDateAR(q.fecha)} <Badge variant="neutral">{q.status}</Badge>
                          </p>
                          <div className="text-right">
                            <p className="font-bold text-white">{formatCurrency(q.total)}</p>
                            <Link href={`/quotes/${q.id}`} className="text-sm text-brand-400 hover:text-brand-300">
                              Ver →
                            </Link>
                          </div>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}

                <h2 className="mb-4 text-lg font-semibold text-white">Turnos ({schedules.length})</h2>
                {schedules.length === 0 ? (
                  <Card>
                    <EmptyState icon={CalendarDays} title="Sin turnos" />
                  </Card>
                ) : (
                  <div className="space-y-3">
                    {schedules.map((s) => (
                      <Card key={s.id}>
                        <CardContent>
                          <p className="font-medium text-carbon-100">{s.motivo}</p>
                          <p className="mt-0.5 flex items-center gap-2 text-sm text-carbon-400">
                            {formatDateOnly(s.fecha)} {s.hora} <Badge variant="neutral">{s.status}</Badge>
                          </p>
                        </CardContent>
                      </Card>
                    ))}
                  </div>
                )}
              </>
            );
          })()}
        </>
      )}
    </AppShell>
  );
}
