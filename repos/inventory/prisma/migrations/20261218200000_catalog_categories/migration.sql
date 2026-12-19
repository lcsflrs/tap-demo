-- US-30a (ADR-015): categorias do catálogo e atributos do produto para o
-- catálogo da loja no webclient. Sem dados: o seed demo é separado
-- (prisma/seed/demo-catalog.sql, `bun run db:seed`). Apagar uma categoria
-- deixa os produtos sem categoria (ON DELETE SET NULL).

CREATE TABLE "inventory"."CatalogCategory" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "position" INTEGER NOT NULL,

    CONSTRAINT "CatalogCategory_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "inventory"."CatalogProduct"
  ADD COLUMN "categoryId" TEXT,
  ADD COLUMN "dosage" TEXT,
  ADD COLUMN "containerType" TEXT,
  ADD COLUMN "position" INTEGER NOT NULL DEFAULT 0;

CREATE INDEX "CatalogProduct_categoryId_idx" ON "inventory"."CatalogProduct"("categoryId");

ALTER TABLE "inventory"."CatalogProduct"
  ADD CONSTRAINT "CatalogProduct_categoryId_fkey" FOREIGN KEY ("categoryId")
  REFERENCES "inventory"."CatalogCategory"("id") ON DELETE SET NULL ON UPDATE CASCADE;
