/**
 * Oferta de demonstração da loja 1, espelho de
 * repos/inventory/prisma/seed/demo-catalog.sql (`bun run db:seed`). O preço
 * aqui é só exibição: o backend cobra o do catálogo (US-22). Usada pela
 * página de laboratório (CadastrarPedidoPage); fica até a US-30b.
 */
export const DEMO_SHOP_ID = 1;

export const DEMO_OFFER = [
  { id: "demo-brahma-350", name: "Brahma Duplo Malte", priceInCents: 550 },
  { id: "demo-budweiser-350", name: "Budweiser", priceInCents: 600 },
  { id: "demo-heineken-330", name: "Heineken", priceInCents: 900 },
  { id: "demo-agua-500", name: "Água sem gás 500 ml", priceInCents: 400 },
  { id: "demo-energetico-473", name: "Energético 473 ml", priceInCents: 1200 },
] as const;
