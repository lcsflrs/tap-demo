import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Global, Module, type INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaPg } from '@prisma/adapter-pg';
import { DomainEventPublisher } from '@tap/kernel/application';
import {
  DomainEventStore,
  Outbox,
  ProcessedInboundEventRepository,
} from '@tap/kernel/domain';
import {
  DOMAIN_EVENT_DELEGATE,
  PRISMA_MODULE_OPTIONS,
  PrismaDomainEventStore,
  PrismaOutbox,
  PrismaProcessedInboundEventRepository,
} from '@tap/kernel/infrastructure';
import { ClsModule } from 'nestjs-cls';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client';
import {
  AdjustStockCommand,
  AdjustStockHandler,
} from '../application/inventory/commands/adjust-stock.handler';
import {
  ConfirmInventoryCommand,
  ConfirmInventoryHandler,
} from '../application/inventory/commands/confirm-inventory.handler';
import {
  ReleaseInventoryCommand,
  ReleaseInventoryHandler,
} from '../application/inventory/commands/release-inventory.handler';
import {
  ReserveInventoryCommand,
  ReserveInventoryHandler,
} from '../application/inventory/commands/reserve-inventory.handler';
import { ReservationFailureSimulator } from '../application/inventory/reservation-failure-simulator';
import { StockMovements } from '../application/inventory/stock-movements';
import { InventoryReservationRepository } from '../domain/repositories/inventory-reservation.repository';
import { StockRepository } from '../domain/repositories/stock.repository';
import { InventoryReservationPrismaRepository } from './repositories/inventory-reservation-prisma.repository';
import { StockItemPrismaRepository } from './repositories/stock-item-prisma.repository';

/**
 * Prova o estoque real (US-29, ADR-014) com os handlers de verdade contra o
 * Postgres, num schema temporário que recebe as migrations reais e o seed:
 * concorrência pelo último item, tudo ou nada, baixa e devolução uma vez só.
 * Gate local: roda só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `stock_it_${process.pid}`;
const PRISMA_DIR = join(__dirname, '../../prisma');

let app: INestApplicationContext | undefined;
let prisma: PrismaClient;
let pool: Pool;

class NoSimulation extends ReservationFailureSimulator {
  shouldFail(): boolean {
    return false;
  }
}

function sqlFor(path: string): string {
  return readFileSync(path, 'utf8')
    .replaceAll('"inventory"', `"${SCHEMA}"`)
    .replace(
      /SET search_path TO inventory;/,
      `SET search_path TO "${SCHEMA}";`,
    );
}

async function runScript(sql: string): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query(sql);
  } finally {
    client.release();
  }
}

async function query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  const { rows } = await pool.query(
    sql.replaceAll('$S', `"${SCHEMA}"`),
    params,
  );
  return rows as T[];
}

afterAll(async () => {
  if (!DATABASE_URL) return;
  await app?.close();
  await runScript(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await prisma.$disconnect();
  await pool.end();
});

describe.skipIf(!DATABASE_URL)('Estoque real (integração, Postgres)', () => {
  let reserve: ReserveInventoryHandler;
  let confirm: ConfirmInventoryHandler;
  let release: ReleaseInventoryHandler;
  let adjust: AdjustStockHandler;

  beforeAll(async () => {
    pool = new Pool({ connectionString: DATABASE_URL!, max: 12 });
    const migrations = readdirSync(join(PRISMA_DIR, 'migrations'))
      .filter((d) => /^\d+_/.test(d))
      .sort();
    for (const dir of migrations) {
      await runScript(
        sqlFor(join(PRISMA_DIR, 'migrations', dir, 'migration.sql')),
      );
    }
    await runScript(sqlFor(join(PRISMA_DIR, 'seed/demo-catalog.sql')));
    prisma = new PrismaClient({
      adapter: new PrismaPg(pool, { schema: SCHEMA }),
    });

    @Global()
    @Module({
      providers: [
        { provide: PrismaClient, useValue: prisma },
        { provide: PRISMA_MODULE_OPTIONS, useValue: { schema: SCHEMA } },
      ],
      exports: [PrismaClient, PRISMA_MODULE_OPTIONS],
    })
    class TestPrismaModule {}

    @Module({
      imports: [
        TestPrismaModule,
        ClsModule.forRoot({
          plugins: [
            new ClsPluginTransactional({
              imports: [TestPrismaModule],
              adapter: new TransactionalAdapterPrisma({
                prismaInjectionToken: PrismaClient,
                sqlFlavor: 'postgresql',
              }),
            }),
          ],
        }),
      ],
      providers: [
        { provide: DOMAIN_EVENT_DELEGATE, useValue: 'inventoryDomainEvent' },
        { provide: DomainEventStore, useClass: PrismaDomainEventStore },
        { provide: Outbox, useClass: PrismaOutbox },
        {
          provide: ProcessedInboundEventRepository,
          useClass: PrismaProcessedInboundEventRepository,
        },
        {
          provide: InventoryReservationRepository,
          useClass: InventoryReservationPrismaRepository,
        },
        { provide: StockRepository, useClass: StockItemPrismaRepository },
        { provide: ReservationFailureSimulator, useClass: NoSimulation },
        DomainEventPublisher,
        StockMovements,
        ReserveInventoryHandler,
        ConfirmInventoryHandler,
        ReleaseInventoryHandler,
        AdjustStockHandler,
      ],
    })
    class TestModule {}

    app = await NestFactory.createApplicationContext(TestModule, {
      logger: false,
    });
    reserve = app.get(ReserveInventoryHandler);
    confirm = app.get(ConfirmInventoryHandler);
    release = app.get(ReleaseInventoryHandler);
    adjust = app.get(AdjustStockHandler);
  });

  async function stock(productId: string, shopId = 1) {
    const [row] = await query<{ onHand: number; reserved: number }>(
      `SELECT "onHand", "reserved" FROM $S."StockItem" WHERE "shopId" = $1 AND "productId" = $2`,
      [shopId, productId],
    );
    return row;
  }

  function reserveCmd(
    orderId: string,
    items: [string, number][],
    eventId = randomUUID(),
  ) {
    return new ReserveInventoryCommand(
      orderId,
      1,
      items.map(([productId, quantity]) => ({
        productId,
        productName: productId,
        quantity,
      })),
      'corr',
      eventId,
      eventId,
    );
  }

  async function setStock(productId: string, onHand: number) {
    await query(
      `UPDATE $S."StockItem" SET "onHand" = $2, "reserved" = 0 WHERE "shopId" = 1 AND "productId" = $1`,
      [productId, onHand],
    );
  }

  it('dois pedidos simultâneos pelo último item: exatamente um reserva (AC1)', async () => {
    await setStock('demo-agua-500', 1);
    const results = await Promise.all(
      [randomUUID(), randomUUID()].map((orderId) =>
        reserve.execute(reserveCmd(orderId, [['demo-agua-500', 1]])),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual(['FAILED', 'RESERVED']);
    expect(await stock('demo-agua-500')).toEqual({ onHand: 1, reserved: 1 });
    const failed = await query<{
      envelope: { payload: Record<string, unknown> };
    }>(
      `SELECT envelope FROM $S."MessageOutbox" WHERE "routingKey" = 'inventory.failed' ORDER BY "createdAt" DESC LIMIT 1`,
    );
    expect(failed[0].envelope.payload).toMatchObject({
      code: 'OUT_OF_STOCK',
      productId: 'demo-agua-500',
      requested: 1,
      available: 0,
    });
  });

  it('vinte reservas concorrentes de produtos cruzados não travam nem vendem a mais', async () => {
    await setStock('demo-brahma-350', 10);
    await setStock('demo-heineken-330', 10);
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) =>
        reserve.execute(
          reserveCmd(
            randomUUID(),
            i % 2 === 0
              ? [
                  ['demo-brahma-350', 1],
                  ['demo-heineken-330', 1],
                ]
              : [
                  ['demo-heineken-330', 1],
                  ['demo-brahma-350', 1],
                ],
          ),
        ),
      ),
    );
    const reserved = results.filter((r) => r.status === 'RESERVED').length;
    expect(reserved).toBe(10);
    expect(await stock('demo-brahma-350')).toEqual({
      onHand: 10,
      reserved: 10,
    });
    expect(await stock('demo-heineken-330')).toEqual({
      onHand: 10,
      reserved: 10,
    });
  });

  it('multi-item com um item sem saldo não reserva nenhum dos outros (AC2)', async () => {
    await setStock('demo-budweiser-350', 50);
    const result = await reserve.execute(
      reserveCmd(randomUUID(), [
        ['demo-budweiser-350', 2],
        ['demo-estoque-baixo', 4],
      ]),
    );
    expect(result.status).toBe('FAILED');
    expect(await stock('demo-budweiser-350')).toEqual({
      onHand: 50,
      reserved: 0,
    });
    expect(await stock('demo-estoque-baixo')).toEqual({
      onHand: 3,
      reserved: 0,
    });
  });

  it('reserve → confirm baixa onHand; reserve → release restaura o disponível (AC3)', async () => {
    await setStock('demo-energetico-473', 20);
    const a = randomUUID();
    const b = randomUUID();
    await reserve.execute(reserveCmd(a, [['demo-energetico-473', 3]]));
    await reserve.execute(reserveCmd(b, [['demo-energetico-473', 5]]));
    expect(await stock('demo-energetico-473')).toEqual({
      onHand: 20,
      reserved: 8,
    });
    await confirm.execute(
      new ConfirmInventoryCommand(a, 'corr', 'x', randomUUID()),
    );
    expect(await stock('demo-energetico-473')).toEqual({
      onHand: 17,
      reserved: 5,
    });
    await release.execute(
      new ReleaseInventoryCommand(b, 'corr', 'x', randomUUID()),
    );
    expect(await stock('demo-energetico-473')).toEqual({
      onHand: 17,
      reserved: 0,
    });
  });

  it('confirm duplo concorrente (eventIds diferentes) baixa uma vez só', async () => {
    await setStock('demo-energetico-473', 20);
    // Outra reserva aberta no produto: sem ela, o CHECK reserved >= 0
    // pegaria a baixa dupla e o teste não provaria a transição condicional.
    await reserve.execute(
      reserveCmd(randomUUID(), [['demo-energetico-473', 10]]),
    );
    const orderId = randomUUID();
    await reserve.execute(reserveCmd(orderId, [['demo-energetico-473', 4]]));
    const outcomes = await Promise.allSettled(
      [randomUUID(), randomUUID(), randomUUID()].map((eventId) =>
        confirm.execute(
          new ConfirmInventoryCommand(orderId, 'corr', 'x', eventId),
        ),
      ),
    );
    // Quem perde a corrida devolve a mensagem; na reentrega vê CONFIRMED e não faz nada.
    expect(outcomes.some((o) => o.status === 'fulfilled')).toBe(true);
    await confirm.execute(
      new ConfirmInventoryCommand(orderId, 'corr', 'x', randomUUID()),
    );
    expect(await stock('demo-energetico-473')).toEqual({
      onHand: 16,
      reserved: 10,
    });
    const events = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM $S."MessageOutbox" WHERE "routingKey" = 'inventory.confirmed' AND envelope->'payload'->>'orderId' = $1`,
      [orderId],
    );
    expect(events[0].n).toBe(1);
  });

  it('confirm e release concorrentes: só um move o saldo', async () => {
    await setStock('demo-energetico-473', 20);
    await reserve.execute(
      reserveCmd(randomUUID(), [['demo-energetico-473', 10]]),
    );
    const orderId = randomUUID();
    await reserve.execute(reserveCmd(orderId, [['demo-energetico-473', 2]]));
    const outcomes = await Promise.allSettled([
      confirm.execute(
        new ConfirmInventoryCommand(orderId, 'corr', 'x', randomUUID()),
      ),
      release.execute(
        new ReleaseInventoryCommand(orderId, 'corr', 'x', randomUUID()),
      ),
    ]);
    expect(outcomes.some((o) => o.status === 'fulfilled')).toBe(true);
    const after = await stock('demo-energetico-473');
    const [row] = await query<{ status: string }>(
      `SELECT status FROM $S."InventoryReservation" WHERE "orderId" = $1`,
      [orderId],
    );
    // O saldo tem de bater com o status que venceu.
    expect(after).toEqual(
      row.status === 'CONFIRMED'
        ? { onHand: 18, reserved: 10 }
        : { onHand: 20, reserved: 10 },
    );
    expect(['CONFIRMED', 'RELEASED']).toContain(row.status);
    const events = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM $S."MessageOutbox" WHERE "routingKey" IN ('inventory.confirmed', 'inventory.released') AND envelope->'payload'->>'orderId' = $1`,
      [orderId],
    );
    expect(events[0].n).toBe(1);
  });

  it('reentrega concorrente do reserve com outro eventId não reserva duas vezes (AC4)', async () => {
    await setStock('demo-agua-500', 10);
    const orderId = randomUUID();
    await Promise.allSettled([
      reserve.execute(reserveCmd(orderId, [['demo-agua-500', 2]])),
      reserve.execute(reserveCmd(orderId, [['demo-agua-500', 2]])),
    ]);
    await reserve.execute(reserveCmd(orderId, [['demo-agua-500', 2]]));
    expect(await stock('demo-agua-500')).toEqual({ onHand: 10, reserved: 2 });
    const rows = await query<{ n: number }>(
      `SELECT count(*)::int AS n FROM $S."InventoryReservation" WHERE "orderId" = $1`,
      [orderId],
    );
    expect(rows[0].n).toBe(1);
  });

  it('reserva anterior à US-29 (sem loja) só muda de status', async () => {
    const id = randomUUID();
    const orderId = randomUUID();
    await query(
      `INSERT INTO $S."InventoryReservation" ("id", "orderId", "status", "updatedAt") VALUES ($1, $2, 'RESERVED', now())`,
      [id, orderId],
    );
    await query(
      `INSERT INTO $S."InventoryReservationItem" ("id", "reservationId", "productId", "productName", "quantity") VALUES ($1, $2, 'demo-agua-500', 'Água', 1)`,
      [randomUUID(), id],
    );
    const before = await stock('demo-agua-500');
    await confirm.execute(
      new ConfirmInventoryCommand(orderId, 'corr', 'x', randomUUID()),
    );
    expect(await stock('demo-agua-500')).toEqual(before);
    const [row] = await query<{ status: string }>(
      `SELECT status FROM $S."InventoryReservation" WHERE id = $1`,
      [id],
    );
    expect(row.status).toBe('CONFIRMED');
  });

  it('adjustStock cria a linha, aplica uma vez por chave e grava o evento do StockItem', async () => {
    await query(
      `INSERT INTO $S."CatalogProduct" ("id", "name") VALUES ('it-novo', 'Novo') ON CONFLICT DO NOTHING`,
    );
    await query(
      `INSERT INTO $S."ShopOffer" ("shopId", "productId", "priceInCents", "updatedAt") VALUES (1, 'it-novo', 100, now()) ON CONFLICT DO NOTHING`,
    );
    const key = randomUUID();
    const first = await adjust.execute(
      new AdjustStockCommand(1, 'it-novo', 7, 'entrada', key, 'admin-token'),
    );
    const again = await adjust.execute(
      new AdjustStockCommand(1, 'it-novo', 7, 'entrada', key, 'admin-token'),
    );
    expect(first).toMatchObject({ onHand: 7, applied: true });
    expect(again).toMatchObject({ onHand: 7, applied: false });
    const events = await query<{ aggregateType: string; aggregateId: string }>(
      `SELECT "aggregateType", "aggregateId" FROM $S."InventoryDomainEvent" WHERE "eventType" = 'inventory.stock-adjusted'`,
    );
    expect(events).toEqual([
      { aggregateType: 'StockItem', aggregateId: '1:it-novo' },
    ]);
  });

  it('o banco recusa reservado acima do onHand (CHECK)', async () => {
    await expect(
      query(
        `UPDATE $S."StockItem" SET "reserved" = "onHand" + 1 WHERE "shopId" = 1 AND "productId" = 'demo-agua-500'`,
      ),
    ).rejects.toThrow(/StockItem_onHand_covers_reserved/);
  });
});
