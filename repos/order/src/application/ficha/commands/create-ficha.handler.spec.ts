import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
  mock,
  setSystemTime,
} from 'bun:test';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { FichaStatus } from 'src/domain/model/ficha-status.enum';
import { makeFichaRepo, makeOrderRepo } from '../ficha-test-fakes.spec';

mock.module('@nestjs-cls/transactional', () => ({
  Transactional:
    () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
      descriptor,
}));

type HandlerModule = typeof import('./create-ficha.handler');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const handlerModule = require('./create-ficha.handler') as HandlerModule;
const { CreateFichaCommand, CreateFichaHandler } = handlerModule;
type HashModule = typeof import('../../order/commands/create-order.handler');
const { hashCreateOrderRequest } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('../../order/commands/create-order.handler') as HashModule;

const NOW = new Date('2026-12-19T12:00:00Z');
const KEY = '0f8fad5b-d9cb-469f-a165-70867728950e';

function catalog() {
  return {
    offersFor: jest.fn(async () => [
      { productId: 'brahma', name: 'Brahma', priceInCents: 550, active: true },
      { productId: 'gelo', name: 'Gelo', priceInCents: 110, active: true },
    ]),
  };
}

function command(overrides: Record<string, unknown> = {}) {
  return new CreateFichaCommand({
    customerId: 7,
    shopId: 1,
    installments: 1,
    items: [
      { productId: 'brahma', quantity: 2 },
      { productId: 'gelo', quantity: 1 },
    ],
    idempotencyKey: KEY,
    ...overrides,
  });
}

describe('CreateFichaHandler (US-30b, ADR-016)', () => {
  let repo: ReturnType<typeof makeFichaRepo>;
  let cat: ReturnType<typeof catalog>;
  let codes: string[];
  let orders: ReturnType<typeof makeOrderRepo>;
  let handler: InstanceType<typeof CreateFichaHandler>;

  beforeEach(() => {
    setSystemTime(NOW);
    repo = makeFichaRepo();
    orders = makeOrderRepo();
    cat = catalog();
    codes = [
      'AAAA1111',
      'BBBB2222',
      'CCCC3333',
      'DDDD4444',
      'EEEE5555',
      'FFFF6666',
    ];
    handler = new CreateFichaHandler(
      repo as never,
      orders as never,
      cat as never,
      () => codes.shift() ?? 'ZZZZ9999',
    );
  });

  afterEach(() => setSystemTime());

  it('congela nome e preço do catálogo, vale 24 h e começa aguardando leitura', async () => {
    const view = await handler.execute(command());
    expect(view.code).toBe('AAAA1111');
    expect(view.totalInCents).toBe(1210);
    expect(view.status).toBe(FichaStatus.AWAITING_REDEEM);
    expect(view.expiresAt).toEqual(new Date(NOW.getTime() + 24 * 3600 * 1000));
    expect(view.items).toEqual([
      {
        productId: 'brahma',
        productName: 'Brahma',
        quantity: 2,
        unitPriceInCents: 550,
      },
      {
        productId: 'gelo',
        productName: 'Gelo',
        quantity: 1,
        unitPriceInCents: 110,
      },
    ]);
    expect(view.orderId).toBeNull();
  });

  it('mesma chave e mesmo carrinho devolvem a mesma ficha, sem consultar o catálogo de novo', async () => {
    const first = await handler.execute(command());
    const again = await handler.execute(
      command({
        items: [
          { productId: 'gelo', quantity: 1 },
          { productId: 'brahma', quantity: 2 },
        ],
      }),
    );
    expect(again.id).toBe(first.id);
    expect(cat.offersFor).toHaveBeenCalledTimes(1);
    expect(repo.rows.size).toBe(1);
  });

  it('o replay devolve a ficha como está, inclusive expirada', async () => {
    const first = await handler.execute(command());
    setSystemTime(new Date(NOW.getTime() + 25 * 3600 * 1000));
    const again = await handler.execute(command());
    expect(again.id).toBe(first.id);
    expect(again.status).toBe(FichaStatus.EXPIRED);
  });

  it('mesma chave com outro carrinho é recusada', async () => {
    await handler.execute(command());
    await expect(
      handler.execute(
        command({ items: [{ productId: 'brahma', quantity: 3 }] }),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('chave ausente ou inválida é recusada antes do catálogo', async () => {
    await expect(
      handler.execute(command({ idempotencyKey: '' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      handler.execute(command({ idempotencyKey: 'curta' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(cat.offersFor).not.toHaveBeenCalled();
  });

  it('colisão de código gera outro código e tenta de novo', async () => {
    await new CreateFichaHandler(
      repo as never,
      orders as never,
      cat as never,
      () => 'AAAA1111',
    ).execute(command({ idempotencyKey: 'outra-chave-0001' }));
    const view = await handler.execute(command());
    expect(view.code).toBe('BBBB2222');
  });

  it('desiste depois de 5 colisões seguidas', async () => {
    await new CreateFichaHandler(
      repo as never,
      orders as never,
      cat as never,
      () => 'AAAA1111',
    ).execute(command({ idempotencyKey: 'outra-chave-0001' }));
    const stuck = new CreateFichaHandler(
      repo as never,
      orders as never,
      cat as never,
      () => 'AAAA1111',
    );
    await expect(stuck.execute(command())).rejects.toThrow(
      'could not allocate',
    );
  });

  it('corrida com a mesma chave devolve a ficha vencedora', async () => {
    const winner = await handler.execute(command());
    repo.findByIdempotencyKey.mockImplementationOnce(async () => null);
    const view = await handler.execute(command());
    expect(view.id).toBe(winner.id);
  });

  it('o replay de ficha já lida traz o pedido e o correlationId', async () => {
    const first = await handler.execute(command());
    const row = repo.rows.get(first.id)!;
    row.json = {
      ...row.json,
      redeemedAt: new Date(),
      redeemedBy: 'op',
      orderId: 'o-1',
    };
    orders.byKey.set(`7:ficha:${first.id}`, {
      order: {} as never,
      correlationId: 'corr-1',
      requestHash: null,
    });
    const again = await handler.execute(command());
    expect(again.status).toBe(FichaStatus.REDEEMED);
    expect(again.orderId).toBe('o-1');
    expect(again.correlationId).toBe('corr-1');
  });
});

describe('CreateFichaHandler — método de pagamento (US-32, ADR-017)', () => {
  let repo: ReturnType<typeof makeFichaRepo>;
  let handler: InstanceType<typeof CreateFichaHandler>;

  beforeEach(() => {
    setSystemTime(NOW);
    repo = makeFichaRepo();
    handler = new CreateFichaHandler(
      repo as never,
      makeOrderRepo() as never,
      catalog() as never,
      () => 'AAAA1111',
    );
  });

  afterEach(() => setSystemTime());

  it('congela o cartão escolhido e o devolve na visão', async () => {
    const view = await handler.execute(
      command({ paymentMethod: 'CARD', cardId: 'card-1' }),
    );
    expect(view.paymentMethod).toBe('CARD');
    expect(view.cardId).toBe('card-1');
  });

  it('saldo só em 1 parcela e sem cartão', async () => {
    await expect(
      handler.execute(command({ paymentMethod: 'BALANCE', installments: 2 })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      handler.execute(command({ paymentMethod: 'BALANCE', cardId: 'card-1' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      handler.execute(command({ paymentMethod: 'CARD' })),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      handler.execute(command({ paymentMethod: 'PIX' })),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it('mesma chave com outro método é recusada', async () => {
    await handler.execute(command({ paymentMethod: 'BALANCE' }));
    await expect(
      handler.execute(command({ paymentMethod: 'CARD', cardId: 'card-1' })),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('sem método o hash é o de antes (replay de ficha antiga segue valendo)', async () => {
    const lines = [
      { productId: 'brahma', quantity: 2 },
      { productId: 'gelo', quantity: 1 },
    ];
    const input = { customerId: 7, shopId: 1, installments: 1, items: lines };
    const v2 = hashCreateOrderRequest(input as never, lines as never);
    expect(hashCreateOrderRequest(input as never, lines as never, null)).toBe(
      v2,
    );
    expect(
      hashCreateOrderRequest(input as never, lines as never, {
        paymentMethod: 'BALANCE',
        cardId: null,
      }),
    ).not.toBe(v2);
    await handler.execute(command({ paymentMethod: null, cardId: '' }));
    expect([...repo.rows.values()][0].hash).toBe(v2);
  });
});
