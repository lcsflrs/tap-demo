import { describe, expect, it } from 'bun:test';
import { toClientPayload } from './client-payload';
import { DomainEventModel } from './dto/domain-event.model';
import { resolveEventOwner } from './event-ownership';
import {
  inventoryReserved,
  ORDER_ID,
  orderCreated,
  orderFailed,
  partnerEvent,
  paymentFailed,
  paymentRequested,
} from './event-stream.fixtures';
import { OwnerIndex } from './owner-index';
import type { DomainEventStreamItem } from './stream-item';
import {
  DomainEventScope,
  matchesSubscription,
  viewForScope,
} from './subscription-filter';

function item(
  payload: unknown,
  owner: number | null,
  overrides: Partial<DomainEventModel> = {},
): DomainEventStreamItem {
  return {
    domainEvents: {
      eventId: 'e1',
      routingKey: 'order.created',
      eventType: 'order.created',
      eventVersion: 1,
      producer: 'order',
      correlationId: 'corr-a',
      causationId: null,
      occurredAt: new Date(),
      payloadJson: JSON.stringify(payload),
      metadataJson: '{"traceId":"t"}',
      receivedAt: new Date(),
      ...overrides,
    },
    ownerCustomerId: owner,
    clientPayloadJson: JSON.stringify(toClientPayload(payload)),
  };
}

describe('resolveEventOwner (ADR-013)', () => {
  it('order.created e comandos da saga ensinam o índice; fatos herdam', () => {
    const index = new OwnerIndex();
    expect(resolveEventOwner(orderCreated, index)).toBe(7);
    expect(resolveEventOwner(paymentFailed, index)).toBe(7);
    expect(resolveEventOwner(inventoryReserved, index)).toBe(7);
    expect(resolveEventOwner(orderFailed, index)).toBe(7);
  });

  it('fato antes de conhecer o pedido fica sem dono (fail-closed)', () => {
    expect(resolveEventOwner(paymentFailed, new OwnerIndex())).toBeNull();
  });

  it('restart: o próximo comando da saga reidrata o índice', () => {
    const index = new OwnerIndex();
    expect(resolveEventOwner(paymentRequested, index)).toBe(7);
    expect(index.ownerOf(ORDER_ID)).toBe(7);
  });

  it('evento do partner e payloads estranhos não têm dono', () => {
    const index = new OwnerIndex();
    expect(resolveEventOwner(partnerEvent, index)).toBeNull();
    expect(resolveEventOwner(null, index)).toBeNull();
    expect(resolveEventOwner([orderCreated], index)).toBeNull();
    expect(
      resolveEventOwner({ orderId: 'x', customerId: '7' }, index),
    ).toBeNull();
  });

  it('LRU: teto descarta o menos usado; uso renova', () => {
    const index = new OwnerIndex(2);
    index.remember('a', 1);
    index.remember('b', 2);
    index.remember('a', 1);
    index.remember('c', 3);
    expect(index.ownerOf('b')).toBeNull();
    expect(index.ownerOf('a')).toBe(1);
    expect(index.size).toBe(2);
  });
});

describe('toClientPayload — allowlist (AC4)', () => {
  it('order.created: tira customerId, shopId e preços; itens só nome e quantidade', () => {
    expect(toClientPayload(orderCreated)).toEqual({
      orderId: ORDER_ID,
      status: 'PENDING',
      installments: 1,
      totalInCents: 2400,
      createdAt: '2026-12-18T10:00:00.000Z',
      items: [{ name: 'Cerveja', quantity: 2 }],
    });
  });

  it('falhas: motivo e ids internos não saem', () => {
    const pay = toClientPayload(paymentFailed);
    expect(pay).toEqual({
      orderId: ORDER_ID,
      failedAt: paymentFailed.failedAt,
    });
    const failed = JSON.stringify(toClientPayload(orderFailed));
    expect(failed).not.toContain('4111');
    expect(failed).toContain('"failurePhase":"PAYMENT"');
  });

  it('inventory: itens por productName', () => {
    expect(toClientPayload(inventoryReserved).items).toEqual([
      { name: 'Cerveja', quantity: 2 },
    ]);
  });

  it('chave nova ou valor aninhado em chave permitida não passa', () => {
    expect(
      toClientPayload({
        orderId: 'o',
        cardNumber: '4111',
        status: { raw: 'x' },
      }),
    ).toEqual({ orderId: 'o' });
  });

  it('não muta o payload original', () => {
    const copy = structuredClone(orderCreated);
    toClientPayload(copy);
    expect(copy).toEqual(orderCreated);
  });
});

describe('matchesSubscription (AC2)', () => {
  const mine = item(orderCreated, 7);

  it('MINE: só o dono recebe; padrão sem scope é MINE', () => {
    expect(matchesSubscription(mine, { scope: DomainEventScope.MINE }, 7)).toBe(
      true,
    );
    expect(matchesSubscription(mine, {}, 7)).toBe(true);
    expect(matchesSubscription(mine, {}, 8)).toBe(false);
  });

  it('A passando o correlationId de B não recebe nada', () => {
    expect(matchesSubscription(mine, { correlationId: 'corr-a' }, 8)).toBe(
      false,
    );
  });

  it('sem dono ou sem usuário: ninguém no MINE', () => {
    expect(matchesSubscription(item(partnerEvent, null), {}, 7)).toBe(false);
    expect(matchesSubscription(mine, {}, undefined)).toBe(false);
    expect(matchesSubscription(mine, {}, null)).toBe(false);
  });

  it('ALL vê tudo; filtros opcionais estreitam', () => {
    const all = { scope: DomainEventScope.ALL };
    expect(matchesSubscription(item(partnerEvent, null), all, 1)).toBe(true);
    expect(matchesSubscription(mine, { ...all, eventTypes: ['x'] }, 1)).toBe(
      false,
    );
    expect(matchesSubscription(mine, { ...all, producers: ['order'] }, 1)).toBe(
      true,
    );
    expect(matchesSubscription(mine, { correlationId: 'other' }, 7)).toBe(
      false,
    );
  });
});

describe('viewForScope (AC4)', () => {
  it('MINE redige e zera metadata; ALL completo; nunca muta o item', () => {
    const it0 = item(orderFailed, 7);
    const before = JSON.stringify(it0);
    const client = viewForScope(it0, DomainEventScope.MINE);
    expect(client.payloadJson).not.toContain('4111');
    expect(client.metadataJson).toBeNull();
    expect(viewForScope(it0, DomainEventScope.ALL).payloadJson).toContain(
      '4111',
    );
    expect(JSON.stringify(it0)).toBe(before);
  });
});
