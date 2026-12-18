/**
 * Allowlist do payload no modo cliente (ADR-013). Chave fora da lista não
 * sai, inclusive as que forem criadas depois nos payloads.
 */
const CLIENT_PAYLOAD_KEYS: readonly string[] = [
  'orderId',
  'status',
  'totalInCents',
  'installments',
  'createdAt',
  'completedAt',
  'failedAt',
  'approvedAt',
  'reservedAt',
  'confirmedAt',
  'releasedAt',
  'timedOutAt',
  'failurePhase',
  'sagaStep',
];

type ClientItem = { name: string | null; quantity: number | null };

function clientItem(raw: unknown): ClientItem {
  const item =
    raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const shopProduct =
    item.shopProduct && typeof item.shopProduct === 'object'
      ? (item.shopProduct as Record<string, unknown>)
      : {};
  const name =
    typeof shopProduct.name === 'string'
      ? shopProduct.name
      : typeof item.productName === 'string'
        ? item.productName
        : null;
  const quantity = typeof item.quantity === 'number' ? item.quantity : null;
  return { name, quantity };
}

/** Objeto novo com só as chaves permitidas; nunca muta o original. */
export function toClientPayload(payload: unknown): Record<string, unknown> {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return {};
  }
  const source = payload as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const key of CLIENT_PAYLOAD_KEYS) {
    const value = source[key];
    if (
      value === null ||
      typeof value === 'string' ||
      typeof value === 'number' ||
      typeof value === 'boolean'
    ) {
      out[key] = value;
    }
  }
  if (Array.isArray(source.items)) {
    out.items = source.items.map(clientItem);
  }
  return out;
}
