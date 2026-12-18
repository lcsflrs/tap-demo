/** Payload inbound `inventory.failed`. */
export type InventoryFailedPayload = {
  reservationId: string;
  orderId: string;
  reason: string;
  failedAt: string;
  /** Campos opcionais da US-29 (ADR-014); a saga lê só `reason`. */
  code?: 'OUT_OF_STOCK' | 'SIMULATED';
  productId?: string;
  requested?: number;
  available?: number;
};
