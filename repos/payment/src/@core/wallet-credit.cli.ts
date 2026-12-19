import 'dotenv/config';
import { ClsPluginTransactional } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { ClsModule } from 'nestjs-cls';
import { PrismaClient } from '../../generated/prisma/client';
import {
  CreditWalletCommand,
  CreditWalletHandler,
} from '../application/wallet/commands/credit-wallet.handler';
import { WalletLedger } from '../domain/repositories/wallet-ledger';
import { PaymentPrismaModule } from '../infrastructure/prisma/prisma-kernel.module';
import { WalletLedgerPrismaRepository } from '../infrastructure/repositories/wallet-ledger-prisma.repository';
import { parseCreditArgs } from './wallet-credit.args';

/**
 * Crédito de desenvolvimento no saldo (ADR-017), até a recarga por PIX:
 *   ALLOW_DEV_CREDIT=1 bun run --cwd repos/payment wallet:credit <customerId> <centavos>
 * Módulo mínimo: banco e transação, sem consumer, outbox worker nem gRPC.
 */
@Module({
  imports: [
    ClsModule.forRoot({
      plugins: [
        new ClsPluginTransactional({
          imports: [PaymentPrismaModule],
          adapter: new TransactionalAdapterPrisma({
            prismaInjectionToken: PrismaClient,
            sqlFlavor: 'postgresql',
          }),
        }),
      ],
    }),
    PaymentPrismaModule,
  ],
  providers: [
    WalletLedgerPrismaRepository,
    { provide: WalletLedger, useExisting: WalletLedgerPrismaRepository },
    CreditWalletHandler,
  ],
})
class WalletCreditCliModule {}

async function main(): Promise<void> {
  const args = parseCreditArgs(process.argv.slice(2), process.env);
  const app = await NestFactory.createApplicationContext(
    WalletCreditCliModule,
    { logger: ['error', 'warn'] },
  );
  try {
    const result = await app
      .get(CreditWalletHandler)
      .execute(
        new CreditWalletCommand(
          args.customerId,
          args.amountInCents,
          'dev credit (wallet:credit)',
        ),
      );
    console.log(
      `cliente ${args.customerId}: saldo ${result.balanceInCents} centavos`,
    );
  } finally {
    await app.close();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
