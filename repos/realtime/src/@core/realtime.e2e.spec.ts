import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { buildDomainEventEnvelope } from '@tap/kernel/application';
import { RabbitmqService } from '@tap/kernel/infrastructure';
import { createClient, type Client } from 'graphql-ws';
import WebSocket from 'ws';
import {
  orderCreated,
  partnerEvent,
  paymentFailed,
} from '../application/event-stream/event-stream.fixtures';
import { tokenFor } from '../test-support/jwt';
import { AppModule } from './app.module';

/*
 * Ponta a ponta da fiação (ADR-013): AppModule real, só o RabbitmqService
 * trocado por um fake que entrega envelopes ao handler do consumer.
 */
type Handler = (msg: unknown, routingKey: string) => Promise<void>;
// Um handler por app (os dois describes sobem um AppModule cada).
const handlers: Handler[] = [];
const fakeRabbit = {
  subscribe: async (_queue: string, _keys: string[], handler: Handler) => {
    handlers.push(handler);
  },
  isConnected: () => true,
  dlqDepth: async () => 0,
  stopConsuming: async () => undefined,
};

process.env.REALTIME_MONITOR_ENABLED = 'false';
process.env.HEALTH_POLL_MS = '3600000';
process.env.SHUTDOWN_TIMEOUT_MS = '1000';
process.env.REALTIME_MAX_SUBSCRIPTIONS_PER_CONNECTION = '2';

let app: INestApplication;
let wsUrl: string;
let httpUrl: string;
const clients: Client[] = [];

function client(connectionParams?: Record<string, unknown>) {
  const c = createClient({
    url: wsUrl,
    webSocketImpl: WebSocket,
    connectionParams,
    lazy: true,
    retryAttempts: 0,
  });
  clients.push(c);
  return c;
}

type Result = { data?: Record<string, unknown>; errors?: unknown[] };

/** Assina e coleta até `count` resultados, erro de protocolo ou timeout. */
function collect(c: Client, query: string, count: number, ms = 1500) {
  return new Promise<{ results: Result[]; error?: unknown }>((resolve) => {
    const results: Result[] = [];
    let unsubscribe = () => {};
    const done = (error?: unknown) => {
      clearTimeout(timer);
      unsubscribe();
      resolve({ results, error });
    };
    const timer = setTimeout(() => done(), ms);
    unsubscribe = c.subscribe(
      { query },
      {
        next: (r) => {
          results.push(r as Result);
          if (results.length >= count) done();
        },
        error: (e) => done(e),
        complete: () => done(),
      },
    );
  });
}

async function publish(routingKey: string, payload: unknown) {
  const envelope = buildDomainEventEnvelope({
    eventId: randomUUID(),
    eventType: routingKey,
    eventVersion: 1,
    occurredAt: new Date(),
    producer: routingKey.split('.')[0],
    correlationId: `corr-${Math.random()}`,
    payload,
  });
  for (const handler of handlers) await handler(envelope, routingKey);
}

const EVENTS =
  'subscription { domainEvents { eventType payloadJson metadataJson } }';

beforeAll(async () => {
  const moduleRef = await Test.createTestingModule({
    imports: [AppModule],
  })
    .overrideProvider(RabbitmqService)
    .useValue(fakeRabbit)
    .compile();
  // Como no main.ts: conexões abertas não seguram o close.
  app = moduleRef.createNestApplication({ forceCloseConnections: true });
  await app.listen(0, '127.0.0.1');
  const { port } = app.getHttpServer().address() as { port: number };
  wsUrl = `ws://127.0.0.1:${port}/graphql`;
  httpUrl = `http://127.0.0.1:${port}/graphql`;
});

afterAll(async () => {
  await Promise.all(clients.map((c) => c.dispose()));
  // Conexão recusada com 4403 deixa o socket do servidor esperando o close
  // do cliente até o closeTimeout do `ws` (30 s), e o dispose do graphql-ws
  // espera por ela. Em produção o prazo do shutdown (US-26) cobre isso.
  await Promise.race([
    app?.close(),
    new Promise((resolve) => setTimeout(resolve, 2_000)),
  ]);
});

describe('realtime ponta a ponta (ADR-013)', () => {
  it('AC1: sem token, o handshake fecha com 4403 (inclusive health)', async () => {
    const { error } = await collect(
      client(),
      'subscription { serviceHealthChanged { service } }',
      1,
    );
    expect((error as { code?: number })?.code).toBe(4403);
  });

  it('AC1: token inválido fecha com 4403', async () => {
    const { error } = await collect(
      client({ authorization: 'Bearer x.y.z' }),
      EVENTS,
      1,
    );
    expect((error as { code?: number })?.code).toBe(4403);
  });

  it('AC2/AC4: cliente vê só o próprio pedido, redigido', async () => {
    const ana = client({ authorization: `Bearer ${tokenFor(7)}` });
    const bia = client({ authorization: `Bearer ${tokenFor(8)}` });
    const anaP = collect(ana, EVENTS, 2);
    const biaP = collect(bia, EVENTS, 1, 1200);
    await new Promise((r) => setTimeout(r, 300));
    await publish('order.created', orderCreated);
    await publish('payment.failed', paymentFailed);
    await publish('operation.seller-selected', partnerEvent);
    const [anaR, biaR] = await Promise.all([anaP, biaP]);
    const types = anaR.results.map(
      (r) => (r.data?.domainEvents as { eventType: string }).eventType,
    );
    expect(types).toEqual(['order.created', 'payment.failed']);
    const payloads = anaR.results.map(
      (r) => (r.data?.domainEvents as { payloadJson: string }).payloadJson,
    );
    expect(payloads.join()).not.toContain('customerId');
    expect(payloads.join()).not.toContain('4111');
    expect(
      (anaR.results[0].data?.domainEvents as { metadataJson: unknown })
        .metadataJson,
    ).toBeNull();
    expect(biaR.results).toEqual([]);
  });

  it('AC3: scope ALL com a flag desligada responde MONITOR_DISABLED', async () => {
    const { results } = await collect(
      client({ authorization: `Bearer ${tokenFor(7)}` }),
      'subscription { domainEvents(scope: ALL) { eventId } }',
      1,
    );
    const err = results[0]?.errors?.[0] as {
      message: string;
      extensions?: { code?: string };
    };
    expect(err.extensions?.code).toBe('MONITOR_DISABLED');
    expect(err.message).toContain('REALTIME_MONITOR_ENABLED');
  });

  it('limite por conexão responde TOO_MANY_SUBSCRIPTIONS', async () => {
    const c = client({ authorization: `Bearer ${tokenFor(9)}` });
    const subs = [collect(c, EVENTS, 1, 800), collect(c, EVENTS, 1, 800)];
    await new Promise((r) => setTimeout(r, 300));
    const third = await collect(c, EVENTS, 1, 800);
    await Promise.all(subs);
    const errors = third.error as { extensions?: { code?: string } }[];
    expect(errors?.[0]?.extensions?.code).toBe('TOO_MANY_SUBSCRIPTIONS');
  });

  it('HTTP: servicesHealth exige Bearer; health segue público', async () => {
    const post = (query: string, token?: string) =>
      fetch(httpUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ query }),
      }).then((r) => r.json() as Promise<Result>);
    const anon = await post('{ servicesHealth { service } }');
    expect(
      (anon.errors?.[0] as { extensions?: { code?: string } }).extensions?.code,
    ).toBe('UNAUTHENTICATED');
    const ok = await post('{ servicesHealth { service } }', tokenFor(7));
    expect(ok.errors).toBeUndefined();
    const health = await post('{ health { service } }');
    expect(health.errors).toBeUndefined();
  });
});

describe('monitor com REALTIME_MONITOR_ENABLED=true (AC3)', () => {
  let monitorApp: INestApplication;
  let monitorUrl: string;

  beforeAll(async () => {
    process.env.REALTIME_MONITOR_ENABLED = 'true';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(RabbitmqService)
      .useValue(fakeRabbit)
      .compile();
    monitorApp = moduleRef.createNestApplication({
      forceCloseConnections: true,
    });
    await monitorApp.listen(0, '127.0.0.1');
    const { port } = monitorApp.getHttpServer().address() as { port: number };
    monitorUrl = `ws://127.0.0.1:${port}/graphql`;
    process.env.REALTIME_MONITOR_ENABLED = 'false';
  });

  afterAll(async () => {
    await Promise.race([
      monitorApp?.close(),
      new Promise((resolve) => setTimeout(resolve, 2_000)),
    ]);
  });

  it('scope ALL recebe tudo, inclusive sem dono, com payload completo', async () => {
    const c = createClient({
      url: monitorUrl,
      webSocketImpl: WebSocket,
      connectionParams: { authorization: `Bearer ${tokenFor(1)}` },
      lazy: true,
      retryAttempts: 0,
    });
    clients.push(c);
    const pending = collect(
      c,
      'subscription { domainEvents(scope: ALL) { eventType payloadJson } }',
      2,
    );
    await new Promise((r) => setTimeout(r, 300));
    await publish('operation.seller-selected', partnerEvent);
    await publish('payment.failed', paymentFailed);
    const { results } = await pending;
    const events = results.map(
      (r) => r.data?.domainEvents as { eventType: string; payloadJson: string },
    );
    expect(events.map((e) => e.eventType)).toEqual([
      'operation.seller-selected',
      'payment.failed',
    ]);
    expect(events[1].payloadJson).toContain('4111');
  });
});
