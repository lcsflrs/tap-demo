import 'reflect-metadata';
import {
  ClsPluginTransactional,
  TransactionHost,
} from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import {
  ConflictException,
  ForbiddenException,
  Module,
  ServiceUnavailableException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CommandBus, CqrsModule } from '@nestjs/cqrs';
import { Test, TestingModule } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import { Id } from '@tap/kernel/domain';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { ClsModule } from 'nestjs-cls';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import { PrismaClient } from '../generated/prisma/client';
import {
  RegisteredSellerResult,
  RegisterSellerCommand,
  RegisterSellerHandler,
} from '../src/application/seller/commands/register-seller.handler';
import { SellerRegistrationGateway } from '../src/domain/repositories/seller-registration.gateway';
import { SellerRepository } from '../src/domain/repositories/seller.repository';
import { SellerPrismaRepository } from '../src/infrastructure/repositories/seller-prisma.repository';
import { business, individual } from './seller-fixtures';
import { createSellerTestDatabase } from './seller-test-database';

const adminUrl = process.env.PAYMENT_SELLER_TEST_ADMIN_DATABASE_URL;
const databaseTests = adminUrl ? describe : describe.skip;

databaseTests('P-02 produtor com PostgreSQL e CLS', () => {
  let prisma: PrismaClient;
  let pool: Pool;
  let module: TestingModule;
  let host: TransactionHost;
  let bus: CommandBus;
  const gateway: SellerRegistrationGateway = {
    scope: new Id('test-account'),
    prepare: (_, { mcc, statementDescriptor }) => ({
      mcc,
      statementDescriptor,
    }),
    find: async () => null,
    create: async () => ({ status: 'denied' }),
  };

  beforeAll(async () => {
    const url = await createSellerTestDatabase(adminUrl!);
    pool = new Pool({ connectionString: url });
    prisma = new PrismaClient({
      adapter: new PrismaPg(pool, { schema: 'payment' }),
    });
    await prisma.$connect();

    @Module({
      providers: [{ provide: PrismaClient, useValue: prisma }],
      exports: [PrismaClient],
    })
    class TestPrismaModule {}
    module = await Test.createTestingModule({
      imports: [
        CqrsModule.forRoot(),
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
        RegisterSellerHandler,
        SellerPrismaRepository,
        { provide: SellerRepository, useExisting: SellerPrismaRepository },
        { provide: SellerRegistrationGateway, useValue: gateway },
      ],
    }).compile();
    await module.init();
    bus = module.get(CommandBus);
    host = module.get(TransactionHost);
  }, 60000);

  afterAll(async () => {
    await module?.close();
    await prisma?.$disconnect();
    await pool?.end();
  });

  beforeEach(() => {
    gateway.find = async () => null;
    gateway.create = async () => {
      throw new Error('Unexpected POST');
    };
  });

  function execute(
    command: RegisterSellerCommand,
  ): Promise<RegisteredSellerResult> {
    return bus.execute(command);
  }

  it('R-008/R-091 cria PF, confirma e repete sem consultar o provedor', async () => {
    const command = new RegisterSellerCommand(randomUUID(), individual());
    gateway.create = async (profile) => {
      expect(host.isTransactionActive()).toBe(false);
      const row = await prisma.seller.findUniqueOrThrow({
        where: { taxpayerId: profile.taxpayerId.toJSON() },
      });
      expect(row.creationStartedAt).toBeInstanceOf(Date);
      expect(row.providerSellerId).toBeNull();
      return { status: 'confirmed', providerSellerId: new Id('external-pf') };
    };
    const first = await execute(command);
    expect(Object.keys(first)).toEqual(['sellerId']);
    expect(first.sellerId).not.toBe('external-pf');
    gateway.find = async () => {
      throw new Error('Unexpected GET');
    };
    expect(await execute(command)).toEqual(first);
    expect(
      await execute(
        new RegisterSellerCommand(randomUUID(), individual('52998224725')),
      ),
    ).toEqual(first);
    await rejects(
      execute(
        new RegisterSellerCommand(
          command.idempotencyKey,
          individual('93541134780'),
        ),
      ),
      ConflictException,
    );
    expect(
      await prisma.seller.count({ where: { taxpayerId: '93541134780' } }),
    ).toBe(0);
  });

  it('R-006 duas chaves concorrentes para o mesmo CNPJ só autorizam um POST', async () => {
    const first = new RegisterSellerCommand(randomUUID(), business());
    const second = new RegisterSellerCommand(randomUUID(), business());
    let calls = 0;
    gateway.create = async () => {
      calls++;
      await Bun.sleep(50);
      return { status: 'confirmed', providerSellerId: new Id('external-pj') };
    };
    const attempts = await Promise.allSettled(
      [first, first, second, second].map(execute),
    );
    expect(calls).toBe(1);
    const result = await execute(first);
    expect(await execute(second)).toEqual(result);
    expect(attempts.some((a) => a.status === 'fulfilled')).toBe(true);
    for (const attempt of attempts) {
      if (attempt.status === 'fulfilled') expect(attempt.value).toEqual(result);
      else expect(attempt.reason).toBeInstanceOf(ServiceUnavailableException);
    }
    expect(
      await prisma.seller.count({ where: { taxpayerId: '11222333000181' } }),
    ).toBe(1);
    expect(
      await prisma.sellerRegistrationRequest.count({
        where: { sellerId: result.sellerId },
      }),
    ).toBe(2);
  });

  it('R-006 reconcilia a reserva idêntica que ficou pendente após a confirmação concorrente', async () => {
    const input = business();
    input.business.cnpj = '11.444.777/0001-61';
    gateway.find = async () => new Id('confirmed-business');
    const first = new RegisterSellerCommand(randomUUID(), input);
    const result = await execute(first);
    const confirmed = await prisma.sellerRegistrationRequest.findUniqueOrThrow({
      where: { idempotencyKey: first.idempotencyKey },
    });
    // A segunda reserva só ficou visível após o UPDATE da primeira.
    const retry = new RegisterSellerCommand(randomUUID(), input);
    const where = { idempotencyKey: retry.idempotencyKey };
    await prisma.sellerRegistrationRequest.create({
      data: {
        ...where,
        requestHash: confirmed.requestHash,
        sellerId: result.sellerId,
      },
    });
    gateway.find = async () => {
      throw new Error('Unexpected GET');
    };
    expect(await execute(retry)).toEqual(result);
    const recovered = await prisma.sellerRegistrationRequest.findUniqueOrThrow({
      where,
    });
    expect(recovered.confirmedAt).toEqual(confirmed.confirmedAt);
  });

  it('R-006 um CNPJ já registrado não confirma outro representante', async () => {
    const pj = business();
    pj.business.cnpj = '04.252.011/0001-10';
    gateway.find = async () => new Id('known-business');
    const original = new RegisterSellerCommand(randomUUID(), pj);
    const result = await execute(original);
    const changed = new RegisterSellerCommand(randomUUID(), {
      ...pj,
      owner: individual('11144477735').owner,
    });
    gateway.find = async () => {
      throw new ForbiddenException('Wrong representative');
    };
    await rejects(execute(changed), ForbiddenException);
    await rejects(execute(changed), ForbiddenException);
    expect(await execute(original)).toEqual(result);
    const request = await prisma.sellerRegistrationRequest.findUniqueOrThrow({
      where: { idempotencyKey: changed.idempotencyKey },
    });
    expect(request.confirmedAt).toBeNull();
  });

  it('reconhece cadastro existente e rejeita a mesma chave com conteúdo diferente', async () => {
    const command = new RegisterSellerCommand(
      randomUUID(),
      individual('11144477735'),
    );
    gateway.find = async () => new Id('known-seller');
    const result = await execute(command);
    expect(
      (
        await prisma.seller.findUniqueOrThrow({
          where: { id: result.sellerId },
        })
      ).providerSellerId,
    ).toBe('known-seller');
    await rejects(
      execute(
        new RegisterSellerCommand(command.idempotencyKey, {
          ...command.input,
          mcc: 5555,
        }),
      ),
      ConflictException,
    );
  });

  it('reconcilia timeout depois do POST sem recriar, inclusive com outra chave', async () => {
    const command = new RegisterSellerCommand(
      randomUUID(),
      individual('12345678909'),
    );
    let calls = 0;
    gateway.create = async () => {
      calls++;
      throw new ServiceUnavailableException('Lost response');
    };
    await rejects(execute(command), /Lost response/);
    await rejects(
      execute(new RegisterSellerCommand(randomUUID(), command.input)),
      /awaiting reconciliation/,
    );
    gateway.find = async () => new Id('recovered');
    const result = await execute(command);
    expect(calls).toBe(1);
    expect(await execute(command)).toEqual(result);
    const row = await prisma.seller.findUniqueOrThrow({
      where: { id: result.sellerId },
    });
    expect(row.providerSellerId).toBe('recovered');
    expect(row.creationStartedAt).toBeNull();
  });

  it('negação e indisponibilidade não confirmam a identidade e permitem correção', async () => {
    const command = new RegisterSellerCommand(
      randomUUID(),
      individual('39053344705'),
    );
    gateway.find = async () => {
      throw new ServiceUnavailableException('Lookup failed');
    };
    await rejects(execute(command), /Lookup failed/);
    gateway.find = async () => null;
    gateway.create = async () => ({ status: 'denied' });
    await rejects(execute(command), UnprocessableEntityException);
    const pending = await prisma.seller.findUniqueOrThrow({
      where: { taxpayerId: '39053344705' },
    });
    expect(pending.providerSellerId).toBeNull();
    expect(pending.creationStartedAt).toBeNull();
    gateway.create = async () => ({ status: 'unauthorized' });
    await rejects(execute(command), ServiceUnavailableException);
    gateway.create = async () => ({
      status: 'confirmed',
      providerSellerId: new Id('accepted'),
    });
    expect(await execute(command)).toEqual({ sellerId: pending.id });
  });

  it('reconsulta documento duplicado e impede reuso do ID externo', async () => {
    const command = new RegisterSellerCommand(
      randomUUID(),
      individual('98765432100'),
    );
    let lookups = 0;
    gateway.find = async () => (++lookups === 1 ? null : new Id('duplicate'));
    gateway.create = async () => ({ status: 'duplicate' });
    await execute(command);
    expect(lookups).toBe(2);
    await rejects(
      execute(
        new RegisterSellerCommand(randomUUID(), individual('16899535009')),
      ),
      ConflictException,
    );
    expect(
      await prisma.seller.count({ where: { providerSellerId: 'duplicate' } }),
    ).toBe(1);
  });
});
