import 'reflect-metadata';
import { Client, credentials, status } from '@grpc/grpc-js';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { INestMicroservice } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { Test } from '@nestjs/testing';
import { PrismaPg } from '@prisma/adapter-pg';
import {
  PaymentServiceService,
  ResolveSellerResponse,
} from '@tap/contracts/payment/v1';
import { resolvePaymentProtoPath } from '@tap/contracts/proto-path';
import {
  OutboxWorkerService,
  PrismaService,
  RabbitmqService,
} from '@tap/kernel/infrastructure';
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
import { createServer } from 'node:net';
import { PrismaClient } from '../generated/prisma/client';
import { createSellerTestDatabase } from './seller-test-database';

const adminUrl = process.env.PAYMENT_SELLER_TEST_ADMIN_DATABASE_URL;
const databaseTests = adminUrl ? describe : describe.skip;

async function loopbackAddress(): Promise<string> {
  const probe = createServer();
  return new Promise((resolve, reject) => {
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (!address || typeof address === 'string')
          return reject(new Error('No gRPC port'));
        resolve('127.0.0.1:' + address.port);
      });
    });
  });
}

databaseTests('P-03 — gRPC, PostgreSQL e CLS com HTTP simulado', () => {
  const base = 'https://sandbox.api.iopay.com.br/api/';
  const account = 'sandbox.api.iopay.com.br/platform/creator';
  const originalFetch = globalThis.fetch;
  const saved = new Map<string, string | undefined>();
  const details = {
    io_seller_id: 'external',
    created_by: 'creator',
    status: 'active',
    online_payments: 1,
    enable_credit: 'S',
    enable_pix: 'N',
  };
  let prisma: PrismaClient;
  let app: INestMicroservice;
  let client: Client;
  let sellerId: string;
  let next: (init: RequestInit) => Response | Promise<Response>;
  let lookups = 0;

  beforeAll(async () => {
    const url = await createSellerTestDatabase(adminUrl!);
    const settings = {
      DATABASE_URL: url,
      NODE_ENV: 'test',
      IOPAY_STUB: 'false',
      IOPAY_AUTH_EMAIL: 'test@example.invalid',
      IOPAY_AUTH_SECRET: 'test-only',
      IOPAY_API_BASE_URL: base,
      IOPAY_AUTH_IO_SELLER_ID: 'platform',
      IOPAY_SELLER_CREATOR_ID: 'creator',
      PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS: '5000',
    };
    for (const [key, value] of Object.entries(settings)) {
      saved.set(key, process.env[key]);
      process.env[key] = value;
    }
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init: RequestInit = {},
    ) => {
      if (input === base + 'auth/login' && init.method === 'POST') {
        return Response.json({
          access_token: 'fake-api-token',
          expires_in: 3600,
        });
      }
      if (input !== base + 'v1/sellers/get/external' || init.method !== 'GET') {
        throw new Error('Unexpected HTTP request');
      }
      lookups++;
      return next(init);
    }) as typeof fetch;
    prisma = new PrismaClient({
      adapter: new PrismaPg({ connectionString: url }, { schema: 'payment' }),
    });
    const { PaymentPrismaModule } =
      await import('../src/infrastructure/prisma/prisma-kernel.module.js');
    const { EntrypointModule } =
      await import('../src/infrastructure/entrypoint/entrypoint.module.js');
    const module = await Test.createTestingModule({
      imports: [
        CqrsModule.forRoot(),
        ClsModule.forRoot({
          plugins: [
            new ClsPluginTransactional({
              imports: [PaymentPrismaModule],
              adapter: new TransactionalAdapterPrisma({
                prismaInjectionToken: PrismaClient,
                sqlFlavor: 'postgresql',
              }),
            }),
          ],
        }),
        EntrypointModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({ client: prisma })
      .overrideProvider(RabbitmqService)
      .useValue({ subscribe: async () => {}, stopConsuming: async () => {} })
      .overrideProvider(OutboxWorkerService)
      .useValue({})
      .compile();
    const address = await loopbackAddress();
    app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        url: address,
        package: 'tap.payment.v1',
        protoPath: resolvePaymentProtoPath(),
        loader: { keepCase: false, enums: String },
      },
    });
    await app.listen();
    client = new Client(address, credentials.createInsecure());
    const seller = await prisma.seller.create({
      data: {
        taxpayerId: 'fixture',
        providerScope: account,
        providerSellerId: 'external',
      },
    });
    sellerId = seller.id;
  }, 60_000);

  afterAll(async () => {
    client?.close();
    await app?.close();
    await prisma?.$disconnect();
    globalThis.fetch = originalFetch;
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  beforeEach(() => {
    lookups = 0;
    next = () => Response.json(details);
  });

  function resolveSeller(
    id: string,
    timeout = 3000,
  ): Promise<ResolveSellerResponse> {
    const rpc = PaymentServiceService.resolveSeller;
    return new Promise((resolve, reject) => {
      client.makeUnaryRequest(
        rpc.path,
        rpc.requestSerialize,
        rpc.responseDeserialize,
        { sellerId: id },
        { deadline: Date.now() + timeout },
        (error, result) => (error ? reject(error) : resolve(result!)),
      );
    });
  }

  it('retorna só o ID interno e revalida o estado sem gravar alterações', async () => {
    const before = await prisma.seller.findUniqueOrThrow({
      where: { id: sellerId },
    });
    expect(await resolveSeller(sellerId)).toEqual({ sellerId });
    next = () => Response.json({ ...details, status: 'pending' });
    await rejects(resolveSeller(sellerId), {
      code: status.FAILED_PRECONDITION,
    });
    expect(lookups).toBe(2);
    expect(
      await prisma.seller.findUniqueOrThrow({ where: { id: sellerId } }),
    ).toEqual(before);
    expect(await prisma.messageOutbox.count()).toBe(0);
    expect(await prisma.paymentDomainEvent.count()).toBe(0);
  });

  it('distingue ID inválido, ausência, reserva sem confirmação e outra conta', async () => {
    await rejects(resolveSeller('invalid'), { code: status.INVALID_ARGUMENT });
    await rejects(resolveSeller(''), { code: status.INVALID_ARGUMENT });
    await rejects(resolveSeller(randomUUID()), { code: status.NOT_FOUND });
    for (const [providerScope, providerSellerId] of [
      [account, null],
      ['other', 'other-id'],
    ]) {
      const row = await prisma.seller.create({
        data: { taxpayerId: randomUUID(), providerScope, providerSellerId },
      });
      await rejects(resolveSeller(row.id), {
        code: status.FAILED_PRECONDITION,
      });
    }
    expect(lookups).toBe(0);
  });

  it('distingue ausência remota confirmada de falha temporária sem expor a resposta', async () => {
    next = () =>
      Response.json(
        { error: { category: 'seller_not_found' } },
        { status: 402 },
      );
    await rejects(resolveSeller(sellerId), {
      code: status.FAILED_PRECONDITION,
    });
    next = () =>
      Response.json({ error: 'private-provider-message' }, { status: 503 });
    await rejects(resolveSeller(sellerId), {
      code: status.UNAVAILABLE,
      details: 'Seller resolution unavailable',
    });
    next = () => Response.json({ ...details, created_by: 'another-account' });
    await rejects(resolveSeller(sellerId), { code: status.UNAVAILABLE });
  });

  it('limita a chamada pelo prazo configurado e cancela a requisição HTTP', async () => {
    let cancelled = false;
    next = (init) =>
      new Promise((_, reject) => {
        init.signal!.addEventListener(
          'abort',
          () => {
            cancelled = true;
            reject(new Error('aborted'));
          },
          { once: true },
        );
      });
    process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS = '200';
    try {
      await rejects(resolveSeller(sellerId), {
        code: status.DEADLINE_EXCEEDED,
      });
      expect(cancelled).toBe(true);
    } finally {
      process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS = '5000';
    }
  });
});
