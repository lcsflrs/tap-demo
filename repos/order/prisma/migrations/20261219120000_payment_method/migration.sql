-- US-32 (ADR-017): método de pagamento escolhido na ficha e herdado pelo pedido.

-- CreateEnum
CREATE TYPE "orders"."PaymentMethod" AS ENUM ('BALANCE', 'CARD');

-- AlterTable
ALTER TABLE "orders"."Ficha" ADD COLUMN     "cardId" TEXT,
ADD COLUMN     "paymentMethod" "orders"."PaymentMethod";

-- AlterTable
ALTER TABLE "orders"."Order" ADD COLUMN     "cardId" TEXT,
ADD COLUMN     "paymentMethod" "orders"."PaymentMethod";
