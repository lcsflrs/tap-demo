-- US-12: watchdog de timeout da saga.
-- sagaStepChangedAt marca quando o passo atual começou; sagaStepTimeouts conta
-- os timeouts já tratados nesse passo (reemissões e escalada).

ALTER TABLE orders."Order"
  ADD COLUMN IF NOT EXISTS "sagaStepChangedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "sagaStepTimeouts" INTEGER NOT NULL DEFAULT 0;

-- Backfill com "updatedAt", que o Prisma grava em UTC. CURRENT_TIMESTAMP numa
-- coluna sem fuso gravaria a hora local da sessão e adiantaria o timeout.
UPDATE orders."Order"
  SET "sagaStepChangedAt" = "updatedAt"
  WHERE "sagaStepChangedAt" IS NULL;

ALTER TABLE orders."Order"
  ALTER COLUMN "sagaStepChangedAt" SET DEFAULT CURRENT_TIMESTAMP,
  ALTER COLUMN "sagaStepChangedAt" SET NOT NULL;

CREATE INDEX IF NOT EXISTS "Order_status_sagaStepChangedAt_idx"
  ON orders."Order"("status", "sagaStepChangedAt");
