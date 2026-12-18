-- Catálogo de demonstração (US-22, ADR-011). Idempotente: `bun run db:seed`.
-- Loja 1 tem a oferta usada pelo webclient e pelo smoke; o produto
-- 'demo-loja-2' só é ofertado na loja 2 e 'demo-inativo' está inativo na
-- loja 1, para provar as recusas do createOrder.
-- Os ids aqui são espelhados em repos/webclient/src/features/order/create-order/lib/demo-offer.ts.
-- Estoque (US-29, ADR-014): 1000 unidades por oferta ativa; 'demo-estoque-baixo'
-- tem 3, para demonstrar a falta de saldo. Reexecutar não repõe estoque: use a
-- mutation adjustStock do inventory.

SET search_path TO inventory;

INSERT INTO "CatalogProduct" ("id", "name") VALUES
  ('demo-brahma-350', 'Brahma Duplo Malte 350 ml'),
  ('demo-budweiser-350', 'Budweiser 350 ml'),
  ('demo-heineken-330', 'Heineken Long Neck 330 ml'),
  ('demo-agua-500', 'Água sem gás 500 ml'),
  ('demo-energetico-473', 'Energético 473 ml'),
  ('demo-loja-2', 'Produto só da loja 2'),
  ('demo-inativo', 'Produto inativo'),
  ('demo-estoque-baixo', 'Produto com estoque baixo')
ON CONFLICT ("id") DO NOTHING;

INSERT INTO "ShopOffer" ("shopId", "productId", "priceInCents", "active", "updatedAt") VALUES
  (1, 'demo-brahma-350', 550, true, CURRENT_TIMESTAMP),
  (1, 'demo-budweiser-350', 600, true, CURRENT_TIMESTAMP),
  (1, 'demo-heineken-330', 900, true, CURRENT_TIMESTAMP),
  (1, 'demo-agua-500', 400, true, CURRENT_TIMESTAMP),
  (1, 'demo-energetico-473', 1200, true, CURRENT_TIMESTAMP),
  (1, 'demo-inativo', 1000, false, CURRENT_TIMESTAMP),
  (1, 'demo-estoque-baixo', 800, true, CURRENT_TIMESTAMP),
  (2, 'demo-loja-2', 700, true, CURRENT_TIMESTAMP)
ON CONFLICT ("shopId", "productId") DO NOTHING;

INSERT INTO "StockItem" ("shopId", "productId", "onHand", "reserved", "version", "updatedAt") VALUES
  (1, 'demo-brahma-350', 1000, 0, 0, CURRENT_TIMESTAMP),
  (1, 'demo-budweiser-350', 1000, 0, 0, CURRENT_TIMESTAMP),
  (1, 'demo-heineken-330', 1000, 0, 0, CURRENT_TIMESTAMP),
  (1, 'demo-agua-500', 1000, 0, 0, CURRENT_TIMESTAMP),
  (1, 'demo-energetico-473', 1000, 0, 0, CURRENT_TIMESTAMP),
  (1, 'demo-estoque-baixo', 3, 0, 0, CURRENT_TIMESTAMP),
  (2, 'demo-loja-2', 1000, 0, 0, CURRENT_TIMESTAMP)
ON CONFLICT ("shopId", "productId") DO NOTHING;
