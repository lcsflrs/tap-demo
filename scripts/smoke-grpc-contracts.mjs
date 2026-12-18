/**
 * Smoke test for @tap/contracts gRPC wiring (US-08).
 * Requires order (:50052) and api-gateway (:4001) running.
 * O gateway exige JWT (US-21): o script assina tokens de teste com
 * AUTH_JWT_SECRET (mesmo fallback de dev do auth) para os clientes A e B.
 */
import { createHmac } from 'node:crypto';
import { createRequire } from 'node:module';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const grpc = require('@grpc/grpc-js');
const protoLoader = require('@grpc/proto-loader');

const __dirname = dirname(fileURLToPath(import.meta.url));
const repoRoot = join(__dirname, '..');

const { resolveOrderProtoPath } = require(
  join(repoRoot, 'repos/contracts/dist/proto-path.js'),
);

const API_URL = process.env.API_GATEWAY_URL ?? 'http://localhost:4001/graphql';
const ORDER_GRPC_URL = process.env.ORDER_GRPC_URL ?? 'localhost:50052';
const AUTH_JWT_SECRET =
  process.env.AUTH_JWT_SECRET ?? 'dev-auth-jwt-secret-change-me';
const CUSTOMER_A = 1;
const CUSTOMER_B = 2;

/** JWT HS256 com as claims que o GatewayJwtService confere. */
function tokenFor(customerId) {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const data = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({
    iss: 'tap-auth',
    sub: String(customerId),
    exp: Math.floor(Date.now() / 1000) + 300,
  })}`;
  const sig = createHmac('sha256', AUTH_JWT_SECRET)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

const CREATE_ORDER_MUTATION = `
  mutation CreateOrder($input: CreateOrderInput!) {
    createOrder(input: $input) {
      id
      status
      totalInCents
      correlationId
    }
  }
`;

const ORDER_BY_ID_QUERY = `
  query OrderById($id: String!) {
    orderById(id: $id) {
      id
      status
      totalInCents
      installments
    }
  }
`;

const EVENT_TIMELINE_QUERY = `
  query EventTimeline($correlationId: String!) {
    eventTimeline(correlationId: $correlationId) {
      eventId
      eventType
      correlationId
    }
  }
`;

function loadOrderClient() {
  const protoPath = resolveOrderProtoPath();
  const packageDefinition = protoLoader.loadSync(protoPath, {
    keepCase: false,
    enums: String,
  });
  const proto = grpc.loadPackageDefinition(packageDefinition);
  const OrderService = proto.tap.order.v1.OrderService;
  return new OrderService(ORDER_GRPC_URL, grpc.credentials.createInsecure());
}

function grpcCreateOrder(client) {
  return new Promise((resolve, reject) => {
    client.createOrder(
      {
        customerId: 1,
        shopId: 1,
        installments: 1,
        items: [
          {
            quantity: 1,
            productPriceInCents: 1000,
            shopProduct: {
              id: 'prod-smoke-1',
              name: 'Smoke Product',
              shopId: 1,
              priceInCents: 1000,
            },
          },
        ],
      },
      (err, response) => {
        if (err) reject(err);
        else resolve(response);
      },
    );
  });
}

async function graphqlRaw(query, variables, customerId) {
  const headers = { 'Content-Type': 'application/json' };
  if (customerId) headers.Authorization = `Bearer ${tokenFor(customerId)}`;
  const res = await fetch(API_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({ query, variables }),
  });
  return res.json();
}

async function graphqlRequest(query, variables, customerId = CUSTOMER_A) {
  const body = await graphqlRaw(query, variables, customerId);
  if (body.errors?.length) {
    throw new Error(body.errors.map((e) => e.message).join('; '));
  }
  return body.data;
}

async function main() {
  console.log('==> proto-path:', resolveOrderProtoPath());

  const client = loadOrderClient();
  const grpcResponse = await grpcCreateOrder(client);
  console.log('==> gRPC createOrder OK:', {
    id: grpcResponse.id,
    status: grpcResponse.status,
    totalInCents: grpcResponse.totalInCents,
    correlationId: grpcResponse.correlationId,
  });

  if (!grpcResponse.totalInCents || !grpcResponse.correlationId) {
    throw new Error('camelCase fields missing on gRPC response');
  }

  const input = {
    shopId: 1,
    installments: 1,
    items: [
      {
        quantity: 1,
        productPriceInCents: 1500,
        shopProduct: {
          id: 'prod-smoke-2',
          name: 'Smoke Product BFF',
          shopId: 1,
          priceInCents: 1500,
        },
      },
    ],
  };

  const created = await graphqlRequest(CREATE_ORDER_MUTATION, { input });
  console.log('==> GraphQL createOrder OK:', created.createOrder);

  const order = await graphqlRequest(ORDER_BY_ID_QUERY, {
    id: created.createOrder.id,
  });
  console.log('==> GraphQL orderById OK:', order.orderById);

  const timeline = await graphqlRequest(EVENT_TIMELINE_QUERY, {
    correlationId: created.createOrder.correlationId,
  });
  console.log(
    '==> GraphQL eventTimeline OK:',
    timeline.eventTimeline.length,
    'entries',
  );

  // US-21: sem token, nega; B não lê o pedido nem o fluxo de A.
  const anonymous = await graphqlRaw(ORDER_BY_ID_QUERY, {
    id: created.createOrder.id,
  });
  if (anonymous.errors?.[0]?.extensions?.code !== 'UNAUTHENTICATED') {
    throw new Error('orderById sem token deveria ser UNAUTHENTICATED');
  }
  const alheio = await graphqlRaw(
    ORDER_BY_ID_QUERY,
    { id: created.createOrder.id },
    CUSTOMER_B,
  );
  const inexistente = await graphqlRaw(
    ORDER_BY_ID_QUERY,
    { id: '00000000-0000-4000-8000-000000000000' },
    CUSTOMER_B,
  );
  const describe = (body) =>
    JSON.stringify([body.errors?.[0]?.message, body.errors?.[0]?.extensions?.status]);
  if (!alheio.errors?.length || describe(alheio) !== describe(inexistente)) {
    throw new Error(
      `orderById de B: ${describe(alheio)} ≠ inexistente ${describe(inexistente)}`,
    );
  }
  const timelineB = await graphqlRequest(
    EVENT_TIMELINE_QUERY,
    { correlationId: created.createOrder.correlationId },
    CUSTOMER_B,
  );
  if (timelineB.eventTimeline.length !== 0) {
    throw new Error('eventTimeline de B sobre o fluxo de A deveria ser vazio');
  }
  console.log('==> US-21: sem token, pedido e fluxo alheios negados OK');

  console.log('\n✓ smoke-grpc-contracts passed');
}

main().catch((err) => {
  console.error('✗ smoke-grpc-contracts failed:', err.message ?? err);
  process.exit(1);
});
