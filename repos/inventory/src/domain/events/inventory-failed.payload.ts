/** Payload canônico do evento `inventory.failed`. */
export type InventoryFailedPayload = {
  reservationId: string;
  orderId: string;
  reason: string;
  failedAt: string;
  /** Campos opcionais da US-29 (aditivos, versão 1). */
  code?: 'OUT_OF_STOCK' | 'SIMULATED';
  productId?: string;
  requested?: number;
  available?: number;
};
