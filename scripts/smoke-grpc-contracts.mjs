/**
 * Smoke test for @tap/contracts gRPC wiring (US-08).
 * Requires order (:50052), inventory (gRPC :50056) and api-gateway (:4001)
 * running, and the demo catalog seeded (`bun run db:seed`, US-22).
 * O gateway exige JWT (US-21): o script assina tokens de teste (um deles
 * com o claim operator, ADR-016) com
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
const OPERATOR = 3;

/** JWT HS256 com as claims que o GatewayJwtService confere. */
function tokenFor(customerId) {
  const enc = (v) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const data = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({
    iss: 'tap-auth',
    sub: String(customerId),
    exp: Math.floor(Date.now() / 1000) + 300,
    // Claim de operador do balcão (ADR-016), só no token do OPERATOR.
    ...(customerId === OPERATOR ? { operator: true } : {}),
  })}`;
  const sig = createHmac('sha256', AUTH_JWT_SECRET)
    .update(data)
    .digest('base64url');
  return `${data}.${sig}`;
}

const CREATE_FICHA_MUTATION = `
  mutation CreateFicha($input: CreateFichaInput!) {
    createFicha(input: $input) { id code status totalInCents orderId }
  }
`;

const FICHA_QUERY = `
  query Ficha($id: String!) {
    ficha(id: $id) { id status orderId correlationId }
  }
`;

const REDEEM_FICHA_MUTATION = `
  mutation RedeemFicha($input: RedeemFichaInput!) {
    redeemFicha(input: $input) {
      fichaId orderId correlationId totalInCents alreadyRedeemed orderStatus
      items { productId quantity }
    }
  }
`;

const COUNTER_FICHA_QUERY = `
  query CounterFicha($input: RedeemFichaInput!) {
    counterFicha(input: $input) { orderId orderStatus items { productId quantity } }
  }
`;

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
        // Só produto e quantidade: o preço vem do catálogo (US-22).
        items: [{ productId: 'demo-agua-500', quantity: 1 }],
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
  if (grpcResponse.totalInCents !== 400) {
    throw new Error(
      `gRPC total ${grpcResponse.totalInCents} != preço do catálogo (400)`,
    );
  }

  const input = {
    shopId: 1,
    installments: 1,
    // Preço adulterado (1 centavo) é ignorado: o catálogo diz 550 (US-22).
    items: [
      {
        productId: 'demo-brahma-350',
        quantity: 2,
        productPriceInCents: 1,
        shopProduct: {
          id: 'demo-brahma-350',
          name: 'Adulterado',
          shopId: 1,
          priceInCents: 1,
        },
      },
    ],
  };

  const created = await graphqlRequest(CREATE_ORDER_MUTATION, { input });
  console.log('==> GraphQL createOrder OK:', created.createOrder);
  if (created.createOrder.totalInCents !== 1100) {
    throw new Error(
      `total ${created.createOrder.totalInCents} != 2 × 550 do catálogo`,
    );
  }

  // US-22: produto de outra loja ou inativo é recusado com 4xx.
  for (const productId of ['demo-loja-2', 'demo-inativo']) {
    const refused = await graphqlRaw(
      CREATE_ORDER_MUTATION,
      { input: { shopId: 1, installments: 1, items: [{ productId, quantity: 1 }] } },
      CUSTOMER_A,
    );
    const err = refused.errors?.[0];
    if (!err || err.extensions?.code !== 'BAD_REQUEST') {
      throw new Error(`${productId} deveria ser BAD_REQUEST: ${JSON.stringify(err)}`);
    }
  }
  console.log('==> US-22: preço do catálogo e recusas (outra loja, inativo) OK');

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

  // US-30b (ADR-016): ficha do checkout e leitura pelo operador.
  const fichaInput = {
    shopId: 1,
    installments: 1,
    idempotencyKey: `smoke-${Date.now()}`,
    items: [{ productId: 'demo-brahma-350', quantity: 2 }],
  };
  const { createFicha: ficha } = await graphqlRequest(CREATE_FICHA_MUTATION, {
    input: fichaInput,
  });
  if (ficha.status !== 'AWAITING_REDEEM' || ficha.totalInCents !== 1100) {
    throw new Error(`ficha inesperada: ${JSON.stringify(ficha)}`);
  }
  const { createFicha: again } = await graphqlRequest(CREATE_FICHA_MUTATION, {
    input: fichaInput,
  });
  if (again.id !== ficha.id) {
    throw new Error('a mesma chave deveria devolver a mesma ficha');
  }
  const naoOperador = await graphqlRaw(
    REDEEM_FICHA_MUTATION,
    { input: { code: ficha.code, shopId: 1 } },
    CUSTOMER_B,
  );
  if (naoOperador.errors?.[0]?.extensions?.code !== 'FORBIDDEN') {
    throw new Error('redeemFicha sem o claim operator deveria ser FORBIDDEN');
  }
  const naoLida = await graphqlRaw(
    COUNTER_FICHA_QUERY,
    { input: { code: ficha.code, shopId: 1 } },
    OPERATOR,
  );
  if (naoLida.errors?.[0]?.extensions?.code !== 'FICHA_NOT_REDEEMED') {
    throw new Error(`consulta antes da leitura: ${JSON.stringify(naoLida.errors)}`);
  }
  const outraLoja = await graphqlRaw(
    REDEEM_FICHA_MUTATION,
    { input: { code: ficha.code, shopId: 2 } },
    OPERATOR,
  );
  if (outraLoja.errors?.[0]?.extensions?.code !== 'FICHA_WRONG_SHOP') {
    throw new Error(`leitura em outra loja: ${JSON.stringify(outraLoja.errors)}`);
  }
  const { redeemFicha: lida } = await graphqlRequest(
    REDEEM_FICHA_MUTATION,
    { input: { code: ficha.code.toLowerCase(), shopId: 1 } },
    OPERATOR,
  );
  const { redeemFicha: relida } = await graphqlRequest(
    REDEEM_FICHA_MUTATION,
    { input: { code: ficha.code, shopId: 1 } },
    OPERATOR,
  );
  if (lida.alreadyRedeemed || !relida.alreadyRedeemed || relida.orderId !== lida.orderId) {
    throw new Error(`leitura repetida: ${JSON.stringify([lida, relida])}`);
  }
  // O balcão vê o que entregar e acompanha o pedido sem ler de novo.
  const entregar = JSON.stringify([{ productId: 'demo-brahma-350', quantity: 2 }]);
  if (JSON.stringify(lida.items) !== entregar || !lida.orderStatus) {
    throw new Error(`leitura sem itens ou estado: ${JSON.stringify(lida)}`);
  }
  const { counterFicha: balcao } = await graphqlRequest(
    COUNTER_FICHA_QUERY,
    { input: { code: ficha.code, shopId: 1 } },
    OPERATOR,
  );
  if (balcao.orderId !== lida.orderId || JSON.stringify(balcao.items) !== entregar) {
    throw new Error(`consulta do balcão: ${JSON.stringify(balcao)}`);
  }
  const balcaoCliente = await graphqlRaw(
    COUNTER_FICHA_QUERY,
    { input: { code: ficha.code, shopId: 1 } },
    CUSTOMER_A,
  );
  if (balcaoCliente.errors?.[0]?.extensions?.code !== 'FORBIDDEN') {
    throw new Error('counterFicha sem o claim operator deveria ser FORBIDDEN');
  }
  // O pedido é do cliente da ficha, não do operador.
  const { orderById: pedido } = await graphqlRequest(ORDER_BY_ID_QUERY, {
    id: lida.orderId,
  });
  if (pedido.totalInCents !== 1100) {
    throw new Error(`pedido da ficha: ${JSON.stringify(pedido)}`);
  }
  const { ficha: depois } = await graphqlRequest(FICHA_QUERY, { id: ficha.id });
  if (depois.status !== 'REDEEMED' || depois.orderId !== lida.orderId || depois.correlationId !== lida.correlationId) {
    throw new Error(`ficha depois da leitura: ${JSON.stringify(depois)}`);
  }
  const fichaAlheia = await graphqlRaw(FICHA_QUERY, { id: ficha.id }, CUSTOMER_B);
  if (fichaAlheia.errors?.[0]?.extensions?.code !== 'FICHA_NOT_FOUND') {
    throw new Error('ficha de A lida por B deveria ser FICHA_NOT_FOUND');
  }
  console.log('==> US-30b: ficha, leitura pelo operador e recusas OK');

  console.log('\n✓ smoke-grpc-contracts passed');
}

main().catch((err) => {
  console.error('✗ smoke-grpc-contracts failed:', err.message ?? err);
  process.exit(1);
});
