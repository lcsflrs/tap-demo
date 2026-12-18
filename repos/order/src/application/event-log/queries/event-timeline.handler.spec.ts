import { describe, expect, it, jest } from 'bun:test';
import type { EventLogEntry } from '@tap/kernel/application';
import type { OutboxEventTimeline } from '@tap/kernel/infrastructure';
import type { OrderRepository } from 'src/domain/repositories/order.repository';
import { ANY_READER } from '../../@shared/order-read-scope';
import {
  EventTimelineHandler,
  EventTimelineQuery,
} from './event-timeline.handler';

function entry(orderId?: string): EventLogEntry {
  return { eventId: `e-${orderId}`, orderId } as unknown as EventLogEntry;
}

function setup(entries: EventLogEntry[], owners: Record<string, string>) {
  const timeline = {
    byCorrelationId: jest.fn(async () => entries),
  } as unknown as OutboxEventTimeline;
  const repository = {
    findCustomerIds: jest.fn(async () => new Map(Object.entries(owners))),
  } as unknown as OrderRepository & { findCustomerIds: jest.Mock };
  return {
    handler: new EventTimelineHandler(timeline, repository),
    repository,
  };
}

const asCustomer = (customerId: number) =>
  ({ kind: 'customer', customerId }) as const;

describe('EventTimelineHandler — dono (US-21)', () => {
  it('devolve o fluxo quando todos os pedidos são do cliente', async () => {
    const entries = [entry('o1'), entry('o1'), entry()];
    const { handler, repository } = setup(entries, { o1: '7' });

    const result = await handler.execute(
      new EventTimelineQuery('c1', asCustomer(7)),
    );

    expect(result).toEqual(entries);
    expect(repository.findCustomerIds).toHaveBeenCalledTimes(1);
    const ids = repository.findCustomerIds.mock.calls[0][0] as {
      toJSON(): string;
    }[];
    expect(ids.map((id) => id.toJSON())).toEqual(['o1']);
  });

  it('fluxo de outro cliente devolve vazio', async () => {
    const { handler } = setup([entry('o1')], { o1: '8' });
    expect(
      await handler.execute(new EventTimelineQuery('c1', asCustomer(7))),
    ).toEqual([]);
  });

  it('um único pedido alheio no fluxo esconde tudo', async () => {
    const { handler } = setup([entry('o1'), entry('o2')], {
      o1: '7',
      o2: '8',
    });
    expect(
      await handler.execute(new EventTimelineQuery('c1', asCustomer(7))),
    ).toEqual([]);
  });

  it('pedido citado que não existe mais esconde o fluxo', async () => {
    const { handler } = setup([entry('o1')], {});
    expect(
      await handler.execute(new EventTimelineQuery('c1', asCustomer(7))),
    ).toEqual([]);
  });

  it('fluxo sem orderId ou inexistente devolve vazio sem consultar pedidos', async () => {
    const { handler, repository } = setup([entry()], {});
    expect(
      await handler.execute(new EventTimelineQuery('c1', asCustomer(7))),
    ).toEqual([]);
    expect(repository.findCustomerIds).not.toHaveBeenCalled();
  });

  it('escopo any devolve tudo sem consultar pedidos', async () => {
    const entries = [entry('o1')];
    const { handler, repository } = setup(entries, {});
    expect(
      await handler.execute(new EventTimelineQuery('c1', ANY_READER)),
    ).toEqual(entries);
    expect(repository.findCustomerIds).not.toHaveBeenCalled();
  });
});
