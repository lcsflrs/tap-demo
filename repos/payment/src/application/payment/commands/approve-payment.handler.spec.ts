import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { TransactionHost } from '@nestjs-cls/transactional';
import { Id } from '@tap/kernel/domain';
import { IndeterminateOutcomeError } from '@tap/kernel/infrastructure';
import {
  deterministicPaymentId,
  paymentIdempotencyKey,
} from 'src/domain/model/payment-identity';
import { PaymentStatus } from 'src/domain/model/payment-status.enum';
import type { Payment } from 'src/domain/model/payment.aggregate';
import { Wallet } from 'src/domain/model/wallet.aggregate';
import {
  GatewayTimeoutError,
  GatewayUnavailableError,
  type GatewayStatus,
} from 'src/domain/repositories/payment.gateway';
import {
  ApprovePaymentCommand,
  ApprovePaymentHandler,
  CARD_BLOCKED,
  CARD_NOT_AUTHENTICATED,
  CARD_NOT_FOUND,
  INSUFFICIENT_BALANCE,
} from './approve-payment.handler';

const ORDER_ID = 'order-1';
const KEY = paymentIdempotencyKey(new Id(ORDER_ID));

function setup(opts: {
  isNew?: boolean;
  existing?: Payment | null;
  status?: GatewayStatus;
  authorize?: () => Promise<unknown>;
  balance?: number;
  wallet?: Wallet | null;
}) {
  const saved: Payment[] = [];
  const published: string[] = [];
  const repository = {
    lockForOrder: jest.fn(async () => undefined),
    findByOrderId: jest.fn(async () => opts.existing ?? null),
    save: jest.fn(async (p: Payment) => {
      saved.push(p);
      return { createdAt: new Date() };
    }),
  };
  const publisher = {
    publishFrom: jest.fn(
      async (source: Payment, ctx: { correlationId: string }) => {
        for (const e of source.pullDomainEvents()) {
          published.push(e.eventType);
        }
        return { correlationId: ctx.correlationId, publishedCount: 1 };
      },
    ),
  };
  const processedInbound = {
    tryMarkProcessed: jest.fn(async () => opts.isNew ?? true),
  };
  const gateway = {
    getStatus: jest.fn(async () => opts.status ?? { status: 'UNKNOWN' }),
    authorize: jest.fn(
      opts.authorize ?? (async () => ({ status: 'APPROVED' as const })),
    ),
  };
  const ledger = fakeLedger(opts.balance ?? 0);
  const wallets = {
    findByCustomerId: jest.fn(async () => opts.wallet ?? null),
  };
  const handler = new ApprovePaymentHandler(
    repository as never,
    publisher as never,
    processedInbound as never,
    gateway as never,
    ledger as never,
    wallets as never,
  );
  return {
    handler,
    repository,
    publisher,
    processedInbound,
    gateway,
    saved,
    published,
    ledger,
    wallets,
  };
}

/** Saldo em memória com a mesma regra do adapter: um débito por pedido. */
function fakeLedger(initial: number) {
  const debited = new Set<string>();
  const state = { balance: initial };
  return {
    state,
    debitForOrder: jest.fn(
      async (input: { orderId: string; amount: { value: number } }) => {
        if (debited.has(input.orderId)) return 'DEBITED' as const;
        if (state.balance < input.amount.value) return 'INSUFFICIENT' as const;
        state.balance -= input.amount.value;
        debited.add(input.orderId);
        return 'DEBITED' as const;
      },
    ),
  };
}

function command(eventId = 'evt-1') {
  return new ApprovePaymentCommand(
    ORDER_ID,
    5000,
    1,
    'corr-1',
    eventId,
    eventId,
  );
}

describe('ApprovePaymentHandler', () => {
  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) => {
        const execute = args.at(-1) as () => Promise<unknown>;
        return execute();
      },
    } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('trava o pedido antes do dedupe e autoriza com a chave do pedido', async () => {
    const { handler, repository, processedInbound, gateway, saved } = setup({});

    const result = await handler.execute(command());

    expect(repository.lockForOrder).toHaveBeenCalledWith(new Id(ORDER_ID));
    expect(repository.lockForOrder.mock.invocationCallOrder[0]).toBeLessThan(
      processedInbound.tryMarkProcessed.mock.invocationCallOrder[0],
    );
    expect(gateway.getStatus).toHaveBeenCalledWith(KEY);
    expect(gateway.authorize).toHaveBeenCalledWith(
      expect.objectContaining({ idempotencyKey: KEY, installments: 1 }),
    );
    expect(saved).toHaveLength(1);
    expect(saved[0].status).toBe(PaymentStatus.APPROVED);
    expect(result.paymentId).toBe(deterministicPaymentId(KEY).toJSON());
  });

  it('usa o mesmo paymentId para outro eventId do mesmo pedido', async () => {
    const a = await setup({}).handler.execute(command('evt-1'));
    const b = await setup({}).handler.execute(command('evt-2'));
    expect(b.paymentId).toBe(a.paymentId);
  });

  it('reentrega pós-commit: não consulta o gateway nem grava nada', async () => {
    const existing = { id: new Id('p-1'), status: 'APPROVED' } as never;
    const { handler, gateway, saved, publisher } = setup({
      isNew: false,
      existing,
    });

    const result = await handler.execute(command());

    expect(result.status).toBe('APPROVED');
    expect(gateway.getStatus).not.toHaveBeenCalled();
    expect(gateway.authorize).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
    expect(publisher.publishFrom).not.toHaveBeenCalled();
  });

  it('outro eventId com pagamento já gravado: devolve o existente', async () => {
    const existing = { id: new Id('p-1'), status: 'FAILED' } as never;
    const { handler, gateway, saved } = setup({ existing });

    const result = await handler.execute(command('evt-2'));

    expect(result.status).toBe('FAILED');
    expect(gateway.authorize).not.toHaveBeenCalled();
    expect(saved).toHaveLength(0);
  });

  it('gateway já decidiu (crash antes do commit): converge sem nova autorização', async () => {
    const { handler, gateway, saved } = setup({
      status: { status: 'DECLINED', reason: 'insufficient funds' },
    });

    await handler.execute(command());

    expect(gateway.authorize).not.toHaveBeenCalled();
    expect(saved).toHaveLength(1);
    expect(saved[0].status).toBe(PaymentStatus.FAILED);
  });

  it('recusa confirmada grava FAILED e publica um único fato', async () => {
    const { handler, publisher, saved } = setup({
      authorize: async () => ({ status: 'DECLINED', reason: 'declined' }),
    });

    await handler.execute(command());

    expect(saved).toHaveLength(1);
    expect(saved[0].status).toBe(PaymentStatus.FAILED);
    expect(publisher.publishFrom).toHaveBeenCalledTimes(1);
  });

  it('timeout depois de enviar vira IndeterminateOutcomeError, sem gravar', async () => {
    const { handler, saved, publisher } = setup({
      authorize: async () => {
        throw new GatewayTimeoutError('timed out');
      },
    });

    await expect(handler.execute(command())).rejects.toBeInstanceOf(
      IndeterminateOutcomeError,
    );
    expect(saved).toHaveLength(0);
    expect(publisher.publishFrom).not.toHaveBeenCalled();
  });

  it('falha no getStatus vai para o retry sem autorizar', async () => {
    const { handler, gateway } = setup({});
    gateway.getStatus.mockImplementation(async () => {
      throw new GatewayUnavailableError('status down');
    });

    const error = await handler.execute(command()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayUnavailableError);
    expect(gateway.authorize).not.toHaveBeenCalled();
  });

  it('gateway indisponível propaga para o retry, não como incerto', async () => {
    const { handler } = setup({
      authorize: async () => {
        throw new GatewayUnavailableError('down');
      },
    });

    const error = await handler.execute(command()).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GatewayUnavailableError);
    expect(error).not.toBeInstanceOf(IndeterminateOutcomeError);
  });

  describe('método escolhido na ficha (US-32, ADR-017)', () => {
    const fresh = () => new Date(Date.now() - 1000).toISOString();
    const withMethod = (details: Record<string, unknown>, eventId = 'evt-1') =>
      new ApprovePaymentCommand(ORDER_ID, 5000, 1, 'corr-1', eventId, eventId, {
        customerId: 7,
        createdAt: fresh(),
        ...details,
      });

    function walletWithCard(card: {
      authenticated?: boolean;
      blocked?: boolean;
    }) {
      const wallet = Wallet.create(new Id('w-1'), 7);
      wallet.addCard({
        id: new Id('card-1'),
        providerCardId: 'pc-1',
        cardToken: 'tok-secreto',
        first4Digits: '4111',
        last4Digits: '1111',
        brand: 'visa',
        expirationMonth: '12',
        expirationYear: '2030',
        holderName: 'Cliente',
        authenticated: card.authenticated ?? true,
        blocked: card.blocked ?? false,
      });
      return wallet;
    }

    it('saldo suficiente: debita uma vez, aprova sem tocar no gateway', async () => {
      const { handler, saved, published, gateway, ledger } = setup({
        balance: 8000,
      });
      const result = await handler.execute(
        withMethod({ paymentMethod: 'BALANCE' }),
      );
      expect(result.status).toBe(PaymentStatus.APPROVED);
      expect(ledger.state.balance).toBe(3000);
      expect(saved[0].method).toBe('BALANCE');
      expect(published).toEqual(['payment.approved']);
      expect(gateway.getStatus).not.toHaveBeenCalled();
      expect(gateway.authorize).not.toHaveBeenCalled();
    });

    it('mesmo eventId de novo: nada é debitado outra vez', async () => {
      const first = setup({ balance: 8000 });
      await first.handler.execute(withMethod({ paymentMethod: 'BALANCE' }));
      const again = setup({
        balance: 8000,
        isNew: false,
        existing: first.saved[0],
      });
      again.ledger.state.balance = first.ledger.state.balance;
      await again.handler.execute(withMethod({ paymentMethod: 'BALANCE' }));
      expect(again.ledger.debitForOrder).not.toHaveBeenCalled();
      expect(again.ledger.state.balance).toBe(3000);
    });

    it('outro eventId do mesmo pedido devolve o pagamento existente sem debitar', async () => {
      const first = setup({ balance: 8000 });
      await first.handler.execute(withMethod({ paymentMethod: 'BALANCE' }));
      const other = setup({ balance: 3000, existing: first.saved[0] });
      const result = await other.handler.execute(
        withMethod({ paymentMethod: 'BALANCE' }, 'evt-2'),
      );
      expect(result.paymentId).toBe(first.saved[0].id.toJSON());
      expect(other.ledger.debitForOrder).not.toHaveBeenCalled();
    });

    it('saldo insuficiente vira payment.failed; a reentrega não debita nem publica de novo', async () => {
      const first = setup({ balance: 1000 });
      const result = await first.handler.execute(
        withMethod({ paymentMethod: 'BALANCE' }),
      );
      expect(result.status).toBe(PaymentStatus.FAILED);
      expect(first.ledger.state.balance).toBe(1000);
      expect(first.published).toEqual(['payment.failed']);
      expect(first.saved[0].toJSON().failureReason).toBe(INSUFFICIENT_BALANCE);

      const again = setup({ balance: 9000, existing: first.saved[0] });
      const replay = await again.handler.execute(
        withMethod({ paymentMethod: 'BALANCE' }, 'evt-2'),
      );
      expect(replay.status).toBe(PaymentStatus.FAILED);
      expect(again.ledger.debitForOrder).not.toHaveBeenCalled();
      expect(again.published).toEqual([]);
    });

    it('comando velho é recusado sem debitar', async () => {
      const { handler, saved, ledger } = setup({ balance: 8000 });
      await handler.execute(
        withMethod({
          paymentMethod: 'BALANCE',
          createdAt: new Date(Date.now() - 9 * 60 * 1000).toISOString(),
        }),
      );
      expect(saved[0].toJSON().failureReason).toBe('Stale payment request');
      // A auditoria guarda o método pedido, mesmo recusado.
      expect(saved[0].method).toBe('BALANCE');
      expect(ledger.debitForOrder).not.toHaveBeenCalled();
    });

    it('método malformado vira payment.failed, não exceção', async () => {
      const { handler, saved, gateway } = setup({ balance: 8000 });
      await handler.execute(withMethod({ paymentMethod: 'PIX' }));
      expect(saved[0].status).toBe(PaymentStatus.FAILED);
      expect(saved[0].toJSON().failureReason).toBe('Invalid payment method');
      expect(saved[0].method).toBeNull();
      expect(gateway.authorize).not.toHaveBeenCalled();
    });

    it('cartão autenticado: autoriza com o token do cartão escolhido', async () => {
      const { handler, gateway, saved } = setup({ wallet: walletWithCard({}) });
      await handler.execute(
        withMethod({ paymentMethod: 'CARD', cardId: 'card-1' }),
      );
      expect(gateway.authorize).toHaveBeenCalledWith({
        idempotencyKey: KEY,
        amount: expect.anything(),
        installments: 1,
        cardToken: 'tok-secreto',
      });
      expect(saved[0].method).toBe('CARD');
    });

    it('cartão inexistente, bloqueado ou não autenticado é recusado sem consultar o gateway', async () => {
      const cases: [Wallet | null, string][] = [
        [null, CARD_NOT_FOUND],
        [walletWithCard({ blocked: true }), CARD_BLOCKED],
        [walletWithCard({ authenticated: false }), CARD_NOT_AUTHENTICATED],
      ];
      for (const [wallet, reason] of cases) {
        const { handler, gateway, saved } = setup({ wallet });
        await handler.execute(
          withMethod({ paymentMethod: 'CARD', cardId: 'card-1' }),
        );
        expect(saved[0].toJSON().failureReason).toBe(reason);
        // Recusa determinística: não depende do gateway estar no ar.
        expect(gateway.getStatus).not.toHaveBeenCalled();
        expect(gateway.authorize).not.toHaveBeenCalled();
      }
    });

    it('CARD velho com o gateway já decidido converge para a decisão dele, sem autorizar de novo', async () => {
      const { handler, gateway, saved, published } = setup({
        status: { status: 'APPROVED' },
        wallet: walletWithCard({}),
      });
      await handler.execute(
        withMethod({
          paymentMethod: 'CARD',
          cardId: 'card-1',
          createdAt: new Date(Date.now() - 9 * 60 * 1000).toISOString(),
        }),
      );
      expect(saved[0].status).toBe(PaymentStatus.APPROVED);
      expect(saved[0].method).toBe('CARD');
      expect(published).toEqual(['payment.approved']);
      expect(gateway.authorize).not.toHaveBeenCalled();
    });

    it('CARD velho sem decisão no gateway é recusado sem autorizar', async () => {
      const { handler, gateway, saved } = setup({ wallet: walletWithCard({}) });
      await handler.execute(
        withMethod({
          paymentMethod: 'CARD',
          cardId: 'card-1',
          createdAt: new Date(Date.now() - 9 * 60 * 1000).toISOString(),
        }),
      );
      expect(saved[0].toJSON().failureReason).toBe('Stale payment request');
      expect(gateway.getStatus).toHaveBeenCalledWith(KEY);
      expect(gateway.authorize).not.toHaveBeenCalled();
    });

    it('saldo com total zero é recusado sem debitar', async () => {
      const { handler, saved, ledger } = setup({ balance: 8000 });
      await handler.execute(
        new ApprovePaymentCommand(ORDER_ID, 0, 1, 'corr-1', 'evt-1', 'evt-1', {
          customerId: 7,
          paymentMethod: 'BALANCE',
          createdAt: fresh(),
        }),
      );
      expect(saved[0].toJSON().failureReason).toBe('Invalid payment method');
      expect(ledger.debitForOrder).not.toHaveBeenCalled();
    });

    it('sem método segue o gateway sem ler a wallet nem o saldo', async () => {
      const { handler, gateway, ledger, wallets } = setup({});
      await handler.execute(command());
      expect(gateway.authorize).toHaveBeenCalledWith({
        idempotencyKey: KEY,
        amount: expect.anything(),
        installments: 1,
      });
      expect(ledger.debitForOrder).not.toHaveBeenCalled();
      expect(wallets.findByCustomerId).not.toHaveBeenCalled();
    });
  });
});
