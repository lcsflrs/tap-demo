import 'reflect-metadata';
import {
  ClsPluginTransactional,
  TransactionHost,
} from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CommandBus, CqrsModule } from '@nestjs/cqrs';
import { Test, TestingModule } from '@nestjs/testing';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id, Outbox } from '@tap/kernel/domain';
import {
  OutboxWorkerService,
  RabbitmqService,
} from '@tap/kernel/infrastructure';
import { afterAll, beforeAll, describe, expect, it, jest } from 'bun:test';
import { ClsModule } from 'nestjs-cls';
import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { PrismaClient } from '../generated/prisma/client';
import { ActivateWorkerOperationalAccessCommand } from '../src/application/operation/commands/activate-worker-operational-access.handler';
import { AddWorkerToRosterCommand } from '../src/application/operation/commands/add-worker-to-roster.handler';
import { ChangeWorkerRoleCommand } from '../src/application/operation/commands/change-worker-role.handler';
import {
  CreateEstablishmentCommand,
  CreateEstablishmentResult,
} from '../src/application/operation/commands/create-establishment.handler';
import { DeactivateWorkerOperationalAccessCommand } from '../src/application/operation/commands/deactivate-worker-operational-access.handler';
import type {
  WorkerAccessResult,
  WorkerResult,
} from '../src/application/operation/worker-roster';
import { OperationalAction } from '../src/domain/model/operational-action.enum';
import { WorkerAccessStatus } from '../src/domain/model/worker-access-status.enum';
import { WorkerRole } from '../src/domain/model/worker-role.enum';
import { OperationRepository } from '../src/domain/repositories/operation.repository';
import { failureOf } from './failure-of';
import { workerIdentityServer } from './worker-identity-server';

const adminUrl = process.env.ROSTER_TEST_ADMIN_DATABASE_URL;
const databaseTests = adminUrl ? describe : describe.skip;

databaseTests('Passo 6 — CommandBus, gRPC, PostgreSQL e CLS', () => {
  let module: TestingModule;
  let auth: Awaited<ReturnType<typeof workerIdentityServer>>;
  let prisma: PrismaClient;
  let operations: OperationRepository;
  let bus: CommandBus;
  let partnerId: string;

  beforeAll(async () => {
    const name = `tap_roster_${randomUUID().replaceAll('-', '')}`;
    const admin = new Client({ connectionString: adminUrl });
    try {
      await admin.connect();
      await admin.query(`CREATE DATABASE "${name}"`);
    } finally {
      await admin.end();
    }
    const url = new URL(adminUrl!);
    url.pathname = '/' + name;
    url.searchParams.set('schema', 'partner');
    const migration = Bun.spawnSync(
      ['bun', 'x', 'prisma', 'migrate', 'deploy'],
      {
        env: { ...process.env, DATABASE_URL: url.toString() },
      },
    );
    if (migration.exitCode) throw new Error(migration.stderr.toString());
    process.stdout.write(`Roster test database retained: ${name}\n`);

    auth = await workerIdentityServer();
    const previous = {
      DATABASE_URL: process.env.DATABASE_URL,
      AUTH_GRPC_URL: process.env.AUTH_GRPC_URL,
      AUTH_GRPC_DEADLINE_MS: process.env.AUTH_GRPC_DEADLINE_MS,
    };
    try {
      process.env.DATABASE_URL = url.toString();
      process.env.AUTH_GRPC_URL = auth.url;
      delete process.env.AUTH_GRPC_DEADLINE_MS;
      const { PartnerPrismaModule } =
        await import('../src/infrastructure/prisma/prisma-kernel.module.js');
      const { OperationModule } =
        await import('../src/application/operation/operation.module.js');
      module = await Test.createTestingModule({
        imports: [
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
          CqrsModule.forRoot(),
          OperationModule,
        ],
      })
        .overrideProvider(RabbitmqService)
        .useValue({ stopConsuming: jest.fn() })
        .overrideProvider(OutboxWorkerService)
        .useValue({})
        .compile();
      await module.init();
    } finally {
      for (const [key, value] of Object.entries(previous)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }

    prisma = module.get(PrismaClient);
    operations = module.get(OperationRepository);
    bus = module.get(CommandBus);
    partnerId = (
      await prisma.partner.create({
        data: {
          authSubjectId: randomUUID(),
          onboardingApprovalId: randomUUID(),
        },
      })
    ).id;
  }, 60_000);

  afterAll(async () => {
    await module?.close();
    auth?.close();
  });

  async function establish() {
    const result: CreateEstablishmentResult = await bus.execute(
      new CreateEstablishmentCommand(partnerId, randomUUID()),
    );
    return result.operationId;
  }

  function add(
    id: string,
    subject: string = randomUUID(),
    role = WorkerRole.CASHIER,
  ): Promise<WorkerResult> {
    return bus.execute(new AddWorkerToRosterCommand(id, subject, role));
  }

  function activate(id: string, worker: string): Promise<WorkerAccessResult> {
    return bus.execute(new ActivateWorkerOperationalAccessCommand(id, worker));
  }

  function deactivate(id: string, worker: string): Promise<WorkerAccessResult> {
    return bus.execute(
      new DeactivateWorkerOperationalAccessCommand(id, worker),
    );
  }

  function change(
    id: string,
    worker: string,
    role: WorkerRole,
  ): Promise<WorkerResult> {
    return bus.execute(new ChangeWorkerRoleCommand(id, worker, role));
  }

  async function load(id: string) {
    const operation = await operations.findById(new Id(id));
    if (!operation) throw new Error('Operation missing');
    return operation;
  }

  function stream(aggregateId: string) {
    return prisma.partnerDomainEvent.findMany({
      where: { aggregateType: 'Operation', aggregateId },
      include: { outboxMessages: true },
      orderBy: { aggregateVersion: 'asc' },
    });
  }

  it('Operation ausente impede consulta a auth e FK impede vínculo órfão', async () => {
    const id = randomUUID();
    const before = auth.requests.length;
    expect(await failureOf(add(id))).toBeInstanceOf(NotFoundException);
    expect(auth.requests).toHaveLength(before);
    expect(
      await failureOf(
        prisma.operationWorker.create({
          data: {
            operationId: id,
            authSubjectId: randomUUID(),
            role: WorkerRole.READER,
          },
        }),
      ),
    ).toMatchObject({ code: 'P2003' });
  });

  it('falhas e ausência de identidade não gravam Worker, evento ou outbox', async () => {
    const id = await establish();
    const before = await prisma.messageOutbox.count();
    for (const [subject, error] of [
      ['missing', NotFoundException],
      ['not-found', NotFoundException],
      ['invalid', BadRequestException],
      ['unavailable', ServiceUnavailableException],
      ['timeout', GatewayTimeoutException],
      ['empty', BadGatewayException],
    ] as const) {
      expect(await failureOf(add(id, subject))).toBeInstanceOf(error);
    }
    expect(
      await failureOf(add(id, randomUUID(), 'PROMOTER' as WorkerRole)),
    ).toBeInstanceOf(BadRequestException);
    expect((await load(id)).roster).toEqual([]);
    expect(await stream(id)).toEqual([]);
    expect(await prisma.messageOutbox.count()).toBe(before);
  }, 15_000);

  it('persiste todas as roles e estados inclusive com cadastros simultâneos', async () => {
    const id = await establish();
    expect((await load(id)).roster).toEqual([]);
    const roles = Object.values(WorkerRole);
    const subject = randomUUID();
    const results = await Promise.all(
      roles.map((role) => add(id, subject, role)),
    );
    const inactive = await load(id);
    expect(inactive.roster).toHaveLength(roles.length);
    for (const worker of results) {
      expect(inactive.workerSnapshot(new Id(worker.workerId))).toEqual({
        id: worker.workerId,
        authSubjectId: subject,
        role: worker.role,
        accessStatus: WorkerAccessStatus.INACTIVE,
      });
    }
    expect(await stream(id)).toEqual([]);
    await Promise.all(results.map((worker) => activate(id, worker.workerId)));
    const active = (await operations.findByPartnerId(new Id(partnerId))).find(
      (op) => op.id.toJSON() === id,
    )!;
    expect(active.roster).toHaveLength(roles.length);
    expect(active.roster.map((w) => w.role).sort()).toEqual(roles.sort());
    expect(
      active.roster.every((w) => w.accessStatus === WorkerAccessStatus.ACTIVE),
    ).toBe(true);
    expect(active.pullDomainEvents()).toEqual([]);
    expect((await stream(id)).map((event) => event.aggregateVersion)).toEqual([
      1, 2, 3, 4, 5,
    ]);
  });

  it('a mesma identidade em duas Operations mantém vínculos independentes', async () => {
    const a = await establish();
    const b = await establish();
    const subject = randomUUID();
    const first = await add(a, subject);
    const second = await add(b, subject);
    expect(first.workerId).not.toBe(second.workerId);
    expect(await failureOf(activate(b, first.workerId))).toBeInstanceOf(
      NotFoundException,
    );
    expect(
      await failureOf(change(b, first.workerId, WorkerRole.MANAGER)),
    ).toBeInstanceOf(NotFoundException);
    await activate(a, first.workerId);
    expect(await failureOf(deactivate(b, first.workerId))).toBeInstanceOf(
      NotFoundException,
    );
    expect((await load(a)).roster[0].accessStatus).toBe(
      WorkerAccessStatus.ACTIVE,
    );
    expect((await load(b)).roster[0].accessStatus).toBe(
      WorkerAccessStatus.INACTIVE,
    );
    expect(await stream(b)).toEqual([]);
  });

  it('cadastro e troca de role silenciosos, eventos v1 somente nas transições concorrentes', async () => {
    const id = await establish();
    const subject = randomUUID();
    const { workerId } = await add(id, subject, WorkerRole.READER);
    await change(id, workerId, WorkerRole.CASHIER);
    expect(await stream(id)).toEqual([]);
    const activations = await Promise.all(
      Array.from({ length: 5 }, () => activate(id, workerId)),
    );
    expect(activations.filter((r) => r.correlationId)).toHaveLength(1);
    expect(
      (await load(id)).authorize(
        new Id(workerId),
        OperationalAction.START_IN_PERSON_CONSUMPTION_SALE,
      ),
    ).toBe(true);
    await change(id, workerId, WorkerRole.MOUNTER);
    const updated = await load(id);
    expect(updated.roster[0]).toEqual({
      id: workerId,
      authSubjectId: subject,
      role: WorkerRole.MOUNTER,
      accessStatus: WorkerAccessStatus.ACTIVE,
    });
    expect(
      updated.authorize(
        new Id(workerId),
        OperationalAction.START_IN_PERSON_CONSUMPTION_SALE,
      ),
    ).toBe(false);
    expect(
      updated.authorize(
        new Id(workerId),
        OperationalAction.FULFILL_POST_PAYMENT_DELIVERY,
      ),
    ).toBe(true);
    const deactivations = await Promise.all(
      Array.from({ length: 5 }, () => deactivate(id, workerId)),
    );
    expect(deactivations.filter((r) => r.correlationId)).toHaveLength(1);
    expect((await load(id)).roster[0].accessStatus).toBe(
      WorkerAccessStatus.INACTIVE,
    );
    const events = await stream(id);
    expect(events).toHaveLength(2);
    for (const [index, event] of events.entries()) {
      const action = index === 0 ? 'activated' : 'deactivated';
      const result = (index === 0 ? activations : deactivations).find(
        (r) => r.correlationId,
      )!;
      const eventType = `operation.worker-access-${action}`;
      const payload = {
        operationId: id,
        workerId,
        authSubjectId: subject,
        role: index === 0 ? WorkerRole.CASHIER : WorkerRole.MOUNTER,
        [`${action}At`]: event.occurredAt.toISOString(),
      };
      expect(event).toMatchObject({
        aggregateVersion: index + 1,
        eventType,
        eventVersion: 1,
      });
      expect(event.payload).toEqual(payload);
      expect(event.outboxMessages).toHaveLength(1);
      const [message] = event.outboxMessages;
      expect(message).toMatchObject({
        routingKey: eventType,
        domainEventId: event.id,
        status: 'PENDING',
        correlationId: result.correlationId,
        envelope: {
          producer: 'partner-service',
          eventType,
          eventVersion: 1,
          eventId: event.id,
          correlationId: result.correlationId,
        },
      });
      expect((message.envelope as { payload: unknown }).payload).toEqual(
        payload,
      );
    }
  });

  it('acessos concorrentes em sentidos opostos preservam uma sequência de transições reais', async () => {
    const id = await establish();
    const { workerId } = await add(id);
    const results = await Promise.all(
      [activate, deactivate, deactivate, activate, activate, deactivate].map(
        (run) => run(id, workerId),
      ),
    );
    const events = await stream(id);
    expect(events.length).toBeGreaterThan(0);
    expect(events).toHaveLength(
      results.filter((result) => result.correlationId).length,
    );
    for (const [index, event] of events.entries()) {
      expect(event.aggregateVersion).toBe(index + 1);
      expect(event.eventType).toBe(
        index % 2 === 0
          ? 'operation.worker-access-activated'
          : 'operation.worker-access-deactivated',
      );
      expect(event.outboxMessages).toHaveLength(1);
    }
    const [worker] = await prisma.operationWorker.findMany({
      where: { operationId: id },
    });
    expect(Object.keys(worker).sort()).toEqual([
      'accessStatus',
      'authSubjectId',
      'createdAt',
      'id',
      'operationId',
      'role',
      'updatedAt',
    ]);
    expect(worker.accessStatus).toBe(
      events.length % 2 === 0
        ? WorkerAccessStatus.INACTIVE
        : WorkerAccessStatus.ACTIVE,
    );
  });

  it('falha após enqueue reverte acesso, evento e outbox nas duas direções', async () => {
    const id = await establish();
    const { workerId } = await add(id);
    const outbox = module.get(Outbox);
    const enqueue = outbox.enqueue.bind(outbox);
    for (const transition of [activate, deactivate]) {
      const before = await prisma.operationWorker.findUniqueOrThrow({
        where: { id: workerId },
      });
      const events = await stream(id);
      const count = await prisma.messageOutbox.count();
      const spy = jest
        .spyOn(outbox, 'enqueue')
        .mockImplementation(async (input) => {
          await enqueue(input);
          throw new Error('after enqueue');
        });
      try {
        expect(await failureOf(transition(id, workerId))).toMatchObject({
          message: 'after enqueue',
        });
      } finally {
        spy.mockRestore();
      }
      expect(
        await prisma.operationWorker.findUniqueOrThrow({
          where: { id: workerId },
        }),
      ).toEqual(before);
      expect(await stream(id)).toEqual(events);
      expect(await prisma.messageOutbox.count()).toBe(count);
      await transition(id, workerId);
    }
  });

  it('seleção de Seller e alterações de roster preservam vínculo e sequência da Operation', async () => {
    const id = await establish();
    const sellerId = Id.generate();
    const { workerId } = await add(id);
    const stale = await load(id);
    const host = module.get(TransactionHost);
    const publisher = module.get(DomainEventPublisher);
    // Exercita a escrita de Seller disponível nesta base com um snapshot anterior.
    await Promise.all([
      host.withTransaction(async () => {
        stale.selectInitialSeller(sellerId);
        await operations.update(stale);
        await publisher.publishFrom(stale, { producer: 'partner-service' });
      }),
      activate(id, workerId),
      change(id, workerId, WorkerRole.MANAGER),
      add(id),
    ]);
    const operation = await load(id);
    expect(operation.sellerId?.equals(sellerId)).toBe(true);
    expect(operation.roster).toHaveLength(2);
    expect(operation.workerSnapshot(new Id(workerId))).toMatchObject({
      role: WorkerRole.MANAGER,
      accessStatus: WorkerAccessStatus.ACTIVE,
    });
    const events = await stream(id);
    expect(events.map((e) => e.eventType).sort()).toEqual([
      'operation.seller-selected',
      'operation.worker-access-activated',
    ]);
    expect(events.map((e) => e.aggregateVersion)).toEqual([1, 2]);
    expect(events.every((e) => e.outboxMessages.length === 1)).toBe(true);
  });
});
