import { describe, expect, it } from 'bun:test';
import type { RedeemFichaResponse } from '@tap/contracts/order/v1';
import { OrderStatus } from '../../application/order/dto/order.model';
import { mapRedeemedFichaFromProto } from './ficha.grpc.mapper';

const BASE = {
  fichaId: 'f1',
  orderId: 'o1',
  correlationId: 'c1',
  totalInCents: 1100,
  alreadyRedeemed: true,
};

const map = (extra: Record<string, unknown>) =>
  mapRedeemedFichaFromProto({
    ...BASE,
    ...extra,
  } as never as RedeemFichaResponse);

describe('mapRedeemedFichaFromProto (US-30b)', () => {
  it('estado ausente ou UNSPECIFIED é erro de contrato, não valor errado', () => {
    expect(() => map({})).toThrow('unknown order status');
    expect(() => map({ orderStatus: 'ORDER_STATUS_UNSPECIFIED' })).toThrow(
      'unknown order status',
    );
  });

  it('fase UNSPECIFIED vira null; itens e motivo ausentes viram vazio e null', () => {
    const view = map({
      orderStatus: 'FAILED',
      failurePhase: 'ORDER_FAILURE_PHASE_UNSPECIFIED',
      failureReason: '',
    });
    expect(view.orderStatus).toBe(OrderStatus.FAILED);
    expect(view.failurePhase).toBeNull();
    expect(view.failureReason).toBeNull();
    expect(view.items).toEqual([]);
  });
});
