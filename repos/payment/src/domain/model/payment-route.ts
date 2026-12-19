/**
 * Caminho do pagamento a partir do `order.payment-requested` (ADR-017).
 * Puro: o handler decide o que fazer com cada resultado.
 *
 * - Sem método: o caminho do gateway de antes, sem ler a wallet.
 * - Com método: saldo ou cartão da wallet. Método malformado ou comando velho
 *   viram recusa (`payment.failed`), nunca exceção: uma exceção iria para o
 *   retry e para a DLQ, e o pedido ficaria esperando o watchdog.
 */
export type PaymentRoute =
  | { kind: 'GATEWAY' }
  | { kind: 'BALANCE'; customerId: number }
  | { kind: 'CARD'; customerId: number; cardId: string }
  | { kind: 'REJECT'; reason: string };

export type PaymentRequestDetails = {
  customerId?: unknown;
  paymentMethod?: unknown;
  cardId?: unknown;
  createdAt?: unknown;
};

export const INVALID_PAYMENT_METHOD = 'Invalid payment method';
export const STALE_PAYMENT_REQUEST = 'Stale payment request';

/**
 * Bem abaixo do SAGA_TIMEOUT_MS do order (10 min), com folga para outbox,
 * broker e a varredura do watchdog. Reduz, não elimina, a chance de cobrar um
 * pedido que o watchdog falhou: se o `payment.approved` atrasar depois do
 * commit (broker ou order fora), o débito fica sem pedido (ADR-017).
 */
export const DEFAULT_PAYMENT_MAX_REQUEST_AGE_MS = 5 * 60 * 1000;

const CARD_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

export function resolvePaymentRoute(
  details: PaymentRequestDetails | undefined,
  installments: number,
  now: Date,
  maxAgeMs: number,
): PaymentRoute {
  const method = details?.paymentMethod;
  if (method === undefined || method === null) return { kind: 'GATEWAY' };

  const customerId = details?.customerId;
  if (
    typeof customerId !== 'number' ||
    !Number.isSafeInteger(customerId) ||
    customerId <= 0
  ) {
    return { kind: 'REJECT', reason: INVALID_PAYMENT_METHOD };
  }

  const cardId = details?.cardId;
  let route: PaymentRoute;
  if (method === 'BALANCE') {
    if (cardId !== undefined && cardId !== null) {
      return { kind: 'REJECT', reason: INVALID_PAYMENT_METHOD };
    }
    if (installments !== 1) {
      return { kind: 'REJECT', reason: INVALID_PAYMENT_METHOD };
    }
    route = { kind: 'BALANCE', customerId };
  } else if (method === 'CARD') {
    if (typeof cardId !== 'string' || !CARD_ID_PATTERN.test(cardId)) {
      return { kind: 'REJECT', reason: INVALID_PAYMENT_METHOD };
    }
    route = { kind: 'CARD', customerId, cardId };
  } else {
    return { kind: 'REJECT', reason: INVALID_PAYMENT_METHOD };
  }

  const createdAt =
    typeof details?.createdAt === 'string' ? new Date(details.createdAt) : null;
  if (
    createdAt === null ||
    Number.isNaN(createdAt.getTime()) ||
    now.getTime() - createdAt.getTime() > maxAgeMs
  ) {
    return { kind: 'REJECT', reason: STALE_PAYMENT_REQUEST };
  }
  return route;
}
