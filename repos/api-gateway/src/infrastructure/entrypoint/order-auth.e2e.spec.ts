import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHmac } from 'node:crypto';
import { status } from '@grpc/grpc-js';
import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { INestApplication } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { GraphQLModule } from '@nestjs/graphql';
import { Test } from '@nestjs/testing';
import type {
  CreateOrderRequest,
  GetEventTimelineRequest,
  GetOrderByIdRequest,
} from '@tap/contracts/order/v1';
import request from 'supertest';
import { Observable, of, throwError } from 'rxjs';
import { GatewayAuthModule } from '../auth/gateway-auth.module';
import { OrderClient } from '../clients/order.client';
import { AllExceptionsFilter } from '../filters/all-exceptions.filter';
import { EventTimelineResolver } from './event-timeline.resolver';
import { OrderResolver } from './order.resolver';

const SECRET = 'us21-test-secret';
const A = 101;
const B = 202;

function sign(claims: Record<string, unknown>, secret = SECRET): string {
  const enc = (v: object) =>
    Buffer.from(JSON.stringify(v)).toString('base64url');
  const data = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(claims)}`;
  const sig = createHmac('sha256', secret).update(data).digest('base64url');
  return `${data}.${sig}`;
}

function tokenFor(customerId: number, expInSeconds = 3600): string {
  return sign({
    iss: 'tap-auth',
    sub: String(customerId),
    exp: Math.floor(Date.now() / 1000) + expInSeconds,
  });
}

/**
 * Faz o papel do `order` no fio: guarda o dono de cada pedido e aplica a regra
 * de dono como o serviço real (NOT_FOUND para alheio; timeline vazia).
 */
class FakeOrderService {
  readonly created: CreateOrderRequest[] = [];
  private readonly owners = new Map<string, number>();

  createOrder(req: CreateOrderRequest): Observable<unknown> {
    this.created.push(req);
    const id = `order-${this.created.length}`;
    this.owners.set(id, req.customerId);
    return of({
      id,
      status: 'PROCESSING',
      totalInCents: 1000,
      correlationId: `corr-${id}`,
    });
  }

  getOrderById(req: GetOrderByIdRequest): Observable<unknown> {
    if (this.owners.get(req.id) !== req.customerId) {
      return throwError(() => ({
        code: status.NOT_FOUND,
        details: `Order ${req.id} not found`,
      }));
    }
    return of({
      id: req.id,
      status: 'PROCESSING',
      totalInCents: 1000,
      installments: 1,
    });
  }

  getEventTimeline(req: GetEventTimelineRequest): Observable<unknown> {
    const orderId = req.correlationId.replace('corr-', '');
    if (this.owners.get(orderId) !== req.customerId) return of({ entries: [] });
    return of({
      entries: [
        {
          eventId: 'e1',
          eventType: 'order.created',
          eventVersion: 1,
          producer: 'order-service',
          correlationId: req.correlationId,
          occurredAt: new Date(0).toISOString(),
          payloadJson: '{}',
          orderId,
        },
      ],
    });
  }
}

const CREATE = `mutation($input: CreateOrderInput!) {
  createOrder(input: $input) { id correlationId }
}`;
const BY_ID = `query($id: String!) { orderById(id: $id) { id } }`;
const TIMELINE = `query($c: String!) { eventTimeline(correlationId: $c) { eventId orderId } }`;

function orderInput(extra: Record<string, unknown> = {}) {
  return {
    shopId: 1,
    installments: 1,
    idempotencyKey: 'k-1',
    items: [
      {
        quantity: 1,
        productPriceInCents: 1000,
        shopProduct: { id: 'p1', name: 'P', shopId: 1, priceInCents: 1000 },
      },
    ],
    ...extra,
  };
}

describe('Operações de pedido no gateway — autenticação e dono (US-21)', () => {
  let app: INestApplication;
  let fake: FakeOrderService;
  const previousSecret = process.env.AUTH_JWT_SECRET;

  beforeAll(async () => {
    process.env.AUTH_JWT_SECRET = SECRET;
    fake = new FakeOrderService();
    const moduleRef = await Test.createTestingModule({
      imports: [
        GraphQLModule.forRoot<ApolloDriverConfig>({
          driver: ApolloDriver,
          autoSchemaFile: true,
          context: ({ req }: { req: unknown }) => ({ req }),
        }),
        GatewayAuthModule,
      ],
      providers: [
        OrderResolver,
        EventTimelineResolver,
        OrderClient,
        {
          provide: 'ORDER_GRPC',
          useValue: { getService: () => fake },
        },
        { provide: APP_FILTER, useClass: AllExceptionsFilter },
      ],
    }).compile();
    app = moduleRef.createNestApplication({ logger: false });
    await app.init();
  });

  afterAll(async () => {
    await app?.close();
    if (previousSecret === undefined) delete process.env.AUTH_JWT_SECRET;
    else process.env.AUTH_JWT_SECRET = previousSecret;
  });

  async function gql(
    query: string,
    variables: Record<string, unknown>,
    token?: string,
  ) {
    const req = request(app.getHttpServer()).post('/graphql');
    if (token !== undefined) req.set('Authorization', `Bearer ${token}`);
    const res = await req.send({ query, variables });
    const error = res.body.errors?.[0] as
      | { message: string; extensions?: { code?: string; status?: number } }
      | undefined;
    return { data: res.body.data, error };
  }

  describe('AC1 — sem token, token inválido ou expirado', () => {
    const cases: [string, string | undefined][] = [
      ['sem Authorization', undefined],
      [
        'assinatura de outro segredo',
        sign({ iss: 'tap-auth', sub: '1', exp: 9e9 }, 'outro'),
      ],
      ['token expirado', tokenFor(A, -60)],
      ['lixo', 'abc'],
    ];
    for (const [label, token] of cases) {
      it(`${label}: as três operações devolvem UNAUTHENTICATED`, async () => {
        const before = fake.created.length;
        for (const [query, variables] of [
          [CREATE, { input: orderInput() }],
          [BY_ID, { id: 'order-1' }],
          [TIMELINE, { c: 'corr-order-1' }],
        ] as const) {
          const { error } = await gql(query, variables, token);
          expect(error?.extensions?.code).toBe('UNAUTHENTICATED');
        }
        expect(fake.created.length).toBe(before);
      });
    }
  });

  it('AC2/AC5 — createOrder usa o customerId do token e a chave de idempotência', async () => {
    const { data, error } = await gql(
      CREATE,
      { input: orderInput() },
      tokenFor(A),
    );
    expect(error).toBeUndefined();
    expect(data.createOrder.id).toBeDefined();
    const sent = fake.created.at(-1)!;
    expect(sent.customerId).toBe(A);
    expect(sent.idempotencyKey).toBe('k-1');
  });

  it('AC2 — customerId igual ao do token no input é aceito', async () => {
    const { error } = await gql(
      CREATE,
      { input: orderInput({ customerId: A }) },
      tokenFor(A),
    );
    expect(error).toBeUndefined();
    expect(fake.created.at(-1)!.customerId).toBe(A);
  });

  it('AC2 — customerId diferente do token é rejeitado com FORBIDDEN, sem chamar o order', async () => {
    const before = fake.created.length;
    const { error } = await gql(
      CREATE,
      { input: orderInput({ customerId: B }) },
      tokenFor(A),
    );
    expect(error?.extensions?.code).toBe('FORBIDDEN');
    expect(fake.created.length).toBe(before);
  });

  it('AC3 — B lendo o pedido de A recebe o mesmo erro de um id inexistente', async () => {
    const created = await gql(CREATE, { input: orderInput() }, tokenFor(A));
    const id = created.data.createOrder.id as string;

    const own = await gql(BY_ID, { id }, tokenFor(A));
    expect(own.data.orderById.id).toBe(id);

    const alheio = await gql(BY_ID, { id }, tokenFor(B));
    const inexistente = await gql(BY_ID, { id: 'nao-existe' }, tokenFor(B));
    // O driver Apollo do Nest só nomeia 400/401/403 em `code`; o 404 vai em `status`.
    expect(alheio.error?.extensions?.status).toBe(404);
    expect(alheio.error?.message).toBe('Order not found');
    expect(alheio.error).toEqual(inexistente.error);
    expect(alheio.error?.message).not.toContain(id);
  });

  it('AC4 — timeline de A pedida por B volta vazia', async () => {
    const created = await gql(CREATE, { input: orderInput() }, tokenFor(A));
    const c = created.data.createOrder.correlationId as string;

    const own = await gql(TIMELINE, { c }, tokenFor(A));
    expect(own.data.eventTimeline).toHaveLength(1);

    const alheio = await gql(TIMELINE, { c }, tokenFor(B));
    expect(alheio.error).toBeUndefined();
    expect(alheio.data.eventTimeline).toEqual([]);
  });
});
