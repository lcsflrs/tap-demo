import { afterEach, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import { OrderSagaStep } from 'src/domain/model/order-saga-step.enum';
import { OrderStatus } from 'src/domain/model/order-status.enum';
import { SagaTransitionMonitor } from './saga-transition-monitor';

const ctx = (eventType: string) => ({
  eventType,
  orderId: 'o-1',
  correlationId: 'c-1',
});

describe('SagaTransitionMonitor', () => {
  afterEach(() => jest.restoreAllMocks());

  it('conta por eventType:reason e devolve cópia no snapshot', () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const monitor = new SagaTransitionMonitor();
    const terminal = {
      applied: false as const,
      reason: 'TERMINAL' as const,
      sagaStep: OrderSagaStep.DONE,
      status: OrderStatus.COMPLETED,
    };
    monitor.ignored(terminal, ctx('inventory.reserved'));
    monitor.ignored(terminal, ctx('inventory.reserved'));
    monitor.ignored(
      {
        ...terminal,
        reason: 'UNEXPECTED_STEP',
        status: OrderStatus.PROCESSING,
      },
      ctx('payment.failed'),
    );

    const snap = monitor.snapshot();
    expect(snap).toEqual({
      'inventory.reserved:TERMINAL': 2,
      'payment.failed:UNEXPECTED_STEP': 1,
    });
    snap['inventory.reserved:TERMINAL'] = 99;
    expect(monitor.snapshot()['inventory.reserved:TERMINAL']).toBe(2);
  });

  it('TERMINAL_FAILED só é warn para payment.approved', () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const monitor = new SagaTransitionMonitor();
    const failed = {
      applied: false as const,
      reason: 'TERMINAL_FAILED' as const,
      sagaStep: OrderSagaStep.DONE,
      status: OrderStatus.FAILED,
    };
    monitor.ignored(failed, ctx('inventory.released'));
    expect(warn).not.toHaveBeenCalled();
    monitor.ignored(failed, ctx('payment.approved'));
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('payment.failed em AWAITING_RELEASE (watchdog já compensou) não é warn', () => {
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    const monitor = new SagaTransitionMonitor();
    const unexpected = {
      applied: false as const,
      reason: 'UNEXPECTED_STEP' as const,
      sagaStep: OrderSagaStep.AWAITING_RELEASE,
      status: OrderStatus.PROCESSING,
    };
    monitor.ignored(unexpected, ctx('payment.failed'));
    expect(warn).not.toHaveBeenCalled();
    monitor.ignored(unexpected, ctx('payment.approved'));
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('eventId=-');
  });
});
