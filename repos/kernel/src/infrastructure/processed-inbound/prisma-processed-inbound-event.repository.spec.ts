import { afterEach, describe, expect, it, jest } from 'bun:test';
import { TransactionHost } from '@nestjs-cls/transactional';
import { PrismaProcessedInboundEventRepository } from './prisma-processed-inbound-event.repository';

function withTx(createMany: ReturnType<typeof jest.fn>) {
  jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
    tx: { processedInboundEvent: { createMany } },
  } as never);
}

describe('PrismaProcessedInboundEventRepository', () => {
  afterEach(() => jest.restoreAllMocks());

  it('marca o evento com ON CONFLICT DO NOTHING e devolve true quando inseriu', async () => {
    const createMany = jest.fn(async () => ({ count: 1 }));
    withTx(createMany);

    const isNew =
      await new PrismaProcessedInboundEventRepository().tryMarkProcessed(
        'evt-1',
        'order.payment-requested',
      );

    expect(isNew).toBe(true);
    expect(createMany).toHaveBeenCalledWith({
      data: [{ eventId: 'evt-1', eventType: 'order.payment-requested' }],
      skipDuplicates: true,
    });
  });

  it('devolve false na duplicata sem lançar, para não abortar a transação', async () => {
    withTx(jest.fn(async () => ({ count: 0 })));

    const isNew =
      await new PrismaProcessedInboundEventRepository().tryMarkProcessed(
        'evt-1',
        'order.payment-requested',
      );

    expect(isNew).toBe(false);
  });

  it('propaga outros erros do banco', async () => {
    withTx(
      jest.fn(async () => {
        throw new Error('connection reset');
      }),
    );

    await expect(
      new PrismaProcessedInboundEventRepository().tryMarkProcessed('e', 't'),
    ).rejects.toThrow('connection reset');
  });
});
