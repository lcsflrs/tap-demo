/**
 * Oferta de demonstração da loja 1, espelho de
 * repos/inventory/prisma/seed/demo-catalog.sql (`bun run db:seed`). O preço
 * aqui é só exibição: o backend cobra o do catálogo (US-22). Sai com a US-30,
 * quando o webclient ler o catálogo do backend.
 */
export const DEMO_SHOP_ID = 1;

export const DEMO_OFFER = [
  { id: "demo-brahma-350", name: "Brahma Duplo Malte 350 ml", priceInCents: 550 },
  { id: "demo-budweiser-350", name: "Budweiser 350 ml", priceInCents: 600 },
  { id: "demo-heineken-330", name: "Heineken Long Neck 330 ml", priceInCents: 900 },
  { id: "demo-agua-500", name: "Água sem gás 500 ml", priceInCents: 400 },
  { id: "demo-energetico-473", name: "Energético 473 ml", priceInCents: 1200 },
] as const;
