import { OwnerIndex } from './owner-index';

function asRecord(payload: unknown): Record<string, unknown> | null {
  return payload && typeof payload === 'object' && !Array.isArray(payload)
    ? (payload as Record<string, unknown>)
    : null;
}

function validCustomerId(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0
    ? value
    : null;
}

/**
 * Dono do evento (ADR-013): `payload.customerId`, senão o dono conhecido de
 * `payload.orderId`. Evento com os dois campos alimenta o índice. Precisa
 * rodar síncrono no handler do consumer, na ordem de chegada.
 */
export function resolveEventOwner(
  payload: unknown,
  index: OwnerIndex,
): number | null {
  const record = asRecord(payload);
  if (!record) return null;
  const orderId =
    typeof record.orderId === 'string' && record.orderId
      ? record.orderId
      : null;
  const customerId = validCustomerId(record.customerId);
  if (customerId !== null) {
    if (orderId) index.remember(orderId, customerId);
    return customerId;
  }
  return orderId ? index.ownerOf(orderId) : null;
}
