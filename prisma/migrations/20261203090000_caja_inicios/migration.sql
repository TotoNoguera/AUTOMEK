-- Punto de partida de Caja por taller (configuración independiente de los registros financieros).
-- Crea una tabla VACÍA. No agrega columnas ni modifica filas de ninguna tabla existente. Sin fila para un taller, su
-- Caja funciona exactamente igual: el punto de partida surge de sus cierres anteriores.
-- No hay pantalla ni API que escriba aquí: se carga con una herramienta de publicación, taller por taller.

CREATE TABLE "caja_inicios" (
    "tallerId" TEXT NOT NULL,
    "desde" TIMESTAMP(3) NOT NULL,
    "motivo" TEXT NOT NULL,
    "autorizadoPor" TEXT NOT NULL,
    "creadoAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "caja_inicios_pkey" PRIMARY KEY ("tallerId"),
    CONSTRAINT "caja_inicios_textos_check" CHECK (length(btrim("motivo")) >= 3 AND length(btrim("autorizadoPor")) >= 3)
);

ALTER TABLE "caja_inicios" ADD CONSTRAINT "caja_inicios_tallerId_fkey" FOREIGN KEY ("tallerId") REFERENCES "tallers"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- El inicio solo puede fijarse ANTES del primer cierre manual del taller, nunca en el futuro y no se edita.
-- Puede retirarse mientras no haya cierres manuales (vuelta atrás); después queda fijo, porque moverlo cambiaría qué
-- movimientos están pendientes.
CREATE FUNCTION "caja_inicios_guard"() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'CAJA_INICIO_PROTEGIDO: el punto de partida no se edita';
  END IF;

  IF TG_OP = 'INSERT' THEN
    -- Mismo bloqueo que un cierre: ninguno puede entrar mientras se fija el inicio
    PERFORM 1 FROM "tallers" WHERE "id" = NEW."tallerId" FOR NO KEY UPDATE;
    IF NEW."desde" > (now() AT TIME ZONE 'utc') THEN
      RAISE EXCEPTION 'CAJA_INICIO_PROTEGIDO: el punto de partida no puede estar en el futuro';
    END IF;
    IF EXISTS (SELECT 1 FROM "daily_closes" WHERE "tallerId" = NEW."tallerId" AND "numero" IS NOT NULL) THEN
      RAISE EXCEPTION 'CAJA_INICIO_PROTEGIDO: el taller ya tiene cierres nuevos';
    END IF;
    RETURN NEW;
  END IF;

  -- DELETE (al eliminar un taller completo su fila ya no existe: el borrado en cascada se permite)
  IF EXISTS (SELECT 1 FROM "tallers" WHERE "id" = OLD."tallerId")
     AND EXISTS (SELECT 1 FROM "daily_closes" WHERE "tallerId" = OLD."tallerId" AND "numero" IS NOT NULL) THEN
    RAISE EXCEPTION 'CAJA_INICIO_PROTEGIDO: no puede retirarse después del primer cierre nuevo';
  END IF;
  RETURN OLD;
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER "caja_inicios_guard_trg"
  BEFORE INSERT OR UPDATE OR DELETE ON "caja_inicios"
  FOR EACH ROW EXECUTE FUNCTION "caja_inicios_guard"();
