import { beforeAll, describe, expect, it } from 'bun:test';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  ConflictException,
  Module,
  NotFoundException,
} from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Id } from '@tap/kernel/domain';
import type { DomainEvent } from '@tap/kernel/domain';
import { ClsModule } from 'nestjs-cls';
import { InventoryReservationItem } from 'src/domain/model/inventory-reservation-item.entity';
import { InventoryReservationStatus } from 'src/domain/model/inventory-reservation-status.enum';
import { InventoryReservation } from 'src/domain/model/inventory-reservation.aggregate';
import { StockItem } from 'src/domain/model/stock-item.aggregate';
import { ReservationFailureSimulator } from '../reservation-failure-simulator';
import { StockMovements } from '../stock-movements';
import { AdjustStockCommand, AdjustStockHandler } from './adjust-stock.handler';
import {
  ConfirmInventoryCommand,
  ConfirmInventoryHandler,
} from './confirm-inventory.handler';
import {
  ReleaseInventoryCommand,
  ReleaseInventoryHandler,
} from './release-inventory.handler';
import {
  ReserveInventoryCommand,
  ReserveInventoryHandler,
} from './reserve-inventory.handler';

// O @Transactional real roda sobre um adapter que só executa a função: a
// transação de verdade é coberta em stock.integration.spec.ts.
beforeAll(async () => {
  @Module({
    providers: [{ provide: 'NO_DB', useValue: null }],
    exports: ['NO_DB'],
  })
  class NoDbModule {}

  @Module({
    imports: [
      ClsModule.forRoot({
        plugins: [
          new ClsPluginTransactional({
            imports: [NoDbModule],
            adapter: {
              connectionToken: 'NO_DB',
              optionsFactory: () => ({
                wrapWithTransaction: (
                  _o: unknown,
                  fn: () => Promise<unknown>,
                ) => fn(),
                getFallbackInstance: () => null,
              }),
            },
          }),
        ],
      }),
    ],
  })
  class PassThroughTxModule {}
  await NestFactory.createApplicationContext(PassThroughTxModule, {
    logger: false,
    abortOnError: false,
  });
});

class FakeStock {
  rows = new Map<string, StockItem>();
  offers = new Set<string>();
  locks: string[][] = [];
  saves: string[] = [];
  set(shopId: number, productId: string, onHand: number, reserved = 0) {
    this.rows.set(
      `${shopId}:${productId}`,
      new StockItem(
        new Id(String(shopId)),
        new Id(productId),
        onHand,
        reserved,
        0,
      ),
    );
    this.offers.add(`${shopId}:${productId}`);
  }
  get(shopId: number, productId: string) {
    return this.rows.get(`${shopId}:${productId}`)!;
  }
  async lockForUpdate(shopId: Id, ids: Id[]) {
    const sorted = [...new Set(ids.map((id) => id.toJSON()))].sort();
    this.locks.push(sorted);
    return sorted
      .map((id) => this.rows.get(`${shopId.toJSON()}:${id}`))
      .filter((s): s is StockItem => !!s)
      .map(
        (s) =>
          new StockItem(s.shopId, s.productId, s.onHand, s.reserved, s.version),
      );
  }
  async lockOrCreate(shopId: Id, productId: Id) {
    const key = `${shopId.toJSON()}:${productId.toJSON()}`;
    if (!this.offers.has(key)) return null;
    if (!this.rows.has(key))
      this.rows.set(key, StockItem.empty(shopId, productId));
    return (await this.lockForUpdate(shopId, [productId]))[0];
  }
  async save(item: StockItem) {
    this.saves.push(item.productId.toJSON());
    this.rows.set(
      `${item.shopId.toJSON()}:${item.productId.toJSON()}`,
      new StockItem(
        item.shopId,
        item.productId,
        item.onHand,
        item.reserved,
        item.version + 1,
      ),
    );
  }
}

class FakeReservations {
  byOrder = new Map<string, InventoryReservation>();
  dbStatus = new Map<string, InventoryReservationStatus>();
  async save(r: InventoryReservation) {
    this.byOrder.set(r.orderId.toJSON(), r);
    this.dbStatus.set(r.orderId.toJSON(), r.status);
    return { createdAt: new Date() };
  }
  async update() {}
  async findByOrderId(orderId: Id) {
    const r = this.byOrder.get(orderId.toJSON());
    return r
      ? InventoryReservation.fromJSON({
          ...r.toJSON(),
          status: this.dbStatus.get(orderId.toJSON())!,
        })
      : null;
  }
  async transition(r: InventoryReservation, from: InventoryReservationStatus) {
    const key = r.orderId.toJSON();
    if (this.dbStatus.get(key) !== from) return false;
    this.dbStatus.set(key, r.status);
    return true;
  }
}

class FakePublisher {
  events: DomainEvent[] = [];
  async publishFrom(
    source: { pullDomainEvents(): DomainEvent[] },
    ctx: { correlationId?: string },
  ) {
    this.events.push(...source.pullDomainEvents());
    return { correlationId: ctx.correlationId ?? 'c-new', publishedCount: 0 };
  }
}

class FakeInbound {
  seen = new Set<string>();
  async tryMarkProcessed(id: string) {
    if (this.seen.has(id)) return false;
    this.seen.add(id);
    return true;
  }
}

class FixedSimulator extends ReservationFailureSimulator {
  constructor(private readonly fail = false) {
    super();
  }
  shouldFail() {
    return this.fail;
  }
}

function setup(simulateFailure = false) {
  const stock = new FakeStock();
  const reservations = new FakeReservations();
  const publisher = new FakePublisher();
  const inbound = new FakeInbound();
  const movements = new StockMovements(stock as never);
  const reserve = new ReserveInventoryHandler(
    reservations as never,
    publisher as never,
    inbound as never,
    stock as never,
    new FixedSimulator(simulateFailure),
  );
  const confirm = new ConfirmInventoryHandler(
    reservations as never,
    publisher as never,
    inbound as never,
    movements,
  );
  const release = new ReleaseInventoryHandler(
    reservations as never,
    publisher as never,
    inbound as never,
    movements,
  );
  const adjust = new AdjustStockHandler(
    stock as never,
    publisher as never,
    inbound as never,
  );
  return {
    stock,
    reservations,
    publisher,
    inbound,
    reserve,
    confirm,
    release,
    adjust,
  };
}

const item = (productId: string, quantity: number) => ({
  productId,
  productName: `Nome ${productId}`,
  quantity,
});
const reserveCmd = (
  orderId: string,
  items: ReturnType<typeof item>[],
  eventId = `e-${orderId}`,
) => new ReserveInventoryCommand(orderId, 1, items, 'corr', eventId, eventId);

describe('ReserveInventoryHandler (US-29)', () => {
  it('reserva tudo, trava em ordem de productId e soma o produto repetido', async () => {
    const t = setup();
    t.stock.set(1, 'b', 10);
    t.stock.set(1, 'a', 10);
    const result = await t.reserve.execute(
      reserveCmd('o1', [item('b', 2), item('a', 1), item('b', 3)]),
    );
    expect(result.status).toBe('RESERVED');
    expect(t.stock.locks).toEqual([['a', 'b']]);
    expect(t.stock.get(1, 'a').reserved).toBe(1);
    expect(t.stock.get(1, 'b').reserved).toBe(5);
    expect(t.reservations.byOrder.get('o1')!.shopId?.toJSON()).toBe('1');
    expect(t.publisher.events.map((e) => e.eventType)).toEqual([
      'inventory.reserved',
    ]);
  });

  it('um item sem saldo falha a reserva inteira e não toca nos outros (AC2)', async () => {
    const t = setup();
    t.stock.set(1, 'a', 10);
    t.stock.set(1, 'b', 1);
    const result = await t.reserve.execute(
      reserveCmd('o2', [item('a', 2), item('b', 2)]),
    );
    expect(result.status).toBe('FAILED');
    expect(t.stock.saves).toEqual([]);
    expect(t.stock.get(1, 'a').reserved).toBe(0);
    const payload = t.publisher.events[0].toPayload();
    expect(payload).toMatchObject({
      reason: 'Out of stock: Nome b',
      code: 'OUT_OF_STOCK',
      productId: 'b',
      requested: 2,
      available: 1,
    });
  });

  it('produto sem linha de estoque conta como saldo zero', async () => {
    const t = setup();
    const result = await t.reserve.execute(reserveCmd('o3', [item('x', 1)]));
    expect(result.status).toBe('FAILED');
    expect(t.publisher.events[0].toPayload()).toMatchObject({
      productId: 'x',
      available: 0,
    });
  });

  it('sem a flag nada falha sem causa de estoque; com ela, SIMULATED sem tocar no saldo (AC5)', async () => {
    const ok = setup(false);
    ok.stock.set(1, 'a', 100);
    for (let i = 0; i < 20; i += 1) {
      const r = await ok.reserve.execute(reserveCmd(`ok-${i}`, [item('a', 1)]));
      expect(r.status).toBe('RESERVED');
    }
    const sim = setup(true);
    sim.stock.set(1, 'a', 100);
    const r = await sim.reserve.execute(reserveCmd('s1', [item('a', 1)]));
    expect(r.status).toBe('FAILED');
    expect(sim.stock.locks).toEqual([]);
    expect(sim.publisher.events[0].toPayload()).toMatchObject({
      code: 'SIMULATED',
    });
  });

  it('reentrega (mesmo eventId ou outro) não reserva de novo (AC4)', async () => {
    const t = setup();
    t.stock.set(1, 'a', 10);
    await t.reserve.execute(reserveCmd('o4', [item('a', 3)], 'e1'));
    await t.reserve.execute(reserveCmd('o4', [item('a', 3)], 'e1'));
    await t.reserve.execute(reserveCmd('o4', [item('a', 3)], 'e2'));
    expect(t.stock.get(1, 'a').reserved).toBe(3);
    expect(t.publisher.events).toHaveLength(1);
  });
});

describe('Confirm/Release (US-29)', () => {
  async function reserved(
    t: ReturnType<typeof setup>,
    orderId: string,
    quantity = 3,
  ) {
    t.stock.set(1, 'a', 10);
    await t.reserve.execute(reserveCmd(orderId, [item('a', quantity)]));
    t.publisher.events = [];
  }

  it('confirm baixa onHand e reserved; repetir não baixa de novo (AC3)', async () => {
    const t = setup();
    await reserved(t, 'o5');
    await t.confirm.execute(new ConfirmInventoryCommand('o5', 'c', 'x', 'k1'));
    await t.confirm.execute(new ConfirmInventoryCommand('o5', 'c', 'x', 'k2'));
    const s = t.stock.get(1, 'a');
    expect([s.onHand, s.reserved]).toEqual([7, 0]);
    expect(t.publisher.events.map((e) => e.eventType)).toEqual([
      'inventory.confirmed',
    ]);
  });

  it('release devolve o disponível; repetir (watchdog) não devolve de novo (AC3)', async () => {
    const t = setup();
    await reserved(t, 'o6');
    await t.release.execute(new ReleaseInventoryCommand('o6', 'c', 'x', 'k1'));
    await t.release.execute(new ReleaseInventoryCommand('o6', 'c', 'x', 'k2'));
    const s = t.stock.get(1, 'a');
    expect([s.onHand, s.reserved, s.available]).toEqual([10, 0, 10]);
    expect(t.publisher.events.map((e) => e.eventType)).toEqual([
      'inventory.released',
    ]);
  });

  it('quem perde a transição no banco não move saldo e devolve a mensagem', async () => {
    const t = setup();
    await reserved(t, 'o7');
    // Outra transação confirmou depois da nossa leitura.
    const original = t.reservations.findByOrderId.bind(t.reservations);
    t.reservations.findByOrderId = async (id: Id) => {
      const r = await original(id);
      t.reservations.dbStatus.set('o7', InventoryReservationStatus.CONFIRMED);
      return r;
    };
    await expect(
      t.release.execute(new ReleaseInventoryCommand('o7', 'c', 'x', 'k1')),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(t.stock.get(1, 'a').reserved).toBe(3);
    expect(t.stock.saves).toEqual(['a']);
  });

  it('reserva antiga sem loja só muda de status', async () => {
    const t = setup();
    const id = Id.generate();
    const legacy = InventoryReservation.reserve(id, new Id('old'), [
      InventoryReservationItem.create(id, new Id('a'), 'A', 2),
    ]);
    legacy.pullDomainEvents();
    await t.reservations.save(legacy);
    await t.confirm.execute(new ConfirmInventoryCommand('old', 'c', 'x', 'k1'));
    expect(t.reservations.dbStatus.get('old')).toBe(
      InventoryReservationStatus.CONFIRMED,
    );
    expect(t.stock.locks).toEqual([]);
  });

  it('reserva inexistente continua NotFound', async () => {
    const t = setup();
    await expect(
      t.confirm.execute(new ConfirmInventoryCommand('nope', 'c')),
    ).rejects.toBeInstanceOf(NotFoundException);
  });
});

describe('AdjustStockHandler (US-29)', () => {
  const cmd = (delta: number, key = 'k1', reason = 'entrada') =>
    new AdjustStockCommand(1, 'a', delta, reason, key, 'admin-token');

  it('cria a linha da oferta sem estoque, aplica e emite o evento', async () => {
    const t = setup();
    t.stock.offers.add('1:a');
    const result = await t.adjust.execute(cmd(40));
    expect(result).toEqual({
      shopId: 1,
      productId: 'a',
      onHand: 40,
      reserved: 0,
      available: 40,
      applied: true,
    });
    expect(t.publisher.events.map((e) => e.eventType)).toEqual([
      'inventory.stock-adjusted',
    ]);
  });

  it('a mesma chave não aplica de novo', async () => {
    const t = setup();
    t.stock.set(1, 'a', 5);
    await t.adjust.execute(cmd(10));
    const again = await t.adjust.execute(cmd(10));
    expect(again).toMatchObject({ onHand: 15, applied: false });
    expect(t.publisher.events).toHaveLength(1);
  });

  it('chave já usada com outro produto não cria linha de estoque', async () => {
    const t = setup();
    t.stock.set(1, 'a', 5);
    t.stock.offers.add('1:b');
    await t.adjust.execute(cmd(1));
    await expect(
      t.adjust.execute(
        new AdjustStockCommand(1, 'b', 1, 'x', 'k1', 'admin-token'),
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(t.stock.rows.has('1:b')).toBe(false);
  });

  it('oferta inexistente é NotFound; regra violada e entrada inválida são BadRequest', async () => {
    const t = setup();
    await expect(t.adjust.execute(cmd(1))).rejects.toBeInstanceOf(
      NotFoundException,
    );
    t.stock.set(1, 'a', 5, 4);
    await expect(t.adjust.execute(cmd(-2, 'k2'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(t.adjust.execute(cmd(0, 'k3'))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(t.adjust.execute(cmd(1, 'k4', '   '))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(t.adjust.execute(cmd(1, ' '))).rejects.toBeInstanceOf(
      BadRequestException,
    );
    await expect(
      t.adjust.execute(cmd(1, 'k5', 'x'.repeat(201))),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(t.publisher.events).toHaveLength(0);
  });
});
