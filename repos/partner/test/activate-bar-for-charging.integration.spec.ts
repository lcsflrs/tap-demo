import 'reflect-metadata';
import { status } from '@grpc/grpc-js';
import { TransactionHost } from '@nestjs-cls/transactional';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  NotFoundException,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { TestingModule } from '@nestjs/testing';
import type { PaymentServiceServer } from '@tap/contracts/payment/v1';
import { DomainEventStore, Id, Outbox } from '@tap/kernel/domain';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../generated/prisma/client';
import {
  ActivateBarForChargingCommand,
  ActivateBarForChargingResult,
} from '../src/application/bar/commands/activate-bar-for-charging.handler';
import {
  CreateBarCommand,
  CreateBarResult,
} from '../src/application/bar/commands/create-bar.handler';
import {
  CreateEstablishmentCommand,
  CreateEstablishmentResult,
} from '../src/application/operation/commands/create-establishment.handler';
import { SelectOperationSellerCommand } from '../src/application/operation/commands/select-operation-seller.handler';
import { ProvisionPartnerSellerCommand } from '../src/application/partner/commands/provision-partner-seller.handler';
import {
  ProvisionPartnerCommand,
  ProvisionPartnerResult,
} from '../src/application/partner/commands/provision-partner.handler';
import { ChargeActivationStatus } from '../src/domain/model/charge-activation-status.enum';
import { SellerResolutionGateway } from '../src/domain/repositories/seller-resolution.gateway';
import { createPartnerTestApp } from './partner-test-app';
import { startSellerResolutionServer } from './seller-resolution-server';

const adminUrl = process.env.PARTNER_TEST_ADMIN_DATABASE_URL;
const databaseTests = adminUrl ? describe : describe.skip;
const eventType = 'bar.activated-for-charging';
const active = ChargeActivationStatus.ACTIVATED_FOR_CHARGING;

databaseTests('Passo 5 — ativação com PostgreSQL, CLS e gRPC', () => {
  let module: TestingModule;
  let prisma: PrismaClient;
  let bus: CommandBus;
  let stop: () => void;
  let reply: PaymentServiceServer['resolveSeller'];
  let requests: string[];

  beforeAll(async () => {
    stop = await startSellerResolutionServer((call, callback) => {
      requests.push(call.request.sellerId);
      reply(call, callback);
    });
    process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS = '1500';
    ({ module, prisma } = await createPartnerTestApp(adminUrl!, 'step5'));
    bus = module.get(CommandBus);
  }, 60_000);

  beforeEach(() => {
    requests = [];
    reply = (call, callback) => callback(null, call.request);
  });

  afterAll(async () => {
    await module?.close();
    await prisma?.$disconnect();
    stop?.();
  });

  async function setup(select = true) {
    const { partnerId }: ProvisionPartnerResult = await bus.execute(
      new ProvisionPartnerCommand(randomUUID(), randomUUID()),
    );
    const { operationId, initialBarId: barId }: CreateEstablishmentResult =
      await bus.execute(
        new CreateEstablishmentCommand(partnerId, 'Bar Central'),
      );
    const sellerId = randomUUID();
    await bus.execute(
      new ProvisionPartnerSellerCommand(partnerId, sellerId, randomUUID()),
    );
    if (select)
      await bus.execute(
        new SelectOperationSellerCommand(operationId, sellerId),
      );
    return { partnerId, operationId, barId, sellerId };
  }

  function activate(barId: string): Promise<ActivateBarForChargingResult> {
    return bus.execute(new ActivateBarForChargingCommand(barId));
  }

  async function state(barId: string) {
    const bar = await prisma.bar.findUniqueOrThrow({ where: { id: barId } });
    const events = await prisma.partnerDomainEvent.findMany({
      where: { aggregateId: barId },
    });
    const messages = await prisma.messageOutbox.findMany({
      where: { envelope: { path: ['payload', 'barId'], equals: barId } },
    });
    return { bar, events, messages };
  }

  it('recusa Bar ausente e Operation sem seleção antes do RPC', async () => {
    const { barId } = await setup(false);
    const before = await state(barId);
    await rejects(activate(randomUUID()), NotFoundException);
    await rejects(activate(barId), PreconditionFailedException);
    expect(requests).toEqual([]);
    expect(await state(barId)).toEqual(before);
  });

  it('recusa vínculo revogado mesmo se o Seller estiver vinculado a outro Partner', async () => {
    const { barId, partnerId, sellerId } = await setup();
    const other = await setup(false);
    await bus.execute(
      new ProvisionPartnerSellerCommand(
        other.partnerId,
        sellerId,
        randomUUID(),
      ),
    );
    await prisma.partnerSeller.delete({
      where: { partnerId_sellerId: { partnerId, sellerId } },
    });
    const before = await state(barId);
    await rejects(activate(barId), PreconditionFailedException);
    expect(requests).toEqual([]);
    expect(await state(barId)).toEqual(before);
  });

  for (const [code, exception] of [
    [status.INVALID_ARGUMENT, BadRequestException],
    [status.NOT_FOUND, NotFoundException],
    [status.FAILED_PRECONDITION, PreconditionFailedException],
    [status.UNAVAILABLE, ServiceUnavailableException],
    [status.DEADLINE_EXCEEDED, GatewayTimeoutException],
  ] as const) {
    it('preserva estado e histórico em ' + status[code], async () => {
      const { barId, sellerId } = await setup();
      const before = await state(barId);
      reply = (_, callback) => callback({ code });
      await rejects(activate(barId), exception);
      expect(requests).toEqual([sellerId]);
      expect(await state(barId)).toEqual(before);
    });
  }

  it('descarta ID divergente e permite nova tentativa após timeout real', async () => {
    const { barId, sellerId } = await setup();
    const before = await state(barId);
    reply = (_, callback) => callback(null, { sellerId: randomUUID() });
    await rejects(activate(barId), BadGatewayException);
    expect(await state(barId)).toEqual(before);
    reply = () => {};
    await rejects(activate(barId), GatewayTimeoutException);
    expect(await state(barId)).toEqual(before);
    reply = (call, callback) => callback(null, call.request);
    expect((await activate(barId)).chargeActivationStatus).toBe(active);
    expect(requests).toEqual([sellerId, sellerId, sellerId]);
    expect((await state(barId)).events).toHaveLength(1);
  });

  it('R-111/R-113 consulta payment fora da transação e ativa só o Bar solicitado uma vez', async () => {
    const { operationId, barId, sellerId } = await setup();
    const sibling: CreateBarResult = await bus.execute(
      new CreateBarCommand(operationId),
    );
    const initialSibling = await state(sibling.barId);
    const gateway = module.get(SellerResolutionGateway);
    const resolve = gateway.resolve.bind(gateway);
    const rpc = jest
      .spyOn(gateway, 'resolve')
      .mockImplementation(async (id: Id) => {
        expect(TransactionHost.getInstance().isTransactionActive()).toBe(false);
        return resolve(id);
      });
    const expected = {
      barId,
      ownerOperationId: operationId,
      chargeActivationStatus: active,
    };
    try {
      const result = await activate(barId);
      expect(result).toMatchObject(expected);
      expect(result.correlationId).toBeTruthy();
      const after = await state(barId);
      expect(after.bar.chargeActivationStatus).toBe(active);
      expect(after.bar).not.toHaveProperty('sellerId');
      expect(after.events).toHaveLength(1);
      expect(after.messages).toHaveLength(1);
      const [event] = after.events;
      const payload = {
        barId,
        ownerOperationId: operationId,
        activatedAt: event.occurredAt.toISOString(),
      };
      expect(event).toMatchObject({
        aggregateType: 'Bar',
        aggregateId: barId,
        aggregateVersion: 1,
        eventType,
        eventVersion: 1,
      });
      expect(event.payload).toEqual(payload);
      expect(after.messages[0]).toMatchObject({
        routingKey: eventType,
        attempts: 0,
        status: 'PENDING',
        domainEventId: event.id,
        correlationId: result.correlationId,
        envelope: {
          eventId: event.id,
          eventType,
          eventVersion: 1,
          producer: 'partner-service',
          correlationId: result.correlationId,
          occurredAt: payload.activatedAt,
          payload,
        },
      });
      reply = (_, callback) => callback({ code: status.UNAVAILABLE });
      expect(await activate(barId)).toEqual(expected);
      expect(requests).toEqual([sellerId]);
      expect(await state(barId)).toEqual(after);
      expect(await state(sibling.barId)).toEqual(initialSibling);
    } finally {
      rpc.mockRestore();
    }
  });

  it('descarta a resposta se o vínculo desaparecer durante o RPC', async () => {
    const { barId, partnerId, sellerId } = await setup();
    const before = await state(barId);
    reply = (call, callback) => {
      void prisma.partnerSeller
        .delete({
          where: { partnerId_sellerId: { partnerId, sellerId } },
        })
        .then(() => callback(null, call.request), callback);
    };
    await rejects(activate(barId), ConflictException);
    expect(requests).toEqual([sellerId]);
    expect(await state(barId)).toEqual(before);
  });

  for (const field of ['sellerId', 'partnerId'] as const) {
    it(
      'descarta a confirmação se mudar ' +
        field +
        ' mesmo com outro vínculo válido',
      async () => {
        const { barId, operationId, partnerId, sellerId } = await setup();
        const before = await state(barId);
        const other: ProvisionPartnerResult = await bus.execute(
          new ProvisionPartnerCommand(randomUUID(), randomUUID()),
        );
        const changed = {
          partnerId: field === 'partnerId' ? other.partnerId : partnerId,
          sellerId: field === 'sellerId' ? randomUUID() : sellerId,
        };
        await bus.execute(
          new ProvisionPartnerSellerCommand(
            changed.partnerId,
            changed.sellerId,
            randomUUID(),
          ),
        );
        // Simula uma alteração externa à aplicação, sem expor comando de troca.
        reply = (call, callback) => {
          void prisma.operation
            .update({ where: { id: operationId }, data: changed })
            .then(() => callback(null, call.request), callback);
        };
        await rejects(activate(barId), ConflictException);
        expect(requests).toEqual([sellerId]);
        expect(await state(barId)).toEqual(before);
      },
    );
  }

  it('R-116 rejeita outra Operation dona mesmo com o mesmo Partner e Seller', async () => {
    const { partnerId, barId, sellerId } = await setup();
    const { operationId }: CreateEstablishmentResult = await bus.execute(
      new CreateEstablishmentCommand(partnerId, 'Terraço'),
    );
    await bus.execute(new SelectOperationSellerCommand(operationId, sellerId));
    reply = (call, callback) => {
      void prisma.bar
        .update({
          where: { id: barId },
          data: { ownerOperationId: operationId },
        })
        .then(() => callback(null, call.request), callback);
    };
    await rejects(activate(barId), ConflictException);
    const { bar, events, messages } = await state(barId);
    expect(bar.ownerOperationId).toBe(operationId);
    expect(bar.chargeActivationStatus).toBe('NOT_ACTIVATED_FOR_CHARGING');
    expect(events).toEqual([]);
    expect(messages).toEqual([]);
  });

  it('serializa quatro chamadas que observaram o Bar inativo e publica uma única vez', async () => {
    const { barId, sellerId } = await setup();
    const waiting: (() => void)[] = [];
    reply = (call, callback) => {
      waiting.push(() => callback(null, call.request));
      if (waiting.length === 4) waiting.forEach((release) => release());
    };
    const results = await Promise.all(
      Array.from({ length: 4 }, () => activate(barId)),
    );
    expect(requests).toEqual(Array(4).fill(sellerId));
    expect(results.filter((r) => r.correlationId)).toHaveLength(1);
    for (const result of results)
      expect(result.chargeActivationStatus).toBe(active);
    const { events, messages } = await state(barId);
    expect(events).toHaveLength(1);
    expect(messages).toHaveLength(1);
    expect(messages[0].domainEventId).toBe(events[0].id);
  });

  for (const stage of ['event store', 'outbox']) {
    it('reverte o Bar e os dois registros após falha no ' + stage, async () => {
      const { barId } = await setup();
      const before = await state(barId);
      const store = module.get(DomainEventStore);
      const outbox = module.get(Outbox);
      const append = store.append.bind(store);
      const enqueue = outbox.enqueue.bind(outbox);
      const error = new Error('injected ' + stage + ' failure');
      const failure =
        stage === 'event store'
          ? jest
              .spyOn(store, 'append')
              .mockImplementationOnce(async (input) => {
                await append(input);
                throw error;
              })
          : jest
              .spyOn(outbox, 'enqueue')
              .mockImplementationOnce(async (input) => {
                await enqueue(input);
                throw error;
              });
      try {
        await rejects(activate(barId), error);
      } finally {
        failure.mockRestore();
      }
      expect(await state(barId)).toEqual(before);
      await activate(barId);
      const after = await state(barId);
      expect(after.bar.chargeActivationStatus).toBe(active);
      expect(after.events).toHaveLength(1);
      expect(after.messages).toHaveLength(1);
    });
  }
});
