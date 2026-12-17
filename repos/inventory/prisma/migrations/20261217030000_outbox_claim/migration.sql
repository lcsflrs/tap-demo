-- US-13: claim atômico da outbox entre réplicas.
-- CLAIMED marca a linha reservada por uma instância (claimedBy) desde claimedAt;
-- o reaper devolve a PENDING o claim mais velho que OUTBOX_CLAIM_TIMEOUT_MS.

DO $$ BEGIN
  ALTER TYPE "inventory"."OutboxStatus" ADD VALUE 'CLAIMED';
EXCEPTION WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "inventory"."MessageOutbox"
  ADD COLUMN IF NOT EXISTS "claimedBy" TEXT,
  ADD COLUMN IF NOT EXISTS "claimedAt" TIMESTAMP(3);

CREATE INDEX IF NOT EXISTS "MessageOutbox_status_claimedAt_idx"
  ON "inventory"."MessageOutbox"("status", "claimedAt");

-- O claim procura CLAIMED do mesmo fluxo (NOT EXISTS) a cada linha candidata.
CREATE INDEX IF NOT EXISTS "MessageOutbox_correlationId_status_idx"
  ON "inventory"."MessageOutbox"("correlationId", "status");
