import { Injectable, Logger } from '@nestjs/common';
import type {
  IgnoredSagaTransition,
  SagaTransition,
} from 'src/domain/model/saga-transition';
import {
  PAYMENT_APPROVED_ROUTING_KEY,
  PAYMENT_FAILED_ROUTING_KEY,
} from 'src/domain/events/routing-keys';
import { OrderSagaStep } from 'src/domain/model/order-saga-step.enum';

export type IgnoredTransitionContext = {
  eventType: string;
  orderId: string;
  correlationId: string;
  /** Evento de entrada: junta as linhas de uma mesma reentrega. */
  eventId?: string;
};

/**
 * Torna visíveis as transições que o agregado `Order` ignorou: log com nível
 * por motivo e contagem por `eventType:reason` (em memória; a US-17 expõe).
 */
@Injectable()
export class SagaTransitionMonitor {
  private readonly logger = new Logger(SagaTransitionMonitor.name);
  private readonly counts = new Map<string, number>();

  ignored(result: SagaTransition, ctx: IgnoredTransitionContext): void {
    if (result.applied) return;
    // Sem strictNullChecks o TS não estreita a união pelo `applied`.
    const transition = result as IgnoredSagaTransition;
    const key = `${ctx.eventType}:${transition.reason}`;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    const message =
      `Saga transition ignored (${transition.reason}): ` +
      `eventType=${ctx.eventType} orderId=${ctx.orderId} ` +
      `sagaStep=${transition.sagaStep} status=${transition.status} ` +
      `correlationId=${ctx.correlationId} eventId=${ctx.eventId ?? '-'}`;
    if (this.isAnomaly(transition, ctx.eventType)) {
      this.logger.warn(message);
    } else {
      this.logger.log(message);
    }
  }

  /** Contagem por `eventType:reason` desde o boot desta réplica (cópia). */
  snapshot(): Record<string, number> {
    return Object.fromEntries(this.counts);
  }

  private isAnomaly(
    transition: IgnoredSagaTransition,
    eventType: string,
  ): boolean {
    if (transition.reason === 'UNEXPECTED_STEP') {
      // Pagamento recusado depois de o watchdog já compensar: nada a fazer.
      return !(
        eventType === PAYMENT_FAILED_ROUTING_KEY &&
        transition.sagaStep === OrderSagaStep.AWAITING_RELEASE
      );
    }
    // Cobrança aprovada sobre pedido já falho: precisa de estorno manual.
    return (
      transition.reason === 'TERMINAL_FAILED' &&
      eventType === PAYMENT_APPROVED_ROUTING_KEY
    );
  }
}
