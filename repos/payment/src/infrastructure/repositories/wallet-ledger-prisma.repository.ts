import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { Cents } from '@tap/kernel/domain';
import {
  DebitOutcome,
  InvalidCreditError,
  MAX_WALLET_BALANCE_IN_CENTS,
  WalletLedger,
} from 'src/domain/repositories/wallet-ledger';

/**
 * Débito e crédito por UPDATE condicional: a guarda do saldo e a mudança são
 * uma instrução só, sem ler-e-escrever. Roda na transação de quem chama.
 */
@Injectable()
export class WalletLedgerPrismaRepository extends WalletLedger {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {
    super();
  }

  async debitForOrder(input: {
    customerId: number;
    orderId: string;
    amount: Cents;
  }): Promise<DebitOutcome> {
    const tx = this.txHost.tx;
    const already = await tx.walletLedgerEntry.findUnique({
      where: { orderId_kind: { orderId: input.orderId, kind: 'DEBIT' } },
      select: { id: true },
    });
    if (already) return 'DEBITED';

    const amount = input.amount.value;
    const { count } = await tx.customerWallet.updateMany({
      where: { customerId: input.customerId, balanceInCents: { gte: amount } },
      data: { balanceInCents: { decrement: amount } },
    });
    if (count === 0) return 'INSUFFICIENT';

    const wallet = await tx.customerWallet.findUniqueOrThrow({
      where: { customerId: input.customerId },
      select: { id: true },
    });
    await tx.walletLedgerEntry.create({
      data: {
        walletId: wallet.id,
        kind: 'DEBIT',
        amountInCents: amount,
        orderId: input.orderId,
        reason: `order ${input.orderId}`,
      },
    });
    return 'DEBITED';
  }

  async credit(input: {
    customerId: number;
    amount: Cents;
    reason: string;
  }): Promise<{ balanceInCents: number }> {
    const amount = input.amount.value;
    if (!Number.isSafeInteger(amount) || amount <= 0) {
      throw new InvalidCreditError('credit must be a positive integer');
    }
    if (amount > MAX_WALLET_BALANCE_IN_CENTS) {
      throw new InvalidCreditError('credit exceeds the wallet limit');
    }
    const tx = this.txHost.tx;
    const wallet = await tx.customerWallet.upsert({
      where: { customerId: input.customerId },
      create: { customerId: input.customerId },
      update: {},
      select: { id: true },
    });
    const { count } = await tx.customerWallet.updateMany({
      where: {
        id: wallet.id,
        balanceInCents: { lte: MAX_WALLET_BALANCE_IN_CENTS - amount },
      },
      data: { balanceInCents: { increment: amount } },
    });
    if (count === 0) {
      throw new InvalidCreditError('credit exceeds the wallet limit');
    }
    await tx.walletLedgerEntry.create({
      data: {
        walletId: wallet.id,
        kind: 'CREDIT',
        amountInCents: amount,
        reason: input.reason,
      },
    });
    const after = await tx.customerWallet.findUniqueOrThrow({
      where: { id: wallet.id },
      select: { balanceInCents: true },
    });
    return { balanceInCents: after.balanceInCents };
  }

  async balanceOf(customerId: number): Promise<number> {
    const row = await this.txHost.tx.customerWallet.findUnique({
      where: { customerId },
      select: { balanceInCents: true },
    });
    return row?.balanceInCents ?? 0;
  }
}
