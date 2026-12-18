import { BadRequestException, Logger } from '@nestjs/common';
import type { CreateOrderInput } from './dto/create-order.input';
import type { CatalogOffer } from './ports/product-catalog';

/** Linha do pedido como o cliente a pede: só produto e quantidade (US-22). */
export type OrderLine = { productId: string; quantity: number };

/** Linha com nome e preço do catálogo, congelados no `OrderItem`. */
export type PricedOrderLine = OrderLine & {
  name: string;
  unitPriceInCents: number;
};

export type OrderLimits = { maxItems: number; maxItemQuantity: number };

const INT32_MAX = 2_147_483_647;
/**
 * Teto de ids por consulta do catálogo do inventory: espelha MAX_PRODUCT_IDS
 * em repos/inventory/.../shop-offers.handler.ts. Mude os dois juntos.
 */
const CATALOG_MAX_PRODUCT_IDS = 200;
const logger = new Logger('OrderLimits');

function positiveIntEnv(
  env: NodeJS.ProcessEnv,
  key: string,
  fallback: number,
): number {
  const raw = env[key];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    logger.warn(`${key}="${raw}" inválido; usando ${fallback}`);
    return fallback;
  }
  return value;
}

/** Tetos do pedido; valor inválido na env cai no default com aviso. */
export function orderLimits(env: NodeJS.ProcessEnv = process.env): OrderLimits {
  let maxItems = positiveIntEnv(env, 'ORDER_MAX_ITEMS', 50);
  if (maxItems > CATALOG_MAX_PRODUCT_IDS) {
    // Acima disso o inventory recusaria a consulta e o pedido daria 503 sempre.
    logger.warn(
      `ORDER_MAX_ITEMS=${maxItems} acima do teto do catálogo; usando ${CATALOG_MAX_PRODUCT_IDS}`,
    );
    maxItems = CATALOG_MAX_PRODUCT_IDS;
  }
  return {
    maxItems,
    maxItemQuantity: positiveIntEnv(env, 'ORDER_MAX_ITEM_QUANTITY', 99),
  };
}

/**
 * Normaliza e valida os itens antes de consultar o catálogo. `productId`
 * vence; o `shopProduct.id` legado é só fallback. Nome e preço enviados pelo
 * cliente são ignorados.
 */
export function normalizeOrderLines(
  items: CreateOrderInput['items'],
  limits: OrderLimits,
): OrderLine[] {
  const list = items ?? [];
  if (list.length === 0) {
    throw new BadRequestException('items must not be empty');
  }
  if (list.length > limits.maxItems) {
    throw new BadRequestException(`at most ${limits.maxItems} items per order`);
  }
  const seen = new Set<string>();
  return list.map((item) => {
    const productId = (
      item.productId?.trim() ||
      item.shopProduct?.id?.trim() ||
      ''
    ).trim();
    if (!productId) {
      throw new BadRequestException('each item needs a productId');
    }
    if (seen.has(productId)) {
      throw new BadRequestException(
        `product ${productId} appears more than once`,
      );
    }
    seen.add(productId);
    const quantity = item.quantity;
    if (
      !Number.isInteger(quantity) ||
      quantity <= 0 ||
      quantity > limits.maxItemQuantity
    ) {
      throw new BadRequestException(
        `each item quantity must be an integer from 1 to ${limits.maxItemQuantity}`,
      );
    }
    return { productId, quantity };
  });
}

/** Aplica nome e preço do catálogo; produto sem oferta ativa recusa o pedido. */
export function priceOrderLines(
  shopId: number,
  lines: OrderLine[],
  offers: CatalogOffer[],
): PricedOrderLine[] {
  const byId = new Map(offers.map((offer) => [offer.productId, offer]));
  let total = 0;
  const priced = lines.map((line) => {
    const offer = byId.get(line.productId);
    if (!offer) {
      throw new BadRequestException(
        `product ${line.productId} is not offered by shop ${shopId}`,
      );
    }
    if (!offer.active) {
      throw new BadRequestException(
        `product ${line.productId} is not available in shop ${shopId}`,
      );
    }
    if (!Number.isInteger(offer.priceInCents) || offer.priceInCents <= 0) {
      throw new BadRequestException(
        `product ${line.productId} has no valid price`,
      );
    }
    total += offer.priceInCents * line.quantity;
    return { ...line, name: offer.name, unitPriceInCents: offer.priceInCents };
  });
  if (total > INT32_MAX) {
    throw new BadRequestException('order total is too large');
  }
  return priced;
}
