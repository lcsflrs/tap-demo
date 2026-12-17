import { describe, expect, it, jest } from 'bun:test';
import { OrderConcurrencyError } from 'src/domain/repositories/order.repository';
import { createTestOrder } from '../../../test/fixtures/order.fixture';
import { OrderPrismaRepository } from './order-prisma.repository';

function repoWith(updateManyCount: number) {
  const updateMany = jest.fn(async () => ({ count: updateManyCount }));
  const txHost = { tx: { order: { updateMany } } };
  return { repo: new OrderPrismaRepository(txHost as any), updateMany };
}

describe('OrderPrismaRepository.update — concorrência otimista', () => {
  it('grava condicionado à versão lida e incrementa a versão', async () => {
    const { repo, updateMany } = repoWith(1);
    const order = createTestOrder();
    order.markPersisted(3);

    await repo.update(order);

    const args = (updateMany.mock.calls[0] as any[])[0];
    expect(args.where).toEqual({ id: order.id.toJSON(), version: 3 });
    expect(args.data.version).toEqual({ increment: 1 });
    expect(order.version).toBe(4);
  });

  it('lança OrderConcurrencyError quando outra escrita mudou a versão', async () => {
    const { repo } = repoWith(0);
    const order = createTestOrder();
    order.markPersisted(3);

    await expect(repo.update(order)).rejects.toBeInstanceOf(
      OrderConcurrencyError,
    );
    expect(order.version).toBe(3);
  });
});

describe('OrderPrismaRepository.findSagaTimeoutCandidates', () => {
  function repoWithRows(rows: unknown[]) {
    const findMany = jest.fn(async () => rows);
    const repo = new OrderPrismaRepository({
      tx: { order: { findMany } },
    } as any);
    return { repo, findMany };
  }

  it('busca pedidos vencidos sem confirmação escalada nem outbox pendente', async () => {
    const { repo, findMany } = repoWithRows([]);
    const cutoff = new Date('2026-01-01T00:00:00Z');

    await repo.findSagaTimeoutCandidates(cutoff, 25, 3);

    const args = (findMany.mock.calls[0] as any[])[0];
    expect(args.where).toEqual({
      status: 'PROCESSING',
      sagaStep: { not: 'DONE' },
      sagaStepChangedAt: { lt: cutoff },
      NOT: [
        { sagaStep: 'AWAITING_CONFIRM', sagaStepTimeouts: { gt: 3 } },
        {
          domainEvents: {
            some: {
              outboxMessages: {
                some: { status: { in: ['PENDING', 'CLAIMED'] } },
              },
            },
          },
        },
      ],
    });
    expect(args.orderBy).toEqual({ sagaStepChangedAt: 'asc' });
    expect(args.take).toBe(25);
  });

  it('usa o correlationId do pedido e, se nulo, o da outbox', async () => {
    const { repo } = repoWithRows([
      { id: 'o-1', correlationId: 'c-1', domainEvents: [] },
      {
        id: 'o-2',
        correlationId: null,
        domainEvents: [{ outboxMessages: [{ correlationId: 'c-old' }] }],
      },
      { id: 'o-3', correlationId: null, domainEvents: [] },
    ]);

    const result = await repo.findSagaTimeoutCandidates(new Date(), 10, 3);

    expect(result).toEqual([
      { orderId: 'o-1', correlationId: 'c-1' },
      { orderId: 'o-2', correlationId: 'c-old' },
      { orderId: 'o-3', correlationId: null },
    ]);
  });
});
