import { describe, expect, it } from 'bun:test';
import { OrderMapper, type OrderPersistenceRow } from './order.mapper';

function row(
  overrides: Partial<OrderPersistenceRow> = {},
): OrderPersistenceRow {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    customerId: '00000000-0000-4000-8000-000000000002',
    shopId: 1,
    installments: 1,
    status: 'PROCESSING',
    sagaStep: 'AWAITING_PAYMENT',
    failureReason: null,
    failurePhase: null,
    idempotencyKey: null,
    requestHash: null,
    correlationId: null,
    version: 4,
    sagaStepChangedAt: new Date('2026-01-01T00:00:00Z'),
    sagaStepTimeouts: 2,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
    items: [
      {
        id: 'item-1',
        orderId: '00000000-0000-4000-8000-000000000001',
        productId: '00000000-0000-4000-8000-000000000003',
        productName: 'Cerveja',
        quantity: 1,
        unitPriceInCents: 1000,
      },
    ],
    ...overrides,
  } as OrderPersistenceRow;
}

describe('OrderMapper — relógio do watchdog', () => {
  it('carrega e grava de volta sagaStepChangedAt e sagaStepTimeouts sem trocar por now()', () => {
    const order = OrderMapper.toDomain(row());

    const data = OrderMapper.toUpdatePersistence(order);

    expect(order.sagaStepChangedAt).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(data.sagaStepChangedAt).toEqual(new Date('2026-01-01T00:00:00Z'));
    expect(data.sagaStepTimeouts).toBe(2);
  });
});
