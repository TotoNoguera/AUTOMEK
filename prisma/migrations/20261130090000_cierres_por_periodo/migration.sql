-- Cierres de caja por período y modalidad de cierre por taller.
-- Solo agrega: no modifica ni completa filas existentes (los cierres anteriores quedan con "fechaDesde" NULL).

CREATE TYPE "ModalidadCierre" AS ENUM ('DIARIO', 'SEMANAL');

ALTER TABLE "tallers" ADD COLUMN "modalidadCierre" "ModalidadCierre" NOT NULL DEFAULT 'DIARIO';

ALTER TABLE "daily_closes" ADD COLUMN "fechaDesde" TIMESTAMP(3);

ALTER TABLE "daily_closes" ADD CONSTRAINT "daily_closes_periodo_check" CHECK ("fechaDesde" IS NULL OR "fechaDesde" <= "fecha");

ALTER TYPE "AuditAction" ADD VALUE 'CASH_CLOSE_MODE_CHANGED';
