import { beforeEach, describe, expect, it } from 'bun:test';
import { NotFoundException } from '@nestjs/common';
import { Cents, Id } from '@tap/kernel/domain';
import { Ficha } from 'src/domain/model/ficha.aggregate';
import { FichaStatus } from 'src/domain/model/ficha-status.enum';
import { makeFichaRepo, makeOrderRepo } from '../ficha-test-fakes.spec';
import { FichaByIdHandler, FichaByIdQuery } from './ficha-by-id.handler';

const ID = '22222222-2222-4222-8222-222222222222';

describe('FichaByIdHandler (US-30b)', () => {
  let fichas: ReturnType<typeof makeFichaRepo>;
  let orders: ReturnType<typeof makeOrderRepo>;
  let handler: FichaByIdHandler;

  beforeEach(async () => {
    fichas = makeFichaRepo();
    orders = makeOrderRepo();
    handler = new FichaByIdHandler(fichas as never, orders as never);
    const ficha = Ficha.create({
      id: new Id(ID),
      code: 'ABCD2345',
      customerId: new Id('7'),
      shopId: new Id('1'),
      installments: 1,
      items: [
        {
          productId: new Id('p'),
          productName: 'P',
          quantity: 1,
          unitPrice: Cents.create(100),
        },
      ],
      now: new Date(),
      ttlMs: 3600_000,
    });
    await fichas.save(ficha, {
      idempotencyKey: 'k-00000001',
      requestHash: 'h',
    });
  });

  it('o dono vê a ficha aguardando leitura', async () => {
    const view = await handler.execute(new FichaByIdQuery(ID, 7));
    expect(view.status).toBe(FichaStatus.AWAITING_REDEEM);
    expect(view.orderId).toBeNull();
    expect(view.correlationId).toBeNull();
  });

  it('ficha alheia, inexistente ou sem dono responde o mesmo NOT_FOUND', async () => {
    const generic = new NotFoundException('FICHA_NOT_FOUND');
    await expect(handler.execute(new FichaByIdQuery(ID, 8))).rejects.toThrow(
      generic,
    );
    await expect(
      handler.execute(new FichaByIdQuery('nao-existe', 7)),
    ).rejects.toThrow(generic);
    await expect(handler.execute(new FichaByIdQuery(ID, 0))).rejects.toThrow(
      generic,
    );
    await expect(handler.execute(new FichaByIdQuery(ID, -1))).rejects.toThrow(
      generic,
    );
    await expect(handler.execute(new FichaByIdQuery('', 7))).rejects.toThrow(
      generic,
    );
  });

  it('depois da leitura traz o pedido e o correlationId', async () => {
    const row = fichas.rows.get(ID)!;
    row.json = {
      ...row.json,
      redeemedAt: new Date(),
      redeemedBy: 'op',
      orderId: 'o-1',
    };
    orders.byKey.set(`7:ficha:${ID}`, {
      order: {} as never,
      correlationId: 'corr-1',
      requestHash: null,
    });
    const view = await handler.execute(new FichaByIdQuery(ID, 7));
    expect(view.status).toBe(FichaStatus.REDEEMED);
    expect(view.orderId).toBe('o-1');
    expect(view.correlationId).toBe('corr-1');
  });
});
