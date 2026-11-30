-- Integridad financiera: claves de repetición, anulación de órdenes y nuevas acciones de auditoría.
-- Solo agrega estructura: no modifica, completa ni borra filas existentes.

-- Una operación enviada dos veces con la misma clave se ejecuta una sola vez (la clave es única por taller)
CREATE TABLE "idempotency_keys" (
    "id" TEXT NOT NULL,
    "tallerId" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "status" INTEGER NOT NULL DEFAULT 0,
    "response" TEXT NOT NULL DEFAULT '',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "idempotency_keys_tallerId_key_key" ON "idempotency_keys"("tallerId", "key");

ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_tallerId_fkey" FOREIGN KEY ("tallerId") REFERENCES "tallers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Orden anulada: se conserva con su motivo; deja de contar como deuda y no admite cambios
ALTER TABLE "work_orders" ADD COLUMN "anuladaAt" TIMESTAMP(3);
ALTER TABLE "work_orders" ADD COLUMN "anuladaMotivo" TEXT;
ALTER TABLE "work_orders" ADD CONSTRAINT "work_orders_anulacion_check" CHECK (("anuladaAt" IS NULL) = ("anuladaMotivo" IS NULL));

ALTER TYPE "AuditAction" ADD VALUE 'WORK_ORDER_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'WORK_ORDER_CANCELLED';
ALTER TYPE "AuditAction" ADD VALUE 'QUOTE_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'COST_CREATED';
ALTER TYPE "AuditAction" ADD VALUE 'COST_UPDATED';
ALTER TYPE "AuditAction" ADD VALUE 'COST_DELETED';
ALTER TYPE "AuditAction" ADD VALUE 'SCHEDULE_DELETED';
