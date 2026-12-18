/** Formas reais dos payloads (repos/<serviço>/src/domain/events/*.payload.ts). */
export const ORDER_ID = 'ord-a';

export const orderCreated = {
  orderId: ORDER_ID,
  customerId: 7,
  shopId: 3,
  installments: 1,
  status: 'PENDING',
  items: [
    {
      shopProduct: { id: 'p1', name: 'Cerveja', shopId: 3, priceInCents: 1200 },
      quantity: 2,
      productPriceInCents: 1200,
    },
  ],
  totalInCents: 2400,
  createdAt: '2026-12-18T10:00:00.000Z',
};

/** `order.payment-requested` e demais comandos: SagaCommandPayload. */
export const paymentRequested = { ...orderCreated, status: 'PAYMENT_PENDING' };

export const paymentFailed = {
  paymentId: 'pay-1',
  orderId: ORDER_ID,
  reason: 'card 4111 declined: insufficient funds',
  failedAt: '2026-12-18T10:00:01.000Z',
};

export const inventoryReserved = {
  reservationId: 'res-1',
  orderId: ORDER_ID,
  items: [{ productId: 'p1', productName: 'Cerveja', quantity: 2 }],
  reservedAt: '2026-12-18T10:00:02.000Z',
};

export const orderFailed = {
  orderId: ORDER_ID,
  status: 'FAILED',
  failureReason: 'payment declined: card 4111',
  failurePhase: 'PAYMENT',
  totalInCents: 2400,
  failedAt: '2026-12-18T10:00:03.000Z',
};

export const partnerEvent = {
  operationId: 'op-1',
  partnerId: 'pt-1',
  sellerId: 's-1',
  selectedAt: '2026-12-18T10:00:00.000Z',
};
