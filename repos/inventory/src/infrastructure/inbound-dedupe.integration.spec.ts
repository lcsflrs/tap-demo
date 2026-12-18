import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import {
  ClsPluginTransactional,
  TransactionHost,
} from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Global, Module, type INestApplicationContext } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { PrismaPg } from '@prisma/adapter-pg';
import { ClsModule } from 'nestjs-cls';
import { Pool } from 'pg';
import { PrismaProcessedInboundEventRepository } from '@tap/kernel/infrastructure';
import { PrismaClient } from '../../generated/prisma/client';

/**
 * Prova o dedupe do kernel (US-28) com o repositório real sob CLS, contra o
 * Postgres: a duplicata não aborta a transação, e duas transações com o mesmo
 * eventId se serializam. Gate local: roda só com OUTBOX_IT_DATABASE_URL.
 */
const DATABASE_URL = process.env.OUTBOX_IT_DATABASE_URL;
const SCHEMA = `dedupe_it_${process.pid}`;
const DEDUPE = `"${SCHEMA}"."ProcessedInboundEvent"`;

let app: INestApplicationContext | undefined;
let prisma: PrismaClient;
let pool: Pool;

afterAll(async () => {
  if (!DATABASE_URL) return;
  await prisma.$executeRawUnsafe(`DROP SCHEMA IF EXISTS "${SCHEMA}" CASCADE`);
  await app?.close();
  await prisma.$disconnect();
  await pool.end();
});

describe.skipIf(!DATABASE_URL)(
  'Dedupe de entrada (integração, Postgres)',
  () => {
    let txHost: TransactionHost<TransactionalAdapterPrisma>;
    let repository: PrismaProcessedInboundEventRepository;

    beforeAll(async () => {
      pool = new Pool({ connectionString: DATABASE_URL!, max: 4 });
      prisma = new PrismaClient({
        adapter: new PrismaPg(pool, { schema: SCHEMA }),
      });
      await prisma.$executeRawUnsafe(`CREATE SCHEMA "${SCHEMA}"`);
      await prisma.$executeRawUnsafe(
        `CREATE TABLE ${DEDUPE} (
         "eventId" TEXT PRIMARY KEY,
         "eventType" TEXT NOT NULL,
         "processedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP)`,
      );

      @Global()
      @Module({
        providers: [{ provide: PrismaClient, useValue: prisma }],
        exports: [PrismaClient],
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
        providers: [PrismaProcessedInboundEventRepository],
      })
      class TestModule {}

      app = await NestFactory.createApplicationContext(TestModule, {
        logger: false,
      });
      txHost = app.get(TransactionHost);
      repository = app.get(PrismaProcessedInboundEventRepository);
    });

    const tx = () => txHost.tx as unknown as PrismaClient;

    it('duplicata na mesma transação devolve false e a leitura seguinte não falha', async () => {
      const result = await txHost.withTransaction(async () => {
        const first = await repository.tryMarkProcessed('same-tx', 't');
        const second = await repository.tryMarkProcessed('same-tx', 't');
        // Ramo duplicado dos handlers de payment/inventory: lê depois do false.
        const rows = await tx().$queryRawUnsafe<{ n: number }[]>(
          `SELECT count(*)::int AS n FROM ${DEDUPE} WHERE "eventId" = 'same-tx'`,
        );
        return { first, second, n: rows[0].n };
      });

      expect(result).toEqual({ first: true, second: false, n: 1 });
    });

    it('reentrega numa transação nova devolve false e lê o estado já gravado', async () => {
      await txHost.withTransaction(() =>
        repository.tryMarkProcessed('redelivered', 't'),
      );

      const result = await txHost.withTransaction(async () => {
        const isNew = await repository.tryMarkProcessed('redelivered', 't');
        const rows = await tx().$queryRawUnsafe<{ eventType: string }[]>(
          `SELECT "eventType" FROM ${DEDUPE} WHERE "eventId" = 'redelivered'`,
        );
        return { isNew, eventType: rows[0]?.eventType };
      });

      expect(result).toEqual({ isNew: false, eventType: 't' });
    });

    async function race(outcome: 'commit' | 'rollback', eventId: string) {
      let releaseFirst!: () => void;
      let firstInserted!: () => void;
      const inserted = new Promise<void>((r) => (firstInserted = r));
      const first = txHost
        .withTransaction(async () => {
          const isNew = await repository.tryMarkProcessed(eventId, 't');
          firstInserted();
          await new Promise<void>((r) => (releaseFirst = r));
          if (outcome === 'rollback') throw new Error('handler failed');
          return isNew;
        })
        .catch(() => 'rolled-back' as const);
      await inserted;

      let secondDoneAt = 0;
      const second = txHost
        .withTransaction(() => repository.tryMarkProcessed(eventId, 't'))
        .then((isNew) => {
          secondDoneAt = Date.now();
          return isNew;
        });

      await new Promise((r) => setTimeout(r, 300));
      expect(secondDoneAt).toBe(0);
      const firstEndedAt = Date.now();
      releaseFirst();
      const [a, b] = await Promise.all([first, second]);
      expect(secondDoneAt).toBeGreaterThanOrEqual(firstEndedAt);
      return [a, b];
    }

    it('concorrência: a segunda espera a primeira e vê false quando ela commita', async () => {
      expect(await race('commit', 'race-commit')).toEqual([true, false]);
    });

    it('concorrência: a segunda espera a primeira e vê true quando ela faz rollback', async () => {
      expect(await race('rollback', 'race-rollback')).toEqual([
        'rolled-back',
        true,
      ]);
    });
  },
);
