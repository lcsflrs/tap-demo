import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { TransactionHost } from '@nestjs-cls/transactional';
import { InvalidCreditError } from 'src/domain/repositories/wallet-ledger';
import {
  CreditWalletCommand,
  CreditWalletHandler,
} from './credit-wallet.handler';

describe('CreditWalletHandler (ADR-017)', () => {
  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) => {
        const execute = args.at(-1) as () => Promise<unknown>;
        return execute();
      },
    } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  it('credita pelo ledger e devolve o saldo', async () => {
    const ledger = {
      credit: jest.fn(async () => ({ balanceInCents: 5000 })),
    };
    const handler = new CreditWalletHandler(ledger as never);
    const result = await handler.execute(new CreditWalletCommand(6, 5000, 'x'));
    expect(result.balanceInCents).toBe(5000);
    expect(ledger.credit).toHaveBeenCalledTimes(1);
  });

  it('recusa valor ou cliente inválido sem tocar no ledger', async () => {
    const ledger = { credit: jest.fn() };
    const handler = new CreditWalletHandler(ledger as never);
    for (const [customerId, amount] of [
      [6, 0],
      [6, -1],
      [6, 1.5],
      [0, 10],
    ]) {
      const error = await handler
        .execute(new CreditWalletCommand(customerId, amount, 'x'))
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(InvalidCreditError);
    }
    expect(ledger.credit).not.toHaveBeenCalled();
  });
});
