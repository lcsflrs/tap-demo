-- CreateTable
CREATE TABLE "Seller" (
    "id" TEXT NOT NULL,
    "taxpayerId" TEXT NOT NULL,
    "providerScope" TEXT NOT NULL,
    "providerSellerId" TEXT,
    "creationStartedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Seller_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SellerRegistrationRequest" (
    "idempotencyKey" TEXT NOT NULL,
    "requestHash" TEXT NOT NULL,
    "sellerId" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "confirmedAt" TIMESTAMP(3),

    CONSTRAINT "SellerRegistrationRequest_pkey" PRIMARY KEY ("idempotencyKey")
);

-- CreateIndex
CREATE UNIQUE INDEX "Seller_taxpayerId_key" ON "Seller"("taxpayerId");

-- CreateIndex
CREATE UNIQUE INDEX "Seller_providerSellerId_key" ON "Seller"("providerSellerId");

-- CreateIndex
CREATE INDEX "SellerRegistrationRequest_sellerId_requestHash_idx" ON "SellerRegistrationRequest"("sellerId", "requestHash");

-- AddForeignKey
ALTER TABLE "SellerRegistrationRequest" ADD CONSTRAINT "SellerRegistrationRequest_sellerId_fkey" FOREIGN KEY ("sellerId") REFERENCES "Seller"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
