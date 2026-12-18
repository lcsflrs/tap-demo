import { OrderSagaStep } from './order-saga-step.enum';
import { OrderStatus } from './order-status.enum';

/**
 * Por que uma transição da saga não mudou o pedido:
 * - `TERMINAL`: pedido concluído; evento tardio esperado;
 * - `TERMINAL_FAILED`: pedido falho; tardio, mas pode indicar efeito órfão
 *   (ex.: pagamento aprovado depois da falha);
 * - `UNEXPECTED_STEP`: pedido em andamento noutro passo; fora de ordem.
 */
export type SagaTransitionIgnoredReason =
  'TERMINAL' | 'TERMINAL_FAILED' | 'UNEXPECTED_STEP';

export type IgnoredSagaTransition = {
  applied: false;
  reason: SagaTransitionIgnoredReason;
  sagaStep: OrderSagaStep;
  status: OrderStatus;
};

export type SagaTransition = { applied: true } | IgnoredSagaTransition;

export const APPLIED: SagaTransition = Object.freeze({ applied: true });
