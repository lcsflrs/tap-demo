import { createHash } from 'node:crypto';
import { Id } from '@tap/kernel/domain';

/** Namespace UUID fixo dos pagamentos do Tap (não muda: mudaria os ids). */
const PAYMENT_NAMESPACE = 'a3f1c2d4-6b7e-4f80-9a1b-2c3d4e5f6a7b';

/**
 * Chave de idempotência do pagamento de um pedido. Derivada do pedido, não do
 * `eventId`: só existe um pagamento por pedido (`Payment.orderId` é único), e
 * um segundo `order.payment-requested` do mesmo pedido, com outro `eventId`,
 * não pode virar outra cobrança. Se um dia houver nova tentativa de pagamento
 * para o mesmo pedido, a chave ganha um sufixo de tentativa.
 */
export function paymentIdempotencyKey(orderId: Id): string {
  return `order-payment:${orderId.toJSON()}`;
}

/** UUID v5 (RFC 4122, SHA-1) da chave: retries produzem o mesmo agregado. */
export function deterministicPaymentId(idempotencyKey: string): Id {
  const namespace = Buffer.from(PAYMENT_NAMESPACE.replace(/-/g, ''), 'hex');
  const hash = createHash('sha1')
    .update(namespace)
    .update(idempotencyKey, 'utf8')
    .digest();
  const bytes = hash.subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return new Id(
    `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`,
  );
}
