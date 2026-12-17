import { describe, expect, it, jest } from 'bun:test';
import { HealthResolver } from './health.resolver';

describe('HealthResolver', () => {
  const shutdown = { isDraining: jest.fn().mockReturnValue(false) };

  it('retorna ok quando Postgres e RabbitMQ estão disponíveis', async () => {
    const rabbit = {
      isConnected: jest.fn().mockReturnValue(true),
      dlqDepth: jest.fn().mockResolvedValue(2),
    };
    const prisma = {
      $queryRaw: jest.fn().mockResolvedValue([{ result: 1 }]),
    };
    const outbox = {
      snapshot: jest.fn().mockResolvedValue({ failed: 1, stalePending: 4 }),
    };
    const resolver = new HealthResolver(
      rabbit as never,
      prisma as never,
      outbox as never,
      shutdown as never,
    );

    const result = await resolver.health();

    expect(result.service).toBe('partner');
    expect(result.status).toBe('ok');
    expect(result.dependencies).toEqual([
      { name: 'rabbitmq', status: 'up', details: null },
      { name: 'postgres', status: 'up', details: null },
    ]);
    expect(result.dlqDepth).toBe(2);
    expect(result.outboxFailed).toBe(1);
    expect(result.outboxStalePending).toBe(4);
  });

  it('retorna degraded e preserva o diagnóstico da dependência', async () => {
    const rabbit = {
      isConnected: jest.fn().mockReturnValue(false),
      dlqDepth: jest.fn().mockResolvedValue(null),
    };
    const prisma = {
      $queryRaw: jest.fn().mockRejectedValue(new Error('database unavailable')),
    };
    const outbox = {
      snapshot: jest
        .fn()
        .mockResolvedValue({ failed: null, stalePending: null }),
    };
    const resolver = new HealthResolver(
      rabbit as never,
      prisma as never,
      outbox as never,
      shutdown as never,
    );

    const result = await resolver.health();

    expect(result.status).toBe('degraded');
    expect(result.dependencies).toEqual([
      { name: 'rabbitmq', status: 'down', details: null },
      {
        name: 'postgres',
        status: 'down',
        details: 'database unavailable',
      },
    ]);
    expect(result.dlqDepth).toBeNull();
    expect(result.outboxFailed).toBeNull();
    expect(result.outboxStalePending).toBeNull();
  });

  it('retorna draining durante o shutdown, mesmo com dependências up', async () => {
    const rabbit = {
      isConnected: jest.fn().mockReturnValue(true),
      dlqDepth: jest.fn().mockResolvedValue(0),
    };
    const prisma = { $queryRaw: jest.fn().mockResolvedValue([{ result: 1 }]) };
    const outbox = {
      snapshot: jest.fn().mockResolvedValue({ failed: 0, stalePending: 0 }),
    };
    const resolver = new HealthResolver(
      rabbit as never,
      prisma as never,
      outbox as never,
      { isDraining: () => true } as never,
    );

    const result = await resolver.health();

    expect(result.status).toBe('draining');
  });
});
