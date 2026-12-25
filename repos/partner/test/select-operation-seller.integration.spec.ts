import 'reflect-metadata';
import {
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { CommandBus } from '@nestjs/cqrs';
import { TestingModule } from '@nestjs/testing';
import { Outbox } from '@tap/kernel/domain';
import { afterAll, beforeAll, describe, expect, it, jest } from 'bun:test';
import { rejects } from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { PrismaClient } from '../generated/prisma/client';
import { CreateBarCommand } from '../src/application/bar/commands/create-bar.handler';
import {
  CreateEstablishmentCommand,
  CreateEstablishmentResult,
} from '../src/application/operation/commands/create-establishment.handler';
import {
  SelectOperationSellerCommand,
  SelectOperationSellerResult,
} from '../src/application/operation/commands/select-operation-seller.handler';
import { ProvisionPartnerSellerCommand } from '../src/application/partner/commands/provision-partner-seller.handler';
import {
  ProvisionPartnerCommand,
  ProvisionPartnerResult,
} from '../src/application/partner/commands/provision-partner.handler';
import { createPartnerTestApp } from './partner-test-app';

const adminUrl = process.env.PARTNER_TEST_ADMIN_DATABASE_URL;
const databaseTests = adminUrl ? describe : describe.skip;

databaseTests('Passo 4 — seleção de Seller com PostgreSQL e CLS', () => {
  let prisma: PrismaClient;
  let module: TestingModule;
  let bus: CommandBus;

  beforeAll(async () => {
    ({ module, prisma } = await createPartnerTestApp(adminUrl!, 'step4'));
    bus = module.get(CommandBus);
  }, 60_000);

  afterAll(async () => {
    await module?.close();
    await prisma?.$disconnect();
  });

  async function provisionPartner() {
    const result: ProvisionPartnerResult = await bus.execute(
      new ProvisionPartnerCommand(randomUUID(), randomUUID()),
    );
    return result.partnerId;
  }

  async function link(partnerId: string): Promise<string> {
    const sellerId = randomUUID();
    await bus.execute(
      new ProvisionPartnerSellerCommand(partnerId, sellerId, randomUUID()),
    );
    return sellerId;
  }

  async function setup() {
    const partnerId = await provisionPartner();
    const { operationId }: CreateEstablishmentResult = await bus.execute(
      new CreateEstablishmentCommand(partnerId, 'Bar Central'),
    );
    return { partnerId, operationId, sellerId: await link(partnerId) };
  }

  function select(
    operationId: string,
    sellerId: string,
  ): Promise<SelectOperationSellerResult> {
    return bus.execute(new SelectOperationSellerCommand(operationId, sellerId));
  }

  async function state(operationId: string) {
    const operation = await prisma.operation.findUniqueOrThrow({
      where: { id: operationId },
    });
    const events = await prisma.partnerDomainEvent.findMany({
      where: { aggregateId: operationId },
    });
    const messages = await prisma.messageOutbox.findMany({
      where: {
        envelope: { path: ['payload', 'operationId'], equals: operationId },
      },
    });
    return { operation, events, messages };
  }

  it('recusa Operation inexistente e Seller de outro Partner sem efeito persistido', async () => {
    const { operationId, sellerId } = await setup();
    const other = await link(await provisionPartner());
    const before = await state(operationId);
    await rejects(select(randomUUID(), sellerId), NotFoundException);
    await rejects(select(operationId, other), UnprocessableEntityException);
    expect(await state(operationId)).toEqual(before);
    expect(before.operation.sellerId).toBeNull();
    expect(before.events).toHaveLength(0);
    expect(before.messages).toHaveLength(0);
  });

  it('R-008/R-111/R-113 grava a referência e um único fato, sem ativar os Bars', async () => {
    const { operationId, partnerId, sellerId } = await setup();
    await bus.execute(new CreateBarCommand(operationId));
    const bars = () =>
      prisma.bar.findMany({
        where: { ownerOperationId: operationId },
        orderBy: { id: 'asc' },
      });
    const initial = await bars();
    const result = await select(operationId, sellerId);
    expect(result).toEqual({ operationId, sellerId });
    const { operation, events, messages } = await state(operationId);
    expect(operation.sellerId).toBe(sellerId);
    expect(events).toHaveLength(1);
    expect(messages).toHaveLength(1);
    const [event] = events;
    const eventType = 'operation.seller-selected';
    const payload = {
      operationId,
      partnerId,
      sellerId,
      selectedAt: event.occurredAt.toISOString(),
    };
    expect(event).toMatchObject({
      aggregateId: operationId,
      aggregateType: 'Operation',
      aggregateVersion: 1,
      eventType,
      eventVersion: 1,
    });
    expect(event.payload).toEqual(payload);
    expect(messages[0]).toMatchObject({
      status: 'PENDING',
      attempts: 0,
      domainEventId: event.id,
      routingKey: eventType,
      envelope: {
        eventId: event.id,
        eventType,
        eventVersion: 1,
        producer: 'partner-service',
        correlationId: messages[0].correlationId,
        occurredAt: payload.selectedAt,
        payload,
      },
    });
    expect(messages[0].correlationId.length).toBeGreaterThan(0);
    expect(initial).toHaveLength(2);
    expect(await bars()).toEqual(initial);
    for (const bar of initial) {
      expect(bar.chargeActivationStatus).toBe('NOT_ACTIVATED_FOR_CHARGING');
      expect(bar).not.toHaveProperty('sellerId');
    }
  });

  it('R-005 permite vários Sellers vinculados e preserva a primeira seleção', async () => {
    const { operationId, partnerId, sellerId } = await setup();
    const other = await link(partnerId);
    const second: CreateEstablishmentResult = await bus.execute(
      new CreateEstablishmentCommand(partnerId, 'Bar da Praia'),
    );
    const first = await select(operationId, sellerId);
    const before = await state(operationId);
    expect(await select(operationId, sellerId)).toEqual(first);
    await rejects(select(operationId, other), ConflictException);
    await select(second.operationId, other);
    expect((await state(second.operationId)).operation.sellerId).toBe(other);
    expect(await state(operationId)).toEqual(before);
  });

  it('reverte Operation, stream e outbox ao falhar após o enqueue real', async () => {
    const { operationId, sellerId } = await setup();
    const before = await state(operationId);
    const outbox = module.get(Outbox);
    const enqueue = outbox.enqueue.bind(outbox);
    const failure = jest
      .spyOn(outbox, 'enqueue')
      .mockImplementationOnce(async (input) => {
        await enqueue(input);
        throw new Error('injected outbox failure');
      });
    try {
      await rejects(select(operationId, sellerId), /injected outbox failure/);
    } finally {
      failure.mockRestore();
    }
    expect(await state(operationId)).toEqual(before);
    await select(operationId, sellerId);
    const retry = await state(operationId);
    expect(retry.operation.sellerId).toBe(sellerId);
    expect(retry.events).toHaveLength(1);
    expect(retry.messages).toHaveLength(1);
  });

  it('quatro seleções simultâneas iguais retornam sucesso e um único evento', async () => {
    const { operationId, sellerId } = await setup();
    const attempts = await Promise.all(
      Array.from({ length: 4 }, () => select(operationId, sellerId)),
    );
    for (const result of attempts)
      expect(result).toEqual({ operationId, sellerId });
    const { events, messages } = await state(operationId);
    expect(events).toHaveLength(1);
    expect(messages).toHaveLength(1);
  });

  it('dois Sellers simultâneos produzem uma única seleção e um conflito', async () => {
    const { operationId, partnerId, sellerId } = await setup();
    const other = await link(partnerId);
    const attempts = await Promise.allSettled([
      select(operationId, sellerId),
      select(operationId, other),
    ]);
    const { operation, events, messages } = await state(operationId);
    expect([sellerId, other]).toContain(operation.sellerId);
    expect(attempts.filter((a) => a.status === 'fulfilled')).toHaveLength(1);
    for (const attempt of attempts) {
      if (attempt.status === 'fulfilled')
        expect(attempt.value.sellerId).toBe(operation.sellerId);
      else expect(attempt.reason).toBeInstanceOf(ConflictException);
    }
    expect(events).toHaveLength(1);
    expect(messages).toHaveLength(1);
    expect(events[0].payload).toMatchObject({ sellerId: operation.sellerId });
    expect(messages[0].domainEventId).toBe(events[0].id);
  });
});
