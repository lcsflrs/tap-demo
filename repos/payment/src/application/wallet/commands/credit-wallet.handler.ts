import { Transactional } from '@nestjs-cls/transactional';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Cents } from '@tap/kernel/domain';
import {
  InvalidCreditError,
  WalletLedger,
} from 'src/domain/repositories/wallet-ledger';

/**
 * Crédito no saldo da wallet (ADR-017). Até a recarga por PIX (US-33), só o
 * comando de desenvolvimento `wallet:credit` o usa.
 */
export class CreditWalletCommand implements ICommand {
  constructor(
    public readonly customerId: number,
    public readonly amountInCents: number,
    public readonly reason: string,
  ) {}
}

@CommandHandler(CreditWalletCommand)
export class CreditWalletHandler implements ICommandHandler<
  CreditWalletCommand,
  { balanceInCents: number }
> {
  constructor(private readonly ledger: WalletLedger) {}

  @Transactional()
  async execute(
    command: CreditWalletCommand,
  ): Promise<{ balanceInCents: number }> {
    if (!Number.isSafeInteger(command.customerId) || command.customerId <= 0) {
      throw new InvalidCreditError('customerId must be a positive integer');
    }
    if (
      !Number.isSafeInteger(command.amountInCents) ||
      command.amountInCents <= 0
    ) {
      throw new InvalidCreditError('credit must be a positive integer');
    }
    return this.ledger.credit({
      customerId: command.customerId,
      amount: Cents.create(command.amountInCents),
      reason: command.reason,
    });
  }
}
