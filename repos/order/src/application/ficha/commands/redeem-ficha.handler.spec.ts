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
import { PaymentChoice, PaymentMethod } from 'src/domain/model/payment-choice';
import { OrderStatus } from 'src/domain/model/order-status.enum';
import {
  makeFichaRepo,
  makeOrderRepo,
  makePublisher,
} from '../ficha-test-fakes.spec';

mock.module('@nestjs-cls/transactional', () => ({
  Transactional:
    () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
      descriptor,
}));

type HandlerModule = typeof import('./redeem-ficha.handler');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const handlerModule = require('./redeem-ficha.handler') as HandlerModule;
const { RedeemFichaCommand, RedeemFichaHandler } = handlerModule;

const NOW = new Date('2026-12-19T12:00:00Z');
const DAY = 24 * 3600 * 1000;

async function seed(
  repo: ReturnType<typeof makeFichaRepo>,
  shopId = 1,
  payment: PaymentChoice | null = null,
) {
  const ficha = Ficha.create({
    payment,
    id: new Id('11111111-1111-4111-8111-111111111111'),
    code: 'ABCD2345',
    customerId: new Id('7'),
    shopId: new Id(String(shopId)),
    installments: 1,
    items: [
      {
        productId: new Id('brahma'),
        productName: 'Brahma',
        quantity: 2,
        unitPrice: Cents.create(550),
      },
    ],
    now: NOW,
    ttlMs: DAY,
  });
  await repo.save(ficha, { idempotencyKey: 'k-00000001', requestHash: 'h' });
  repo.save.mockClear();
  return ficha;
}

describe('RedeemFichaHandler (US-30b, ADR-016)', () => {
  let fichas: ReturnType<typeof makeFichaRepo>;
  let orders: ReturnType<typeof makeOrderRepo>;
  let publisher: ReturnType<typeof makePublisher>;
  let handler: InstanceType<typeof RedeemFichaHandler>;

  beforeEach(async () => {
    setSystemTime(NOW);
    fichas = makeFichaRepo();
    orders = makeOrderRepo();
    publisher = makePublisher();
    handler = new RedeemFichaHandler(
      fichas as never,
      orders as never,
      publisher as never,
    );
    await seed(fichas);
  });

  afterEach(() => setSystemTime());

  const redeem = (code = 'abcd-2345', shopId = 1, operator = 'op-9') =>
    handler.execute(new RedeemFichaCommand(code, shopId, operator));

  it('cria o pedido com o preço congelado e publica order.created do dono da ficha', async () => {
    const result = await redeem();
    expect(result.alreadyRedeemed).toBe(false);
    expect(result.totalInCents).toBe(1100);
    // O balcão vê o que entregar e o estado do pedido.
    expect(result.items).toEqual([
      {
        productId: 'brahma',
        productName: 'Brahma',
        quantity: 2,
        unitPriceInCents: 550,
      },
    ]);
    expect(result.orderStatus).toBe(OrderStatus.PROCESSING);
    expect(result.failurePhase).toBeNull();
    expect(result.correlationId).toBeTruthy();

    const [order, meta] = orders.save.mock.calls[0];
    expect(order.toJSON().customerId).toBe('7');
    expect(order.toJSON().items[0]).toMatchObject({
      productId: 'brahma',
      quantity: 2,
    });
    // Fora do padrão da chave do createOrder: o cliente não ocupa a chave.
    expect(meta.idempotencyKey).not.toMatch(/^[A-Za-z0-9_-]{8,128}$/);
    expect(meta.idempotencyKey).toBe(
      'ficha:11111111-1111-4111-8111-111111111111',
    );
    expect(result.orderId).toBe(order.toJSON().id);

    const events = (await publisher.publishFrom.mock.results[0].value) as {
      eventName?: string;
      constructor: { name: string };
    }[];
    expect(events.map((e) => e.constructor.name)).toContain(
      'OrderCreatedEvent',
    );
    const row = fichas.rows.get('11111111-1111-4111-8111-111111111111')!;
    expect(row.json.redeemedBy).toBe('op-9');
    expect(row.json.orderId).toBe(result.orderId);
  });

  it('o pedido herda o método congelado na ficha (US-32)', async () => {
    fichas = makeFichaRepo();
    handler = new RedeemFichaHandler(
      fichas as never,
      orders as never,
      publisher as never,
    );
    await seed(fichas, 1, PaymentChoice.create(PaymentMethod.CARD, 'card-1'));
    await redeem();
    const saved = orders.save.mock.calls[0][0] as {
      payment: PaymentChoice | null;
    };
    expect(saved.payment?.method).toBe(PaymentMethod.CARD);
    expect(saved.payment?.cardId).toBe('card-1');
  });

  it('ler de novo devolve o mesmo pedido, sem criar outro', async () => {
    const first = await redeem();
    const again = await redeem('ABCD2345');
    expect(again).toEqual({ ...first, alreadyRedeemed: true });
    expect(orders.save).toHaveBeenCalledTimes(1);
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
  });

  it('ficha já lida, mas em outra loja, é recusada', async () => {
    await redeem();
    await expect(redeem('ABCD2345', 2)).rejects.toThrow(
      new PreconditionFailedException('FICHA_WRONG_SHOP'),
    );
  });

  it('recusa ficha de outra loja e ficha expirada', async () => {
    await expect(redeem('ABCD2345', 2)).rejects.toThrow(
      new PreconditionFailedException('FICHA_WRONG_SHOP'),
    );
    setSystemTime(new Date(NOW.getTime() + DAY));
    await expect(redeem()).rejects.toThrow(
      new PreconditionFailedException('FICHA_EXPIRED'),
    );
    expect(orders.save).not.toHaveBeenCalled();
  });

  it('código inexistente é NOT_FOUND; código, loja ou operador inválidos são 400', async () => {
    await expect(redeem('ZZZZ9999')).rejects.toThrow(
      new NotFoundException('FICHA_NOT_FOUND'),
    );
    await expect(redeem('ABC')).rejects.toBeInstanceOf(BadRequestException);
    await expect(redeem('ABCD2345', 0)).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(redeem('ABCD2345', 1, '  ')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(fichas.findByCode).toHaveBeenCalledTimes(1);
  });

  it('corrida: a leitura perdedora desfaz a sua parte e devolve o pedido vencedor', async () => {
    const winner = await redeem();
    // A perdedora leu a ficha antes da gravação da vencedora.
    const stale = Ficha.fromJSON({
      ...fichas.rows.get('11111111-1111-4111-8111-111111111111')!.json,
      redeemedAt: null,
      redeemedBy: null,
      orderId: null,
    });
    fichas.findByCode.mockImplementationOnce(async () => stale);
    const loser = await redeem();
    expect(loser).toEqual({ ...winner, alreadyRedeemed: true });
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
  });

  it('corrida em que o markRedeemed perde depois de gravar o pedido também devolve o vencedor', async () => {
    const winner = await redeem();
    const stale = Ficha.fromJSON({
      ...fichas.rows.get('11111111-1111-4111-8111-111111111111')!.json,
      redeemedAt: null,
      redeemedBy: null,
      orderId: null,
    });
    fichas.findByCode.mockImplementationOnce(async () => stale);
    // O pedido da perdedora entra (outra chave simulada) e só o markRedeemed perde.
    orders.save.mockImplementationOnce(async () => ({ createdAt: new Date() }));
    const loser = await redeem();
    expect(loser).toEqual({ ...winner, alreadyRedeemed: true });
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
  });
});
