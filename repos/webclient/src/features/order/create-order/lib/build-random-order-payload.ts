import type { OrderFormPayload, OrderItemForm } from "@/entities/order/model/types";
import { DEMO_OFFER, DEMO_SHOP_ID } from "./demo-offer";

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

/** Pedido aleatório com produtos da oferta demo da loja 1 (US-22). */
export function buildRandomOrderPayload(): OrderFormPayload {
  const installments = [1, 2, 3][randInt(0, 2)] as 1 | 2 | 3;
  const itemCount = randInt(1, 3);
  const pool = [...DEMO_OFFER];

  const items: OrderItemForm[] = [];
  for (let i = 0; i < itemCount; i++) {
    const [product] = pool.splice(randInt(0, pool.length - 1), 1);
    items.push({
      shopProduct: {
        id: product.id,
        name: product.name,
        shopId: DEMO_SHOP_ID,
        priceInCents: product.priceInCents,
      },
      quantity: randInt(1, 5),
      productPriceInCents: product.priceInCents,
    });
  }

  return {
    shopId: DEMO_SHOP_ID,
    items,
    installments,
  };
}
