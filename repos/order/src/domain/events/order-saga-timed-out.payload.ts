/** O que o watchdog fez ao expirar o passo da saga. */
export type OrderSagaTimeoutAction =
  | 'FAILED'
  | 'COMPENSATION_REQUESTED'
  | 'CONFIRMATION_REEMITTED'
  | 'RELEASE_REEMITTED'
  | 'ESCALATED';

/** Payload canônico do evento `order.saga-timed-out`. */
export type OrderSagaTimedOutPayload = {
  orderId: string;
  /** Passo da saga que expirou. */
  sagaStep: string;
  action: OrderSagaTimeoutAction;
  /** Timeouts tratados no passo, nas reemissões e na escalada; senão null. */
  attempt: number | null;
  timedOutAt: string;
};
