-- Caja: cierres manuales (varios por día, con movimientos asignados y posibilidad de deshacer el último).
-- NO modifica, completa ni borra ninguna fila existente: los cierres anteriores quedan con "numero" NULL y los
-- movimientos anteriores sin cierre asignado. El punto de partida de cada taller se calcula a partir de sus cierres
-- anteriores (lib/caja.ts: inicioPendiente).

-- Asignación explícita de cada movimiento a un cierre
ALTER TABLE "cash_movements" ADD COLUMN "closeId" TEXT;
ALTER TABLE "cash_movements" ADD CONSTRAINT "cash_movements_closeId_fkey" FOREIGN KEY ("closeId") REFERENCES "daily_closes"("id") ON DELETE NO ACTION ON UPDATE CASCADE;
CREATE INDEX "cash_movements_tallerId_closeId_idx" ON "cash_movements"("tallerId", "closeId");
CREATE INDEX "cash_movements_closeId_idx" ON "cash_movements"("closeId");

ALTER TABLE "daily_closes" ADD COLUMN "numero" INTEGER;
ALTER TABLE "daily_closes" ADD COLUMN "totalCorrecciones" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "daily_closes" ADD COLUMN "cantidadMovimientos" INTEGER;
ALTER TABLE "daily_closes" ADD COLUMN "detalle" JSONB;
ALTER TABLE "daily_closes" ADD COLUMN "cerradoPorId" TEXT;
ALTER TABLE "daily_closes" ADD COLUMN "anuladoAt" TIMESTAMP(3);
ALTER TABLE "daily_closes" ADD COLUMN "anuladoPorId" TEXT;
ALTER TABLE "daily_closes" ADD COLUMN "anuladoMotivo" TEXT;

-- Un cierre manual siempre tiene hora, cantidad, foto y autor; solo un cierre manual puede anularse, con motivo y autor
ALTER TABLE "daily_closes" ADD CONSTRAINT "daily_closes_manual_check" CHECK (
  "numero" IS NULL OR ("numero" > 0 AND "closedAt" IS NOT NULL AND "cantidadMovimientos" IS NOT NULL AND "detalle" IS NOT NULL AND "cerradoPorId" IS NOT NULL)
);
ALTER TABLE "daily_closes" ADD CONSTRAINT "daily_closes_anulacion_check" CHECK (
  ("anuladoAt" IS NULL AND "anuladoPorId" IS NULL AND "anuladoMotivo" IS NULL)
  OR ("numero" IS NOT NULL AND "anuladoAt" IS NOT NULL AND "anuladoPorId" IS NOT NULL AND "anuladoMotivo" IS NOT NULL)
);

-- Ya puede haber varios cierres por día. Los cierres anteriores conservan la regla de uno por fecha
DROP INDEX "daily_closes_tallerId_fecha_key";
CREATE UNIQUE INDEX "daily_closes_tallerId_fecha_anteriores_key" ON "daily_closes"("tallerId", "fecha") WHERE "numero" IS NULL;
CREATE INDEX "daily_closes_tallerId_fecha_idx" ON "daily_closes"("tallerId", "fecha");
CREATE UNIQUE INDEX "daily_closes_tallerId_numero_key" ON "daily_closes"("tallerId", "numero");

-- Un movimiento incluido en un cierre no cambia ni se borra. Se permite:
--  * asignarlo al cerrar (de pendiente a un cierre manual vigente del mismo taller);
--  * liberarlo al deshacer (solo si su cierre ya quedó marcado como anulado);
--  * vincularlo a una orden ("workOrderId"): ocurre al convertir en orden un turno que tenía seña.
CREATE FUNCTION "cash_movements_cierre_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW."closeId" IS NOT NULL THEN
      RAISE EXCEPTION 'CAJA_MOVIMIENTO_PROTEGIDO: un movimiento nuevo no puede nacer dentro de un cierre';
    END IF;
    RETURN NEW;
  END IF;

  IF TG_OP = 'DELETE' THEN
    -- Al eliminar un taller completo su fila ya no existe: el borrado en cascada se permite
    IF OLD."closeId" IS NOT NULL AND EXISTS (SELECT 1 FROM "tallers" WHERE "id" = OLD."tallerId") THEN
      RAISE EXCEPTION 'CAJA_MOVIMIENTO_PROTEGIDO: no se puede borrar un movimiento incluido en un cierre';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."closeId" IS NULL AND NEW."closeId" IS NULL THEN
    RETURN NEW;
  END IF;

  IF ROW(NEW."id", NEW."tallerId", NEW."tipo", NEW."categoria", NEW."monto", NEW."descripcion", NEW."paymentId", NEW."clientId", NEW."reversalOfId", NEW."motivo", NEW."fecha", NEW."createdAt")
     IS DISTINCT FROM
     ROW(OLD."id", OLD."tallerId", OLD."tipo", OLD."categoria", OLD."monto", OLD."descripcion", OLD."paymentId", OLD."clientId", OLD."reversalOfId", OLD."motivo", OLD."fecha", OLD."createdAt") THEN
    RAISE EXCEPTION 'CAJA_MOVIMIENTO_PROTEGIDO: no se puede modificar un movimiento incluido en un cierre';
  END IF;

  IF NEW."closeId" IS DISTINCT FROM OLD."closeId" THEN
    IF OLD."closeId" IS NULL THEN
      IF NOT EXISTS (SELECT 1 FROM "daily_closes" c WHERE c."id" = NEW."closeId" AND c."tallerId" = NEW."tallerId" AND c."numero" IS NOT NULL AND c."anuladoAt" IS NULL) THEN
        RAISE EXCEPTION 'CAJA_MOVIMIENTO_PROTEGIDO: solo se puede asignar a un cierre vigente del mismo taller';
      END IF;
    ELSIF NEW."closeId" IS NOT NULL OR NOT EXISTS (SELECT 1 FROM "daily_closes" c WHERE c."id" = OLD."closeId" AND c."anuladoAt" IS NOT NULL) THEN
      RAISE EXCEPTION 'CAJA_MOVIMIENTO_PROTEGIDO: un movimiento solo sale de un cierre cuando ese cierre se deshace';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "cash_movements_cierre_guard_trg"
  BEFORE INSERT OR UPDATE OR DELETE ON "cash_movements"
  FOR EACH ROW EXECUTE FUNCTION "cash_movements_cierre_guard"();

-- Un cierre manual es una foto: solo admite quedar anulado una vez; no se edita ni se borra
CREATE FUNCTION "daily_closes_manual_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD."numero" IS NOT NULL AND EXISTS (SELECT 1 FROM "tallers" WHERE "id" = OLD."tallerId") THEN
      RAISE EXCEPTION 'CAJA_CIERRE_PROTEGIDO: un cierre no se borra';
    END IF;
    RETURN OLD;
  END IF;

  IF OLD."numero" IS NULL THEN
    IF NEW."numero" IS NOT NULL THEN
      RAISE EXCEPTION 'CAJA_CIERRE_PROTEGIDO: un cierre anterior no se convierte en cierre manual';
    END IF;
    RETURN NEW;
  END IF;

  IF OLD."anuladoAt" IS NOT NULL
     OR NEW."anuladoAt" IS NULL
     OR ROW(NEW."id", NEW."tallerId", NEW."numero", NEW."fecha", NEW."fechaDesde", NEW."estado", NEW."saldoInicial", NEW."totalIngresos", NEW."totalEgresos", NEW."saldoFinal", NEW."totalCorrecciones", NEW."cantidadMovimientos", NEW."detalle", NEW."notas", NEW."closedAt", NEW."cerradoPorId", NEW."createdAt")
        IS DISTINCT FROM
        ROW(OLD."id", OLD."tallerId", OLD."numero", OLD."fecha", OLD."fechaDesde", OLD."estado", OLD."saldoInicial", OLD."totalIngresos", OLD."totalEgresos", OLD."saldoFinal", OLD."totalCorrecciones", OLD."cantidadMovimientos", OLD."detalle", OLD."notas", OLD."closedAt", OLD."cerradoPorId", OLD."createdAt") THEN
    RAISE EXCEPTION 'CAJA_CIERRE_PROTEGIDO: un cierre solo puede deshacerse, una única vez';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "daily_closes_manual_guard_trg"
  BEFORE UPDATE OR DELETE ON "daily_closes"
  FOR EACH ROW EXECUTE FUNCTION "daily_closes_manual_guard"();
