import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  setSystemTime,
} from 'bun:test';
import {
  BadRequestException,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import { Cents, Id } from '@tap/kernel/domain';
import { Ficha } from 'src/domain/model/ficha.aggregate';
import { OrderStatus } from 'src/domain/model/order-status.enum';
import {
  makeFichaRepo,
  makeOrderRepo,
  makePublisher,
} from '../ficha-test-fakes.spec';
import {
  CounterFichaHandler,
  CounterFichaQuery,
} from './counter-ficha.handler';

mock.module('@nestjs-cls/transactional', () => ({
  Transactional:
    () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
      descriptor,
}));

type RedeemModule = typeof import('../commands/redeem-ficha.handler');
const redeemModule =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../commands/redeem-ficha.handler') as RedeemModule;
const { RedeemFichaCommand, RedeemFichaHandler } = redeemModule;

const NOW = new Date('2026-12-19T12:00:00Z');

describe('CounterFichaHandler (US-30b, ADR-016)', () => {
  let fichas: ReturnType<typeof makeFichaRepo>;
  let orders: ReturnType<typeof makeOrderRepo>;
  let handler: CounterFichaHandler;
  let redeemer: InstanceType<typeof RedeemFichaHandler>;

  beforeEach(async () => {
    setSystemTime(NOW);
    fichas = makeFichaRepo();
    orders = makeOrderRepo();
    handler = new CounterFichaHandler(fichas as never, orders as never);
    redeemer = new RedeemFichaHandler(
      fichas as never,
      orders as never,
      makePublisher() as never,
    );
    const ficha = Ficha.create({
      id: new Id('33333333-3333-4333-8333-333333333333'),
      code: 'WXYZ6789',
      customerId: new Id('7'),
      shopId: new Id('1'),
      installments: 1,
      items: [
        {
          productId: new Id('brahma'),
          productName: 'Brahma',
          quantity: 3,
          unitPrice: Cents.create(550),
        },
      ],
      now: NOW,
      ttlMs: 3600_000,
    });
    await fichas.save(ficha, {
      idempotencyKey: 'k-00000003',
      requestHash: 'h',
    });
  });

  afterEach(() => setSystemTime());

  it('ficha ainda não lida responde FICHA_NOT_REDEEMED, sem criar pedido', async () => {
    const result = handler.execute(new CounterFichaQuery('wxyz-6789', 1));
    await expect(result).rejects.toThrow(PreconditionFailedException);
    await expect(result).rejects.toThrow('FICHA_NOT_REDEEMED');
    expect(orders.save).not.toHaveBeenCalled();
  });

  it('ficha lida devolve itens e o estado atual do pedido', async () => {
    const redeemed = await redeemer.execute(
      new RedeemFichaCommand('WXYZ6789', 1, 'op-1'),
    );
    const order = [...orders.byKey.values()][0].order;
    order.requestInventoryReservation();
    order.onInventoryFailed('Out of stock: Brahma');

    const view = await handler.execute(new CounterFichaQuery('wxyz6789', 1));
    expect(view.orderId).toBe(redeemed.orderId);
    expect(view.correlationId).toBe(redeemed.correlationId);
    expect(view.alreadyRedeemed).toBe(true);
    expect(view.items).toEqual([
      {
        productId: 'brahma',
        productName: 'Brahma',
        quantity: 3,
        unitPriceInCents: 550,
      },
    ]);
    expect(view.orderStatus).toBe(OrderStatus.FAILED);
    expect(view.failureReason).toBe('Out of stock: Brahma');
    expect(orders.save).toHaveBeenCalledTimes(1);
  });

  it('ficha não lida de outra loja responde FICHA_WRONG_SHOP, não o estado', async () => {
    await expect(
      handler.execute(new CounterFichaQuery('WXYZ6789', 2)),
    ).rejects.toThrow('FICHA_WRONG_SHOP');
  });

  it('outra loja, código inexistente e entrada inválida são recusados', async () => {
    await redeemer.execute(new RedeemFichaCommand('WXYZ6789', 1, 'op-1'));
    await expect(
      handler.execute(new CounterFichaQuery('WXYZ6789', 2)),
    ).rejects.toThrow('FICHA_WRONG_SHOP');
    await expect(
      handler.execute(new CounterFichaQuery('ZZZZ2222', 1)),
    ).rejects.toThrow(NotFoundException);
    await expect(
      handler.execute(new CounterFichaQuery('x', 1)),
    ).rejects.toThrow(BadRequestException);
    await expect(
      handler.execute(new CounterFichaQuery('WXYZ6789', 0)),
    ).rejects.toThrow(BadRequestException);
  });
});
