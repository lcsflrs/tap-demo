import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Logger,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { GraphQLError } from 'graphql';
import { Observable, of, throwError } from 'rxjs';
import { FichaStatusGql } from '../../application/ficha/dto/ficha.models';
import {
  OrderFailurePhase,
  OrderStatus,
} from '../../application/order/dto/order.model';
import { OrderClient } from './order.client';

const FICHA = {
  id: 'f1',
  code: 'ABCD2345',
  shopId: 1,
  status: 'AWAITING_REDEEM',
  totalInCents: 1100,
  installments: 1,
  expiresAt: '2026-12-20T12:00:00.000Z',
  items: [
    {
      productId: 'brahma',
      productName: 'Brahma',
      quantity: 2,
      unitPriceInCents: 550,
    },
  ],
};

function clientWith(
  methods: Record<string, (req: unknown) => Observable<unknown>>,
) {
  const service = Object.fromEntries(
    Object.entries(methods).map(([name, fn]) => [name, jest.fn(fn)]),
  );
  const client = new OrderClient({
    getService: () => service,
  } as unknown as ClientGrpc);
  client.onModuleInit();
  return { client, service };
}

function grpcError(code: status, details: string) {
  return throwError(() => ({
    code,
    details,
    message: `${code} X: ${details}`,
  }));
}

async function caught(promise: Promise<unknown>): Promise<unknown> {
  return promise.then(
    () => undefined,
    (e: unknown) => e,
  );
}

describe('OrderClient — ficha (US-30b, ADR-016)', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => jest.restoreAllMocks());

  it('createFicha manda o dono do token, produto e quantidade, e mapeia a resposta', async () => {
    const { client, service } = clientWith({ createFicha: () => of(FICHA) });
    const ficha = await client.createFicha(7, {
      shopId: 1,
      installments: 1,
      idempotencyKey: 'chave-0001',
      items: [{ productId: 'brahma', quantity: 2 }],
    });
    expect(service.createFicha).toHaveBeenCalledWith({
      customerId: 7,
      shopId: 1,
      installments: 1,
      idempotencyKey: 'chave-0001',
      items: [{ productId: 'brahma', quantity: 2 }],
    });
    expect(ficha.status).toBe(FichaStatusGql.AWAITING_REDEEM);
    expect(ficha.expiresAt).toEqual(new Date('2026-12-20T12:00:00.000Z'));
    expect(ficha.orderId).toBeNull();
    expect(ficha.correlationId).toBeNull();
  });

  it('createFicha: INVALID_ARGUMENT vira 400 e ALREADY_EXISTS vira 409', async () => {
    const bad = clientWith({
      createFicha: () =>
        grpcError(
          status.INVALID_ARGUMENT,
          'product x is not offered by shop 1',
        ),
    });
    const err = await caught(
      bad.client.createFicha(7, {
        shopId: 1,
        installments: 1,
        idempotencyKey: 'k-0000001',
        items: [],
      }),
    );
    expect(err).toBeInstanceOf(BadRequestException);
    expect((err as Error).message).toBe('product x is not offered by shop 1');

    const dup = clientWith({
      createFicha: () => grpcError(status.ALREADY_EXISTS, 'x'),
    });
    expect(
      await caught(
        dup.client.createFicha(7, {
          shopId: 1,
          installments: 1,
          idempotencyKey: 'k-0000001',
          items: [],
        }),
      ),
    ).toBeInstanceOf(ConflictException);
  });

  it('ficha(id): NOT_FOUND vira FICHA_NOT_FOUND, sem ecoar o id', async () => {
    const { client } = clientWith({
      getFicha: () => grpcError(status.NOT_FOUND, 'FICHA_NOT_FOUND'),
    });
    const err = await caught(client.ficha(7, 'f-secreta'));
    expect(err).toBeInstanceOf(GraphQLError);
    expect((err as GraphQLError).extensions.code).toBe('FICHA_NOT_FOUND');
    expect((err as Error).message).not.toContain('f-secreta');
  });

  it('redeemFicha: motivos da recusa chegam com extensions.code estável', async () => {
    for (const [code, details] of [
      [status.NOT_FOUND, 'FICHA_NOT_FOUND'],
      [status.FAILED_PRECONDITION, 'FICHA_EXPIRED'],
      [status.FAILED_PRECONDITION, 'FICHA_WRONG_SHOP'],
    ] as const) {
      const { client } = clientWith({
        redeemFicha: () => grpcError(code, details),
      });
      const err = await caught(
        client.redeemFicha('op-9', { code: 'ABCD2345', shopId: 1 }),
      );
      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe(details);
    }
  });

  it('redeemFicha: FAILED_PRECONDITION desconhecido vira 502 sem ecoar', async () => {
    const { client } = clientWith({
      redeemFicha: () =>
        grpcError(status.FAILED_PRECONDITION, 'segredo interno'),
    });
    const err = await caught(
      client.redeemFicha('op-9', { code: 'ABCD2345', shopId: 1 }),
    );
    expect(err).toBeInstanceOf(BadGatewayException);
    expect((err as Error).message).not.toContain('segredo');
  });

  it('redeemFicha manda o operador e devolve o pedido; order fora vira 503', async () => {
    const ok = clientWith({
      redeemFicha: () =>
        of({
          fichaId: 'f1',
          orderId: 'o1',
          correlationId: 'c1',
          totalInCents: 1100,
          alreadyRedeemed: false,
          items: FICHA.items,
          orderStatus: 'PROCESSING',
        }),
    });
    const redeemed = await ok.client.redeemFicha('op-9', {
      code: 'abcd-2345',
      shopId: 1,
    });
    expect(ok.service.redeemFicha).toHaveBeenCalledWith({
      code: 'abcd-2345',
      shopId: 1,
      operatorSubject: 'op-9',
    });
    expect(redeemed).toEqual({
      fichaId: 'f1',
      orderId: 'o1',
      correlationId: 'c1',
      totalInCents: 1100,
      alreadyRedeemed: false,
      items: FICHA.items,
      orderStatus: OrderStatus.PROCESSING,
      failurePhase: null,
      failureReason: null,
    });

    const down = clientWith({
      redeemFicha: () => grpcError(status.UNAVAILABLE, 'x'),
    });
    expect(
      await caught(
        down.client.redeemFicha('op-9', { code: 'ABCD2345', shopId: 1 }),
      ),
    ).toBeInstanceOf(ServiceUnavailableException);
  });

  it('counterFicha: itens e estado do pedido; não lida e outra loja têm código estável', async () => {
    const ok = clientWith({
      getCounterFicha: () =>
        of({
          fichaId: 'f1',
          orderId: 'o1',
          correlationId: 'c1',
          totalInCents: 1100,
          alreadyRedeemed: true,
          items: FICHA.items,
          orderStatus: 'FAILED',
          failurePhase: 'PAYMENT',
          failureReason: 'declined',
        }),
    });
    const view = await ok.client.counterFicha({ code: 'ABCD2345', shopId: 1 });
    expect(ok.service.getCounterFicha).toHaveBeenCalledWith({
      code: 'ABCD2345',
      shopId: 1,
    });
    expect(view.orderStatus).toBe(OrderStatus.FAILED);
    expect(view.failurePhase).toBe(OrderFailurePhase.PAYMENT);
    expect(view.failureReason).toBe('declined');
    expect(view.items).toEqual(FICHA.items);

    for (const [code, details] of [
      [status.FAILED_PRECONDITION, 'FICHA_NOT_REDEEMED'],
      [status.FAILED_PRECONDITION, 'FICHA_WRONG_SHOP'],
      [status.NOT_FOUND, 'FICHA_NOT_FOUND'],
    ] as const) {
      const { client } = clientWith({
        getCounterFicha: () => grpcError(code, details),
      });
      const err = await caught(
        client.counterFicha({ code: 'ABCD2345', shopId: 1 }),
      );
      expect(err).toBeInstanceOf(GraphQLError);
      expect((err as GraphQLError).extensions.code).toBe(details);
    }
  });
});
