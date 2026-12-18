/** Causa estruturada da falha de reserva, levada em `inventory.failed`. */
export type ReservationFailureCode = 'OUT_OF_STOCK' | 'SIMULATED';

export type ReservationFailure = {
  code: ReservationFailureCode;
  productId?: string;
  requested?: number;
  available?: number;
};
