-- CPF e telefone do cliente no auth (US-33a, ADR-018). A ordem importa:
-- colunas, backfill do status, índice único e só então o CHECK de formato.
ALTER TABLE "User" ADD COLUMN "document" TEXT;
ALTER TABLE "User" ADD COLUMN "phone" TEXT;

-- Quem não tem os dois dados completa o cadastro no próximo login. O status é
-- derivado dos dados no código; a coluna só acompanha (sem CHECK de READY).
UPDATE "User" SET "status" = 'PENDENT'
WHERE "document" IS NULL OR "phone" IS NULL;

-- Um CPF por conta; NULL não conflita.
CREATE UNIQUE INDEX "User_document_key" ON "User"("document");

-- Só os 11 dígitos. Não representável no schema.prisma.
ALTER TABLE "User" ADD CONSTRAINT "User_document_format"
  CHECK ("document" IS NULL OR "document" ~ '^[0-9]{11}$');
ALTER TABLE "User" ADD CONSTRAINT "User_phone_format"
  CHECK ("phone" IS NULL OR "phone" ~ '^[0-9]{11}$');
