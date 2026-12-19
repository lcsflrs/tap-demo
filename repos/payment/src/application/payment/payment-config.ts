import { DEFAULT_PAYMENT_MAX_REQUEST_AGE_MS } from 'src/domain/model/payment-route';

/** Idade máxima do `order.payment-requested` com método (ADR-017). */
export function paymentMaxRequestAgeMs(
  raw: string | undefined = process.env.PAYMENT_MAX_REQUEST_AGE_MS,
): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0
    ? parsed
    : DEFAULT_PAYMENT_MAX_REQUEST_AGE_MS;
}
