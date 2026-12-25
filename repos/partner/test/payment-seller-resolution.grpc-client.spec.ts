import { status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  NotFoundException,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { PaymentServiceServer } from '@tap/contracts/payment/v1';
import { Id } from '@tap/kernel/domain';
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from 'bun:test';
import { rejects } from 'node:assert/strict';
import { PaymentSellerResolutionGrpcClient } from '../src/infrastructure/clients/payment-seller-resolution.grpc-client';
import { startSellerResolutionServer } from './seller-resolution-server';

describe('Contrato gRPC de partner com tap.payment.v1.PaymentService/ResolveSeller', () => {
  let stop: () => void;
  let client: PaymentSellerResolutionGrpcClient;
  let reply: PaymentServiceServer['resolveSeller'];
  let requests: { sellerId: string }[];
  let deadline: number;

  beforeAll(async () => {
    stop = await startSellerResolutionServer((call, callback) => {
      requests.push(call.request);
      deadline = Number(call.getDeadline());
      reply(call, callback);
    });
    client = new PaymentSellerResolutionGrpcClient();
  });

  beforeEach(() => {
    requests = [];
    reply = (call, callback) => callback(null, call.request);
  });

  afterAll(() => {
    client?.onModuleDestroy();
    stop?.();
  });

  it('envia somente o ID e aplica prazo padrão de cinco segundos', async () => {
    const id = Id.generate();
    const started = Date.now();
    expect(await client.resolve(id)).toEqual({ sellerId: id });
    expect(requests).toEqual([{ sellerId: id.toJSON() }]);
    expect(deadline - started).toBeGreaterThan(4_500);
    expect(deadline - started).toBeLessThan(5_500);
  });

  for (const [code, exception] of [
    [status.INVALID_ARGUMENT, BadRequestException],
    [status.NOT_FOUND, NotFoundException],
    [status.FAILED_PRECONDITION, PreconditionFailedException],
    [status.UNAVAILABLE, ServiceUnavailableException],
    [status.DEADLINE_EXCEEDED, GatewayTimeoutException],
    [status.INTERNAL, BadGatewayException],
  ] as const) {
    it(
      'classifica ' +
        status[code] +
        ' sem expor detalhes nem repetir a chamada',
      async () => {
        reply = (_, callback) => callback({ code, details: 'private detail' });
        await rejects(
          client.resolve(Id.generate()),
          (error) =>
            error instanceof exception &&
            !error.message.includes('private detail'),
        );
        expect(requests).toHaveLength(1);
      },
    );
  }

  it('recusa uma resposta OK sem identidade', async () => {
    reply = (_, callback) => callback(null, { sellerId: '' });
    await rejects(client.resolve(Id.generate()), BadGatewayException);
  });

  it('encerra pelo prazo configurado quando o servidor não responde', async () => {
    process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS = '250';
    const short = new PaymentSellerResolutionGrpcClient();
    try {
      reply = () => {};
      const started = Date.now();
      await rejects(short.resolve(Id.generate()), GatewayTimeoutException);
      expect(requests).toHaveLength(1);
      expect(deadline - started).toBeLessThan(500);
    } finally {
      short.onModuleDestroy();
      delete process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS;
    }
  }, 2_000);
});
