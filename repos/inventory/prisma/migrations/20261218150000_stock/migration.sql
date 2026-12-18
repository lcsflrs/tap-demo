-- US-29 (ADR-014): saldo por (loja, produto). A reserva trava as linhas com
-- FOR UPDATE em ordem de productId; os CHECKs garantem 0 <= reserved <= onHand.
-- Sem dados: o seed demo cria o estoque (`bun run db:seed`).

CREATE TABLE "inventory"."StockItem" (
    "shopId" INTEGER NOT NULL,
    "productId" TEXT NOT NULL,
    "onHand" INTEGER NOT NULL DEFAULT 0,
    "reserved" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "StockItem_pkey" PRIMARY KEY ("shopId","productId"),
    CONSTRAINT "StockItem_reserved_non_negative" CHECK ("reserved" >= 0),
    CONSTRAINT "StockItem_onHand_covers_reserved" CHECK ("onHand" >= "reserved")
);

ALTER TABLE "inventory"."StockItem"
  ADD CONSTRAINT "StockItem_shopId_productId_fkey" FOREIGN KEY ("shopId", "productId")
  REFERENCES "inventory"."ShopOffer"("shopId", "productId") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Reservas antigas ficam com shopId nulo e só mudam de status.
ALTER TABLE "inventory"."InventoryReservation" ADD COLUMN "shopId" INTEGER;

-- O event store passa a guardar também os eventos do StockItem.
ALTER TABLE "inventory"."InventoryDomainEvent"
  DROP CONSTRAINT "InventoryDomainEvent_aggregateId_fkey";
