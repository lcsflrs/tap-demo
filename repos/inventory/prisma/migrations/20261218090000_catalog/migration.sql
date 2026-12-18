-- US-22 (ADR-011): catálogo do inventory. Master global do produto e oferta
-- por loja com preço e disponibilidade. Sem dados: o seed demo é separado
-- (prisma/seed/demo-catalog.sql, `bun run db:seed`).

CREATE TABLE "inventory"."CatalogProduct" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatalogProduct_pkey" PRIMARY KEY ("id")
);

CREATE TABLE "inventory"."ShopOffer" (
    "shopId" INTEGER NOT NULL,
    "productId" TEXT NOT NULL,
    "priceInCents" INTEGER NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ShopOffer_pkey" PRIMARY KEY ("shopId","productId"),
    CONSTRAINT "ShopOffer_priceInCents_positive" CHECK ("priceInCents" > 0)
);

ALTER TABLE "inventory"."ShopOffer"
  ADD CONSTRAINT "ShopOffer_productId_fkey" FOREIGN KEY ("productId")
  REFERENCES "inventory"."CatalogProduct"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
