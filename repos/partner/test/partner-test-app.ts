import 'reflect-metadata';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { CqrsModule } from '@nestjs/cqrs';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  OutboxWorkerService,
  PrismaService,
  RabbitmqService,
} from '@tap/kernel/infrastructure';
import { ClsModule } from 'nestjs-cls';
import { PrismaClient } from '../generated/prisma/client';
import { createPartnerTestDatabase } from './partner-test-database';

export async function createPartnerTestApp(
  adminUrl: string,
  suite: 'step4' | 'step5',
) {
  const url = await createPartnerTestDatabase(adminUrl, suite);
  const prisma = new PrismaClient({
    adapter: new PrismaPg({ connectionString: url }, { schema: 'partner' }),
  });
  // O módulo de infraestrutura lê DATABASE_URL ao ser importado. A injeção
  // usa sempre o client isolado, inclusive se o módulo estiver em cache.
  const originalUrl = process.env.DATABASE_URL;
  try {
    process.env.DATABASE_URL = url;
    const { PartnerPrismaModule } =
      await import('../src/infrastructure/prisma/prisma-kernel.module.js');
    const { ApplicationModule } =
      await import('../src/application/application.module.js');
    const module = await Test.createTestingModule({
      imports: [
        CqrsModule.forRoot(),
        ClsModule.forRoot({
          plugins: [
            new ClsPluginTransactional({
              imports: [PartnerPrismaModule],
              adapter: new TransactionalAdapterPrisma({
                prismaInjectionToken: PrismaClient,
                defaultTxOptions: { maxWait: 5_000, timeout: 5_000 },
                sqlFlavor: 'postgresql',
              }),
            }),
          ],
        }),
        ApplicationModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({ client: prisma })
      .overrideProvider(RabbitmqService)
      .useValue({ stopConsuming: async () => {} })
      .overrideProvider(OutboxWorkerService)
      .useValue({})
      .compile();
    await module.init();
    return { module, prisma };
  } finally {
    if (originalUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalUrl;
  }
}
