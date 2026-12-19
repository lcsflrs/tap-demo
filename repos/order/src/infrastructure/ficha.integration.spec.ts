import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { PrismaPg } from '@prisma/adapter-pg';
import { Cents, Id } from '@tap/kernel/domain';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client';
import { orderKeyForFicha } from '../application/ficha/ficha-view';
import { buildOrderFromCreateInput } from '../application/order/factories/create-order.factory';
import { Ficha } from '../domain/model/ficha.aggregate';
import { FichaRedeemRaceError } from '../domain/repositories/ficha.repository';
import { FichaPrismaRepository } from './repositories/ficha-prisma.repository';
import { OrderPrismaRepository } from './repositories/order-prisma.repository';

/**
 * Prova no Postgres o que o fake não prova (US-30b, ADR-016): duas leituras
 * simultâneas geram um só pedido, a chave única vira P2002 no adapter-pg, o
 * CHECK de "lida" e o RESTRICT do pedido. Os modelos têm `@@schema("orders")`,
 * então o teste usa o schema `orders` do banco local (migration aplicada),
 * com códigos e chaves únicos por execução, e apaga o que gravou. Gate local:
 * roda só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const RUN = randomUUID().slice(0, 8);

let pool: Pool;
let prisma: PrismaClient;
const createdFichaIds: string[] = [];

beforeAll(() => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL });
  prisma = new PrismaClient({ adapter: new PrismaPg(pool) });
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  const fichas = await prisma.ficha.findMany({
    where: { id: { in: createdFichaIds } },
    select: { orderId: true },
  });
  await prisma.ficha.deleteMany({ where: { id: { in: createdFichaIds } } });
  await prisma.order.deleteMany({
    where: {
      id: { in: fichas.flatMap((f) => (f.orderId ? [f.orderId] : [])) },
    },
  });
  await prisma.$disconnect();
  await pool.end();
});

/** Código único por execução: 4 caracteres do RUN + sufixo do teste. */
function code(suffix: string): string {
  const alphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
  const head = [...RUN]
    .slice(0, 4)
    .map((c) => alphabet[parseInt(c, 16) % 32])
    .join('');
  return `${head}${suffix}`;
}

function key(suffix: string): string {
  return `it-${RUN}-${suffix}`;
}

function newFicha(fichaCode: string): Ficha {
  const id = randomUUID();
  createdFichaIds.push(id);
  return Ficha.create({
    id: new Id(id),
    code: fichaCode,
    customerId: new Id('7'),
    shopId: new Id('1'),
    installments: 1,
    items: [
      {
        productId: new Id('brahma'),
        productName: 'Brahma',
        quantity: 2,
        unitPrice: Cents.create(550),
      },
    ],
    now: new Date(),
    ttlMs: 3_600_000,
  });
}

function repos(tx: unknown) {
  const host = { tx } as never;
  return {
    fichas: new FichaPrismaRepository(host),
    orders: new OrderPrismaRepository(host),
  };
}

/** A transação da leitura, como o RedeemFichaHandler a faz. */
async function redeemTx(fichaJson: ReturnType<Ficha['toJSON']>) {
  return prisma.$transaction(async (tx) => {
    const { fichas, orders } = repos(tx);
    const ficha = Ficha.fromJSON(fichaJson);
    const order = buildOrderFromCreateInput(
      { customerId: 7, shopId: 1, installments: 1, items: [] } as never,
      [
        {
          productId: 'brahma',
          quantity: 2,
          name: 'Brahma',
          unitPriceInCents: 550,
        },
      ],
    );
    ficha.redeem({
      now: new Date(),
      shopId: new Id('1'),
      operator: 'op',
      orderId: order.id,
    });
    await orders.save(order, {
      correlationId: randomUUID(),
      idempotencyKey: orderKeyForFicha(fichaJson.id),
      requestHash: 'h',
    });
    if (!(await fichas.markRedeemed(ficha))) {
      throw new FichaRedeemRaceError(fichaJson.id);
    }
    return order.id.toJSON();
  });
}

describe.skipIf(!DATABASE_URL)('Ficha (integração, Postgres)', () => {
  it('grava e relê pelo código e pela chave de idempotência', async () => {
    const { fichas } = repos(prisma);
    const ficha = newFicha(code('A111'));
    await fichas.save(ficha, { idempotencyKey: key('1'), requestHash: 'h1' });
    expect((await fichas.findByCode(code('A111')))?.toJSON()).toEqual(
      ficha.toJSON(),
    );
    const replay = await fichas.findByIdempotencyKey('7', key('1'));
    expect(replay?.requestHash).toBe('h1');
  });

  it('código ou chave repetidos viram P2002 no adapter-pg', async () => {
    const { fichas } = repos(prisma);
    const dupCode = fichas.save(newFicha(code('A111')), {
      idempotencyKey: key('2'),
      requestHash: 'h',
    });
    await expect(dupCode).rejects.toMatchObject({ code: 'P2002' });
    const dupKey = fichas.save(newFicha(code('B222')), {
      idempotencyKey: key('1'),
      requestHash: 'h',
    });
    await expect(dupKey).rejects.toMatchObject({ code: 'P2002' });
  });

  it('duas leituras simultâneas geram um só pedido', async () => {
    const { fichas } = repos(prisma);
    const ficha = newFicha(code('C333'));
    await fichas.save(ficha, { idempotencyKey: key('3'), requestHash: 'h' });
    const json = ficha.toJSON();

    const results = await Promise.allSettled([redeemTx(json), redeemTx(json)]);
    const won = results.filter((r) => r.status === 'fulfilled');
    expect(won).toHaveLength(1);
    // A recuperação do RedeemFichaHandler depende de a perdedora ser P2002.
    const lost = results.find((r) => r.status === 'rejected');
    expect((lost as PromiseRejectedResult).reason).toMatchObject({
      code: 'P2002',
    });

    const stored = await fichas.findByCode(code('C333'));
    expect(stored?.orderId?.toJSON()).toBe(
      (won[0] as PromiseFulfilledResult<string>).value,
    );
    const orders = await prisma.order.findMany({
      where: { idempotencyKey: orderKeyForFicha(json.id) },
    });
    expect(orders).toHaveLength(1);
  });

  // A violação do CHECK chega ao Postgres, mas a promise do `pg` no Bun não
  // resolve (nem pelo Prisma): confere as restrições no catálogo.
  it('"lida" é tudo ou nada (CHECK) e o pedido da ficha não pode ser apagado (RESTRICT)', async () => {
    const check = await pool.query<{ def: string }>(
      `SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
        WHERE conname = 'Ficha_redeemed_all_or_none'`,
    );
    expect(check.rows[0].def).toContain('"redeemedAt" IS NULL');
    expect(check.rows[0].def).toContain('"orderId" IS NOT NULL');

    const fk = await pool.query<{ action: string }>(
      `SELECT confdeltype AS action FROM pg_constraint
        WHERE conname = 'Ficha_orderId_fkey'`,
    );
    expect(fk.rows[0].action).toBe('r');
  });
});
