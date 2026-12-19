import { describe, expect, it } from 'bun:test';
import { status } from '@grpc/grpc-js';
import {
  ArgumentsHost,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { firstValueFrom } from 'rxjs';
import { GrpcExceptionFilter } from './grpc-exception.filter';

describe('GrpcExceptionFilter — 503 (US-22)', () => {
  it('ServiceUnavailableException vira UNAVAILABLE', async () => {
    const err = await firstValueFrom(
      new GrpcExceptionFilter().catch(
        new ServiceUnavailableException('product catalog unavailable'),
        {} as ArgumentsHost,
      ),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toEqual({
      code: status.UNAVAILABLE,
      message: 'product catalog unavailable',
    });
  });

  it('PreconditionFailedException vira FAILED_PRECONDITION com o motivo (US-30b)', async () => {
    const err = await firstValueFrom(
      new GrpcExceptionFilter().catch(
        new PreconditionFailedException('FICHA_EXPIRED'),
        {} as ArgumentsHost,
      ),
    ).then(
      () => undefined,
      (e: unknown) => e,
    );
    expect(err).toEqual({
      code: status.FAILED_PRECONDITION,
      message: 'FICHA_EXPIRED',
    });
  });
});
