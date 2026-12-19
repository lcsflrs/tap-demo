-- US-30b (ADR-016): ficha do checkout; a leitura no balcão cria o Order.

-- CreateTable
CREATE TABLE "orders"."Ficha" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "shopId" INTEGER NOT NULL,
    "installments" INTEGER NOT NULL DEFAULT 1,
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "totalInCents" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "redeemedAt" TIMESTAMP(3),
    "redeemedBy" TEXT,
    "orderId" TEXT,

    CONSTRAINT "Ficha_pkey" PRIMARY KEY ("id"),
    -- Lida = os três campos juntos; nunca metade.
    CONSTRAINT "Ficha_redeemed_all_or_none" CHECK (
        ("redeemedAt" IS NULL AND "redeemedBy" IS NULL AND "orderId" IS NULL)
        OR ("redeemedAt" IS NOT NULL AND "redeemedBy" IS NOT NULL AND "orderId" IS NOT NULL)
    )
);

-- CreateTable
CREATE TABLE "orders"."FichaItem" (
    "id" TEXT NOT NULL,
    "fichaId" TEXT NOT NULL,
    "productId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceInCents" INTEGER NOT NULL,

    CONSTRAINT "FichaItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Ficha_code_key" ON "orders"."Ficha"("code");

-- CreateIndex
CREATE UNIQUE INDEX "Ficha_orderId_key" ON "orders"."Ficha"("orderId");

-- CreateIndex
CREATE INDEX "Ficha_customerId_createdAt_idx" ON "orders"."Ficha"("customerId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "Ficha_customerId_idempotencyKey_key" ON "orders"."Ficha"("customerId", "idempotencyKey");

-- CreateIndex
CREATE INDEX "FichaItem_fichaId_idx" ON "orders"."FichaItem"("fichaId");

-- AddForeignKey
ALTER TABLE "orders"."Ficha" ADD CONSTRAINT "Ficha_orderId_fkey" FOREIGN KEY ("orderId") REFERENCES "orders"."Order"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders"."FichaItem" ADD CONSTRAINT "FichaItem_fichaId_fkey" FOREIGN KEY ("fichaId") REFERENCES "orders"."Ficha"("id") ON DELETE CASCADE ON UPDATE CASCADE;
