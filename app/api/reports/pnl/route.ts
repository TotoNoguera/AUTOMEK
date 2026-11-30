import { auth } from "@/lib/auth";
import { unauthorizedResponse, noTallerResponse } from "@/lib/api";
import { db } from "@/lib/db";
import { monthRangeAR, shiftMonth, yearMonthAR } from "@/lib/dates";
import { round2 } from "@/lib/money";
import { NextResponse } from "next/server";
import { summarizeCashExpenses } from "@/lib/profit-report";

export async function GET() {
  try {
    const session = await auth();
    if (!session?.user) {
      return unauthorizedResponse();
    }

    const userTaller = await db.userTaller.findFirst({
      where: { userId: session.user.id },
    });
    if (!userTaller) {
      return noTallerResponse();
    }
    const tallerId = userTaller.tallerId;
    const now = yearMonthAR();

    const monthlyData: Array<{
      mes: number;
      anio: number;
      ingresos: number;
      costos: number;
      costosFijos: number;
      costosVariables: number;
      resultadoCostos: number;
      egresosCaja: number;
      egresosPorGrupo: Record<string, number>;
      flujoCaja: number;
    }> = [];
    let egresosPorCategoriaMesActual: Record<string, number> = {};

    for (let i = 5; i >= 0; i--) {
      const { year: anio, month: mes } = shiftMonth(now.year, now.month, -i);
      const { start: mStart, end: mEnd } = monthRangeAR(anio, mes);

      const [cash, costs] = await Promise.all([
        db.cashMovement.findMany({
          where: { tallerId, fecha: { gte: mStart, lt: mEnd } },
          include: { reversalOf: { select: { categoria: true } } },
        }),
        db.cost.findMany({
          where: { tallerId, mes, anio },
        }),
      ]);

      // Dinero realmente cobrado: un cargo a cuenta corriente no genera movimiento y una anulación resta
      const ingresos = round2(cash.filter((m) => m.tipo === "INGRESO").reduce((s, m) => s + m.monto, 0));
      const egresos = summarizeCashExpenses(cash.filter((m) => m.tipo === "EGRESO"));
      if (i === 0) egresosPorCategoriaMesActual = egresos.categorias;
      const costosFijos = round2(costs.filter((c) => c.tipo === "FIJO").reduce((s, c) => s + c.monto, 0));
      const costosVariables = round2(
        costs.filter((c) => c.tipo === "VARIABLE").reduce((s, c) => s + c.monto, 0)
      );
      const costosTotal = round2(costosFijos + costosVariables);

      monthlyData.push({
        mes,
        anio,
        ingresos,
        costos: costosTotal,
        costosFijos,
        costosVariables,
        resultadoCostos: round2(ingresos - costosTotal),
        egresosCaja: egresos.total,
        egresosPorGrupo: egresos.grupos,
        flujoCaja: round2(ingresos - egresos.total),
      });
    }

    // Costos por categoría del mes actual
    const currentMes = now.month;
    const currentAnio = now.year;
    const currentCosts = await db.cost.findMany({
      where: { tallerId, mes: currentMes, anio: currentAnio },
    });
    const porCategoria = new Map<string, number>();
    for (const c of currentCosts) {
      porCategoria.set(c.categoria, (porCategoria.get(c.categoria) || 0) + c.monto);
    }

    return NextResponse.json(
      {
        monthlyData,
        egresosPorCategoriaMesActual: Object.entries(egresosPorCategoriaMesActual).map(([categoria, monto]) => ({ categoria, monto })),
        costosPorCategoriaMesActual: Array.from(porCategoria.entries()).map(
          ([categoria, monto]) => ({ categoria, monto })
        ),
      },
      { status: 200 }
    );
  } catch (error) {
    console.error("PnL report GET error:", error);
    return NextResponse.json(
      { error: "No se pudo cargar la información. Reintentá en unos segundos." },
      { status: 500 }
    );
  }
}
