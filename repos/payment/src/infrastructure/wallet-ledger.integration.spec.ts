import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { PrismaPg } from '@prisma/adapter-pg';
import { Cents } from '@tap/kernel/domain';
import { extractSchemaFromUrl } from '@tap/kernel/infrastructure';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '../../generated/prisma/client';
import { InvalidCreditError } from '../domain/repositories/wallet-ledger';
import { WalletLedgerPrismaRepository } from './repositories/wallet-ledger-prisma.repository';

/**
 * Prova no Postgres o que o fake não prova (US-32, ADR-017): o UPDATE
 * condicional nunca deixa o saldo negativo, nem com débitos simultâneos, e o
 * mesmo pedido debita uma vez só. Usa o schema `payment` do banco local
 * (migration aplicada), com clientes únicos por execução, e apaga o que
 * gravou. Gate local: roda só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;

let pool: Pool;
let prisma: PrismaClient;
const customers: number[] = [];

beforeAll(() => {
  if (!DATABASE_URL) return;
  pool = new Pool({ connectionString: DATABASE_URL });
  prisma = new PrismaClient({
    adapter: new PrismaPg(pool, { schema: extractSchemaFromUrl(DATABASE_URL) }),
  });
});

afterAll(async () => {
  if (!DATABASE_URL) return;
  await prisma.customerWallet.deleteMany({
    where: { customerId: { in: customers } },
  });
  await prisma.$disconnect();
  await pool.end();
});

function newCustomer(): number {
  const id = 1_000_000_000 + Math.floor(Math.random() * 1_000_000_000);
  customers.push(id);
  return id;
}

function inTx<T>(fn: (ledger: WalletLedgerPrismaRepository) => Promise<T>) {
  return prisma.$transaction((tx) =>
    fn(new WalletLedgerPrismaRepository({ tx } as never)),
  );
}

describe.skipIf(!DATABASE_URL)('WalletLedger (integração, Postgres)', () => {
  it('crédito cria a wallet; débito do mesmo pedido acontece uma vez', async () => {
    const customerId = newCustomer();
    const orderId = randomUUID();
    const credited = await inTx((l) =>
      l.credit({ customerId, amount: Cents.create(5000), reason: 'it' }),
    );
    expect(credited.balanceInCents).toBe(5000);

    const debit = () =>
      inTx((l) =>
        l.debitForOrder({ customerId, orderId, amount: Cents.create(2000) }),
      );
    expect(await debit()).toBe('DEBITED');
    expect(await debit()).toBe('DEBITED');
    expect(await inTx((l) => l.balanceOf(customerId))).toBe(3000);
    expect(await prisma.walletLedgerEntry.count({ where: { orderId } })).toBe(
      1,
    );
  });

  it('saldo insuficiente ou wallet ausente não debitam', async () => {
    const customerId = newCustomer();
    expect(
      await inTx((l) =>
        l.debitForOrder({
          customerId,
          orderId: randomUUID(),
          amount: Cents.create(1),
        }),
      ),
    ).toBe('INSUFFICIENT');
    await inTx((l) =>
      l.credit({ customerId, amount: Cents.create(100), reason: 'it' }),
    );
    expect(
      await inTx((l) =>
        l.debitForOrder({
          customerId,
          orderId: randomUUID(),
          amount: Cents.create(101),
        }),
      ),
    ).toBe('INSUFFICIENT');
    expect(await inTx((l) => l.balanceOf(customerId))).toBe(100);
  });

  it('débitos simultâneos de pedidos diferentes nunca deixam o saldo negativo', async () => {
    const customerId = newCustomer();
    await inTx((l) =>
      l.credit({ customerId, amount: Cents.create(1000), reason: 'it' }),
    );
    const outcomes = await Promise.all(
      Array.from({ length: 5 }, () =>
        inTx((l) =>
          l.debitForOrder({
            customerId,
            orderId: randomUUID(),
            amount: Cents.create(400),
          }),
        ),
      ),
    );
    expect(outcomes.filter((o) => o === 'DEBITED')).toHaveLength(2);
    expect(await inTx((l) => l.balanceOf(customerId))).toBe(200);
  });

  it('rollback da transação desfaz o débito e o extrato (o handler é @Transactional com Payment e outbox)', async () => {
    const customerId = newCustomer();
    const orderId = randomUUID();
    await inTx((l) =>
      l.credit({ customerId, amount: Cents.create(1000), reason: 'it' }),
    );
    const error = await inTx(async (l) => {
      expect(
        await l.debitForOrder({
          customerId,
          orderId,
          amount: Cents.create(400),
        }),
      ).toBe('DEBITED');
      // Simula uma falha posterior na mesma transação (save ou publishFrom).
      throw new Error('falha depois do débito');
    }).catch((e: unknown) => e);
    expect((error as Error).message).toBe('falha depois do débito');
    expect(await inTx((l) => l.balanceOf(customerId))).toBe(1000);
    expect(await prisma.walletLedgerEntry.count({ where: { orderId } })).toBe(
      0,
    );
  });

  it('crédito acima do teto é recusado sem mudar o saldo', async () => {
    const customerId = newCustomer();
    await inTx((l) =>
      l.credit({
        customerId,
        amount: Cents.create(2_000_000_000),
        reason: 'it',
      }),
    );
    const error = await inTx((l) =>
      l.credit({ customerId, amount: Cents.create(200_000_000), reason: 'it' }),
    ).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(InvalidCreditError);
    expect(await inTx((l) => l.balanceOf(customerId))).toBe(2_000_000_000);
  });
});
