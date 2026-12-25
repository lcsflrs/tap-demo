import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { AuthWorkerIdentityGrpcClient } from '../src/infrastructure/clients/auth-worker-identity.grpc-client';
import { failureOf } from './failure-of';
import { workerIdentityServer } from './worker-identity-server';

describe('WorkerIdentityGateway gRPC', () => {
  const url = process.env.AUTH_GRPC_URL;
  const deadline = process.env.AUTH_GRPC_DEADLINE_MS;
  let server: Awaited<ReturnType<typeof workerIdentityServer>>;
  let client: AuthWorkerIdentityGrpcClient;

  beforeAll(async () => {
    server = await workerIdentityServer();
    process.env.AUTH_GRPC_URL = server.url;
    delete process.env.AUTH_GRPC_DEADLINE_MS;
    client = new AuthWorkerIdentityGrpcClient();
  });

  afterAll(() => {
    client?.onModuleDestroy();
    server?.close();
    if (url === undefined) delete process.env.AUTH_GRPC_URL;
    else process.env.AUTH_GRPC_URL = url;
    if (deadline === undefined) delete process.env.AUTH_GRPC_DEADLINE_MS;
    else process.env.AUTH_GRPC_DEADLINE_MS = deadline;
  });

  it('transporta o subject opaco e aplica deadline padrão de cinco segundos', async () => {
    const id = Id.generate();
    const startedAt = Date.now();
    expect(await client.exists(id)).toBe(true);
    expect(server.requests).toHaveLength(1);
    expect(server.requests[0].authSubjectId).toBe(id.toJSON());
    expect(server.requests[0].deadline - startedAt).toBeGreaterThan(4500);
    expect(server.requests[0].deadline - Date.now()).toBeLessThanOrEqual(5100);
  });

  it('somente false e NOT_FOUND confirmam ausência', async () => {
    expect(await client.exists(new Id('missing'))).toBe(false);
    expect(await client.exists(new Id('not-found'))).toBe(false);
    expect(await failureOf(client.exists(new Id('invalid')))).toBeInstanceOf(
      BadRequestException,
    );
    expect(
      await failureOf(client.exists(new Id('unavailable'))),
    ).toBeInstanceOf(ServiceUnavailableException);
    expect(await failureOf(client.exists(new Id('deadline')))).toBeInstanceOf(
      GatewayTimeoutException,
    );
    expect(await failureOf(client.exists(new Id('empty')))).toBeInstanceOf(
      BadGatewayException,
    );
  });

  it('encerra uma chamada sem resposta no deadline configurado, sem retry', async () => {
    process.env.AUTH_GRPC_DEADLINE_MS = '300';
    const short = new AuthWorkerIdentityGrpcClient();
    const before = server.requests.length;
    try {
      expect(await failureOf(short.exists(new Id('timeout')))).toBeInstanceOf(
        GatewayTimeoutException,
      );
      expect(server.requests.length - before).toBe(1);
    } finally {
      short.onModuleDestroy();
    }
  });
});
