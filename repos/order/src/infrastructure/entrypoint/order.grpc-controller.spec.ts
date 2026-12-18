import { describe, expect, it, jest, mock } from 'bun:test';
import * as transactional from '@nestjs-cls/transactional';
import { NotFoundException } from '@nestjs/common';
import type { CommandBus, QueryBus } from '@nestjs/cqrs';
import { EventTimelineQuery } from 'src/application/event-log/queries/event-timeline.handler';
import { OrderByIdQuery } from 'src/application/order/queries/order-by-id.handler';

// O controller importa o CreateOrderHandler; com o mesmo no-op do spec dele,
// a ordem de carga dos arquivos de teste não troca o decorator real.
mock.module('@nestjs-cls/transactional', () => ({
  ...transactional,
  Transactional:
    () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
      descriptor,
}));

type ControllerModule = typeof import('./order.grpc-controller');
const { OrderGrpcController } =
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  require('./order.grpc-controller') as ControllerModule;

function setup() {
  const queryBus = {
    execute: jest.fn(async (query: unknown) =>
      query instanceof EventTimelineQuery
        ? []
        : {
            id: 'o1',
            status: 'PROCESSING',
            totalInCents: 100,
            installments: 1,
          },
    ),
  };
  const controller = new OrderGrpcController(
    {} as CommandBus,
    queryBus as unknown as QueryBus,
  );
  return { controller, queryBus };
}

const invalid: [string, number | undefined][] = [
  ['ausente', undefined],
  ['zero', 0],
  ['negativo', -3],
  ['fracionário', 1.5],
];

describe('OrderGrpcController — dono obrigatório (US-21)', () => {
  it.each(invalid)(
    'GetOrderById com customer_id %s nega com NOT_FOUND sem consultar',
    async (_label, customerId) => {
      const { controller, queryBus } = setup();
      const err = await controller
        .getOrderById({ id: 'o1', customerId } as never)
        .then(
          () => undefined,
          (e: unknown) => e,
        );
      expect(err).toBeInstanceOf(NotFoundException);
      expect((err as Error).message).toBe('Order o1 not found');
      expect(queryBus.execute).not.toHaveBeenCalled();
    },
  );

  it.each(invalid)(
    'GetEventTimeline com customer_id %s devolve vazio sem consultar',
    async (_label, customerId) => {
      const { controller, queryBus } = setup();
      const result = await controller.getEventTimeline({
        correlationId: 'c1',
        customerId,
      } as never);
      expect(result.entries).toEqual([]);
      expect(queryBus.execute).not.toHaveBeenCalled();
    },
  );

  it('customer_id válido vira escopo de cliente nas duas leituras', async () => {
    const { controller, queryBus } = setup();
    await controller.getOrderById({ id: 'o1', customerId: 7 });
    await controller.getEventTimeline({ correlationId: 'c1', customerId: 7 });

    const [byId, timeline] = queryBus.execute.mock.calls.map((c) => c[0]);
    expect(byId).toBeInstanceOf(OrderByIdQuery);
    expect((byId as OrderByIdQuery).scope).toEqual({
      kind: 'customer',
      customerId: 7,
    });
    expect((timeline as EventTimelineQuery).scope).toEqual({
      kind: 'customer',
      customerId: 7,
    });
  });
});
