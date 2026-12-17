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
import {
  GatewayTimeoutError,
  GatewayUnavailableError,
  type GatewayStatus,
} from 'src/domain/repositories/payment.gateway';
import {
  ApprovePaymentCommand,
  ApprovePaymentHandler,
} from './approve-payment.handler';

const ORDER_ID = 'order-1';
const KEY = paymentIdempotencyKey(new Id(ORDER_ID));

function setup(opts: {
  isNew?: boolean;
  existing?: Payment | null;
  status?: GatewayStatus;
  authorize?: () => Promise<unknown>;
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
          published.push((e as { routingKey?: string }).routingKey ?? '?');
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
  const handler = new ApprovePaymentHandler(
    repository as never,
    publisher as never,
    processedInbound as never,
    gateway as never,
  );
  return { handler, repository, publisher, processedInbound, gateway, saved };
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
});
