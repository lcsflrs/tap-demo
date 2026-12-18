import { afterEach, describe, expect, it, jest } from 'bun:test';
import { status } from '@grpc/grpc-js';
import { HttpException, Logger } from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import { throwError, TimeoutError } from 'rxjs';
import { AuthClient } from './auth.client';
import { PaymentClient } from './payment.client';

/** Formato real do ServiceError do grpc-js: `message` vem com prefixo. */
function grpcError(code: status, details: string) {
  return { code, details, message: `${code} ${status[code]}: ${details}` };
}

function grpcWith(method: string, err: object): ClientGrpc {
  return {
    getService: () => ({ [method]: () => throwError(() => err) }),
  } as unknown as ClientGrpc;
}

async function caught(p: Promise<unknown>): Promise<HttpException> {
  return p.then(
    () => {
      throw new Error('deveria falhar');
    },
    (e: HttpException) => e,
  );
}

describe('mensagens de erro do gRPC sem prefixo do grpc-js (US-23)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('auth: 429 do pedido de código chega com o texto do auth', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = new AuthClient(
      grpcWith(
        'requestEmailOtp',
        grpcError(
          status.RESOURCE_EXHAUSTED,
          'Too many code requests, try again later',
        ),
      ),
    );
    client.onModuleInit();
    const err = await caught(client.requestEmailOtp('a@b.co', 'A'));
    expect(err.getStatus()).toBe(429);
    expect(err.message).toBe('Too many code requests, try again later');
  });

  it('auth: código inválido (400) sem "3 INVALID_ARGUMENT:"', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = new AuthClient(
      grpcWith(
        'verifyEmailOtp',
        grpcError(status.INVALID_ARGUMENT, 'Invalid or expired code'),
      ),
    );
    client.onModuleInit();
    const err = await caught(client.verifyEmailOtp('a@b.co', '000000'));
    expect(err.getStatus()).toBe(400);
    expect(err.message).toBe('Invalid or expired code');
  });

  it('payment: cartão recusado (400) sem prefixo', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = new PaymentClient(
      grpcWith(
        'authenticateCard',
        grpcError(status.INVALID_ARGUMENT, 'card declined'),
      ),
    );
    client.onModuleInit();
    const err = await caught(
      client.authenticateCard(7, { cardId: 'c1', centsAmount: 100 } as never),
    );
    expect(err.getStatus()).toBe(400);
    expect(err.message).toBe('card declined');
  });
});

describe('timeout do rxjs no gateway vira 504, não 500 (US-23)', () => {
  it('auth', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = new AuthClient(
      grpcWith('requestEmailOtp', new TimeoutError()),
    );
    client.onModuleInit();
    const err = await caught(client.requestEmailOtp('a@b.co', 'A'));
    expect(err.getStatus()).toBe(504);
  });

  it('payment', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const client = new PaymentClient(
      grpcWith('authenticateCard', new TimeoutError()),
    );
    client.onModuleInit();
    const err = await caught(
      client.authenticateCard(7, { cardId: 'c1', centsAmount: 100 } as never),
    );
    expect(err.getStatus()).toBe(504);
  });
});
