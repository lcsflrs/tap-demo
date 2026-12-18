/** Payload canônico do evento `inventory.stock-adjusted` (US-29). */
export type StockAdjustedPayload = {
  shopId: number;
  productId: string;
  delta: number;
  onHand: number;
  reserved: number;
  reason: string;
  adjustedBy: string;
  adjustedAt: string;
};
