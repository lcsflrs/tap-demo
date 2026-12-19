-- US-32 (ADR-017): saldo da wallet, extrato e método do pagamento.

-- CreateEnum
CREATE TYPE "WalletLedgerKind" AS ENUM ('DEBIT', 'CREDIT');

-- AlterTable
ALTER TABLE "CustomerWallet" ADD COLUMN     "balanceInCents" INTEGER NOT NULL DEFAULT 0;

-- O WalletLedger debita com guarda de saldo; a constraint é a rede de segurança.
ALTER TABLE "CustomerWallet" ADD CONSTRAINT "CustomerWallet_balance_non_negative" CHECK ("balanceInCents" >= 0);

-- AlterTable
ALTER TABLE "Payment" ADD COLUMN     "method" "DefaultPaymentMethod";

-- CreateTable
CREATE TABLE "WalletLedgerEntry" (
    "id" TEXT NOT NULL,
    "walletId" TEXT NOT NULL,
    "kind" "WalletLedgerKind" NOT NULL,
    "amountInCents" INTEGER NOT NULL,
    "orderId" TEXT,
    "reason" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "WalletLedgerEntry_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "WalletLedgerEntry_amount_positive" CHECK ("amountInCents" > 0)
);

-- CreateIndex
CREATE INDEX "WalletLedgerEntry_walletId_createdAt_idx" ON "WalletLedgerEntry"("walletId", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "WalletLedgerEntry_orderId_kind_key" ON "WalletLedgerEntry"("orderId", "kind");

-- AddForeignKey
ALTER TABLE "WalletLedgerEntry" ADD CONSTRAINT "WalletLedgerEntry_walletId_fkey" FOREIGN KEY ("walletId") REFERENCES "CustomerWallet"("id") ON DELETE CASCADE ON UPDATE CASCADE;
