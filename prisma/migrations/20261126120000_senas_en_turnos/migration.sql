-- Señas de turnos: un pago puede nacer asociado a un turno, antes de que exista la orden.
-- Migración NO destructiva: relaja un NOT NULL y agrega una columna NULL, un índice, una clave foránea y un CHECK.
-- No modifica ni elimina filas (las existentes ya tienen workOrderId, así que cumplen el CHECK).

-- AlterTable
ALTER TABLE "payments" ALTER COLUMN "workOrderId" DROP NOT NULL,
ADD COLUMN     "scheduleId" TEXT;

-- Todo pago pertenece a una orden o a un turno
ALTER TABLE "payments" ADD CONSTRAINT "payments_orden_o_turno_check" CHECK ("workOrderId" IS NOT NULL OR "scheduleId" IS NOT NULL);

-- CreateIndex
CREATE INDEX "payments_scheduleId_idx" ON "payments"("scheduleId");

-- AddForeignKey
ALTER TABLE "payments" ADD CONSTRAINT "payments_scheduleId_fkey" FOREIGN KEY ("scheduleId") REFERENCES "schedules"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
