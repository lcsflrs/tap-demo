import { beforeEach, describe, expect, it, jest, mock } from 'bun:test';
import {
  BadRequestException,
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';

// Sem CLS no teste unitário: @Transactional vira no-op.
mock.module('@nestjs-cls/transactional', () => ({
  Transactional:
    () => (_target: unknown, _key: string, descriptor: PropertyDescriptor) =>
      descriptor,
}));

// require (não import estático) para que o mock acima valha antes de o
// decorator ser aplicado na classe.
type HandlerModule = typeof import('./create-order.handler');
// eslint-disable-next-line @typescript-eslint/no-require-imports
const handlerModule = require('./create-order.handler') as HandlerModule;
const { CreateOrderCommand, CreateOrderHandler, hashCreateOrderRequest } =
  handlerModule;

type Input = ConstructorParameters<typeof CreateOrderCommand>[0];

function input(overrides: Partial<Input> = {}): Input {
  return {
    customerId: 1001,
    shopId: 2001,
    installments: 1,
    // Preço e nome do cliente são legados e ignorados (US-22): o catálogo
    // diz 1200 e 'Cerveja Pilsen'.
    items: [
      {
        productId: 'product-1',
        quantity: 2,
        productPriceInCents: 1,
        shopProduct: {
          id: 'product-1',
          name: 'Adulterado',
          shopId: 9999,
          priceInCents: 1,
        },
      },
    ],
    ...overrides,
  } as Input;
}

type Offer = {
  productId: string;
  name: string;
  priceInCents: number;
  active: boolean;
};

function makeCatalog(offers: Offer[] = [OFFER]) {
  const current = new Map(offers.map((o) => [o.productId, o]));
  return {
    current,
    offersFor: jest.fn(async (_shopId: number, ids: string[]) =>
      ids.flatMap((id) => (current.has(id) ? [current.get(id)!] : [])),
    ),
  };
}

const OFFER: Offer = {
  productId: 'product-1',
  name: 'Cerveja Pilsen',
  priceInCents: 1200,
  active: true,
};

const LINES = [{ productId: 'product-1', quantity: 2 }];

type Stored = { order: any; correlationId: string; requestHash: string | null };

function makeRepo() {
  const byKey = new Map<string, Stored>();
  return {
    byKey,
    save: jest.fn(async (order: any, meta: any) => {
      if (meta.idempotencyKey) {
        const k = `${order.toJSON().customerId}:${meta.idempotencyKey}`;
        if (byKey.has(k)) {
          throw Object.assign(new Error('Unique constraint failed'), {
            code: 'P2002',
          });
        }
        byKey.set(k, {
          order,
          correlationId: meta.correlationId,
          requestHash: meta.requestHash ?? null,
        });
      }
      return { createdAt: new Date() };
    }),
    update: jest.fn(),
    findById: jest.fn(),
    findByIdempotencyKey: jest.fn(
      async (customerId: string, key: string) =>
        byKey.get(`${customerId}:${key}`) ?? null,
    ),
  };
}

function makePublisher() {
  return {
    publishFrom: jest.fn(
      async (_source: unknown, ctx: { correlationId?: string }) => ({
        correlationId: ctx.correlationId ?? 'generated',
        publishedCount: 1,
      }),
    ),
  };
}

const KEY = '7b0e3c1a-2f4d-4e8a-9c21-7d4e5f6a8b90';

describe('CreateOrderHandler — idempotência', () => {
  let repo: ReturnType<typeof makeRepo>;
  let publisher: ReturnType<typeof makePublisher>;
  let catalog: ReturnType<typeof makeCatalog>;
  let handler: InstanceType<typeof CreateOrderHandler>;

  beforeEach(() => {
    repo = makeRepo();
    publisher = makePublisher();
    catalog = makeCatalog();
    handler = new CreateOrderHandler(
      repo as any,
      publisher as any,
      catalog as any,
    );
  });

  it('cria um pedido e grava a chave, o hash e o correlationId', async () => {
    const result = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );

    expect(result.totalInCents).toBe(2400);
    expect(repo.save).toHaveBeenCalledTimes(1);
    const meta = repo.save.mock.calls[0][1];
    expect(meta.idempotencyKey).toBe(KEY);
    expect(meta.requestHash).toBe(hashCreateOrderRequest(input(), LINES));
    expect(meta.correlationId).toBe(result.correlationId);
    expect(publisher.publishFrom.mock.calls[0][1].correlationId).toBe(
      result.correlationId,
    );
  });

  it('repetir a mesma chave devolve o mesmo pedido sem publicar de novo', async () => {
    const first = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );
    const second = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );

    expect(second).toEqual(first);
    expect(repo.save).toHaveBeenCalledTimes(1);
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
  });

  it('a mesma chave de outro cliente cria outro pedido, sem replay nem 409 (US-21)', async () => {
    const deA = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );
    const deB = await handler.execute(
      new CreateOrderCommand(input({ customerId: 2002, idempotencyKey: KEY })),
    );

    expect(deB.id).not.toBe(deA.id);
    expect(repo.save).toHaveBeenCalledTimes(2);
    expect(repo.findByIdempotencyKey.mock.calls.map((c) => c[0])).toEqual([
      '1001',
      '2002',
    ]);
  });

  it('a mesma chave com outro carrinho é rejeitada com 409', async () => {
    await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );

    await expect(
      handler.execute(
        new CreateOrderCommand(input({ idempotencyKey: KEY, installments: 2 })),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('corrida: perdedor da constraint única devolve o pedido vencedor', async () => {
    const winner = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );
    // Simula a outra requisição que leu antes do vencedor gravar.
    repo.findByIdempotencyKey.mockImplementationOnce(async () => null);

    const loser = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );

    expect(loser).toEqual(winner);
    expect(repo.save).toHaveBeenCalledTimes(2);
  });

  it('sem chave mantém o comportamento antigo (cria sempre)', async () => {
    await handler.execute(new CreateOrderCommand(input()));
    await handler.execute(new CreateOrderCommand(input()));

    expect(repo.save).toHaveBeenCalledTimes(2);
    expect(repo.findByIdempotencyKey).not.toHaveBeenCalled();
  });

  it('chave em formato inválido é rejeitada antes de gravar', async () => {
    await expect(
      handler.execute(new CreateOrderCommand(input({ idempotencyKey: 'a b' }))),
    ).rejects.toThrow('idempotencyKey');
    expect(repo.save).not.toHaveBeenCalled();
  });

  it('o hash v2 ignora preço e nome e muda com produto, quantidade e loja (AC6)', () => {
    const base = hashCreateOrderRequest(input(), LINES);
    expect(base.startsWith('v2:')).toBe(true);

    const otherPrice = input({
      items: [
        {
          productId: 'product-1',
          quantity: 2,
          productPriceInCents: 999,
          shopProduct: { id: 'product-1', name: 'Outro', priceInCents: 999 },
        },
      ] as Input['items'],
    });
    expect(hashCreateOrderRequest(otherPrice, LINES)).toBe(base);

    expect(
      hashCreateOrderRequest(input(), [
        { productId: 'product-1', quantity: 3 },
      ]),
    ).not.toBe(base);
    expect(
      hashCreateOrderRequest(input(), [
        { productId: 'product-2', quantity: 2 },
      ]),
    ).not.toBe(base);
    expect(hashCreateOrderRequest(input({ shopId: 2002 }), LINES)).not.toBe(
      base,
    );

    const ab = [
      { productId: 'a', quantity: 1 },
      { productId: 'b', quantity: 2 },
    ];
    expect(hashCreateOrderRequest(input(), ab)).toBe(
      hashCreateOrderRequest(input(), [...ab].reverse()),
    );
  });
});

describe('CreateOrderHandler — preço do catálogo (US-22)', () => {
  let repo: ReturnType<typeof makeRepo>;
  let publisher: ReturnType<typeof makePublisher>;
  let catalog: ReturnType<typeof makeCatalog>;
  let handler: InstanceType<typeof CreateOrderHandler>;

  beforeEach(() => {
    repo = makeRepo();
    publisher = makePublisher();
    catalog = makeCatalog([
      OFFER,
      { productId: 'product-2', name: 'Água', priceInCents: 400, active: true },
      {
        productId: 'inativo',
        name: 'Inativo',
        priceInCents: 500,
        active: false,
      },
      {
        productId: 'sem-preco',
        name: 'Sem preço',
        priceInCents: 0,
        active: true,
      },
      {
        productId: 'caro',
        name: 'Caro',
        priceInCents: 2_000_000_000,
        active: true,
      },
    ]);
    handler = new CreateOrderHandler(
      repo as any,
      publisher as any,
      catalog as any,
    );
  });

  function item(productId: string, quantity = 1) {
    return { productId, quantity } as Input['items'][number];
  }

  it('AC1/AC3: total, nome e preço vêm do catálogo; os do cliente são ignorados', async () => {
    const result = await handler.execute(new CreateOrderCommand(input()));

    expect(catalog.offersFor).toHaveBeenCalledWith(2001, ['product-1']);
    expect(result.totalInCents).toBe(2400);
    const order = repo.save.mock.calls[0][0];
    const json = order.toJSON();
    expect(json.totalInCents).toBe(2400);
    expect(json.items[0].productName).toBe('Cerveja Pilsen');
    expect(json.items[0].unitPriceInCents).toBe(1200);
    // O mesmo agregado vai ao publisher: order.created sai com esses valores.
    expect(publisher.publishFrom.mock.calls[0][0]).toBe(order);
  });

  it('productId vence o shopProduct.id legado, que é só fallback', async () => {
    await handler.execute(
      new CreateOrderCommand(
        input({
          items: [
            {
              productId: 'product-2',
              quantity: 1,
              shopProduct: { id: 'product-1' },
            },
          ] as Input['items'],
        }),
      ),
    );
    expect(catalog.offersFor).toHaveBeenCalledWith(2001, ['product-2']);

    await handler.execute(
      new CreateOrderCommand(
        input({
          items: [
            { productId: '', quantity: 1, shopProduct: { id: 'product-1' } },
          ] as Input['items'],
        }),
      ),
    );
    expect(catalog.offersFor).toHaveBeenLastCalledWith(2001, ['product-1']);
  });

  const catalogRejections: [string, Input['items']][] = [
    ['inexistente ou de outra loja', [item('nao-ofertado')]],
    ['inativo', [item('inativo')]],
    ['preço não positivo no catálogo', [item('sem-preco')]],
    ['total acima de int32', [item('caro', 2)]],
  ];

  it.each(catalogRejections)(
    'AC2: produto %s recusa sem gravar nem publicar',
    async (_label, items) => {
      await expect(
        handler.execute(new CreateOrderCommand(input({ items }))),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(catalog.offersFor).toHaveBeenCalledTimes(1);
      expect(repo.save).not.toHaveBeenCalled();
      expect(publisher.publishFrom).not.toHaveBeenCalled();
    },
  );

  const earlyRejections: [string, Input['items']][] = [
    ['lista vazia', []],
    ['quantidade zero', [item('product-1', 0)]],
    ['quantidade acima do teto', [item('product-1', 100)]],
    ['quantidade fracionária', [item('product-1', 1.5)]],
    ['produto repetido', [item('product-1'), item('product-1')]],
    ['sem productId', [{ quantity: 1 } as Input['items'][number]]],
    ['itens demais', Array.from({ length: 51 }, (_, i) => item(`p-${i}`))],
  ];

  it.each(earlyRejections)(
    'AC2: %s recusa antes de consultar o catálogo',
    async (_label, items) => {
      await expect(
        handler.execute(new CreateOrderCommand(input({ items }))),
      ).rejects.toBeInstanceOf(BadRequestException);
      expect(catalog.offersFor).not.toHaveBeenCalled();
      expect(repo.save).not.toHaveBeenCalled();
      expect(publisher.publishFrom).not.toHaveBeenCalled();
    },
  );

  it('AC4: mudar o preço depois não muda o pedido criado nem o replay', async () => {
    const first = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );
    catalog.current.set('product-1', { ...OFFER, priceInCents: 5000 });

    const replay = await handler.execute(
      new CreateOrderCommand(input({ idempotencyKey: KEY })),
    );
    const novo = await handler.execute(new CreateOrderCommand(input()));

    expect(replay).toEqual(first);
    expect(first.totalInCents).toBe(2400);
    expect(repo.save.mock.calls[0][0].toJSON().totalInCents).toBe(2400);
    expect(novo.totalInCents).toBe(10000);
    // O replay não consulta o catálogo.
    expect(catalog.offersFor).toHaveBeenCalledTimes(2);
  });

  it('catálogo fora: 503 sem gravar nem publicar', async () => {
    catalog.offersFor.mockImplementationOnce(async () => {
      throw new ServiceUnavailableException('product catalog unavailable');
    });
    await expect(
      handler.execute(new CreateOrderCommand(input())),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);
    expect(repo.save).not.toHaveBeenCalled();
    expect(publisher.publishFrom).not.toHaveBeenCalled();
  });
});
