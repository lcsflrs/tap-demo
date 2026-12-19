import { Module } from '@nestjs/common';
import {
  DomainEventStore,
  Outbox,
  ProcessedInboundEventRepository,
} from '@tap/kernel/domain';
import {
  DOMAIN_EVENT_DELEGATE,
  OutboxModule,
  PrismaDomainEventStore,
  PrismaOutbox,
  PrismaProcessedInboundEventRepository,
  RabbitmqModule,
  RetentionModule,
  outboxPublishedRetention,
  processedInboundRetention,
} from '@tap/kernel/infrastructure';
import { CardTokenizationGateway } from 'src/domain/repositories/card-tokenization.gateway';
import { PaymentRepository } from 'src/domain/repositories/payment.repository';
import { WalletRepository } from 'src/domain/repositories/wallet.repository';
import { WalletLedger } from 'src/domain/repositories/wallet-ledger';
import { IopayCardTokenizationGateway } from './iopay/iopay-card-tokenization.gateway';
import { PaymentGateway } from 'src/domain/repositories/payment.gateway';
import {
  FAKE_GATEWAY_CONFIG,
  FakePaymentGateway,
  fakeGatewayConfigFromEnv,
} from './payment-gateway/fake-payment.gateway';
import { PaymentPrismaRepository } from './repositories/payment-prisma.repository';
import { WalletPrismaRepository } from './repositories/wallet-prisma.repository';
import { WalletLedgerPrismaRepository } from './repositories/wallet-ledger-prisma.repository';
import { PaymentPrismaModule } from './prisma/prisma-kernel.module';

@Module({
  imports: [
    PaymentPrismaModule,
    RabbitmqModule,
    OutboxModule,
    RetentionModule.forRoot([
      outboxPublishedRetention,
      processedInboundRetention,
    ]),
  ],
  providers: [
    { provide: DOMAIN_EVENT_DELEGATE, useValue: 'paymentDomainEvent' },
    PaymentPrismaRepository,
    WalletPrismaRepository,
    IopayCardTokenizationGateway,
    {
      provide: CardTokenizationGateway,
      useExisting: IopayCardTokenizationGateway,
    },
    {
      provide: FAKE_GATEWAY_CONFIG,
      useFactory: () => fakeGatewayConfigFromEnv(),
    },
    {
      provide: FakePaymentGateway,
      useFactory: (config: ReturnType<typeof fakeGatewayConfigFromEnv>) =>
        new FakePaymentGateway(config),
      inject: [FAKE_GATEWAY_CONFIG],
    },
    { provide: PaymentGateway, useExisting: FakePaymentGateway },
    PrismaDomainEventStore,
    PrismaOutbox,
    PrismaProcessedInboundEventRepository,
    { provide: PaymentRepository, useExisting: PaymentPrismaRepository },
    { provide: WalletRepository, useExisting: WalletPrismaRepository },
    WalletLedgerPrismaRepository,
    { provide: WalletLedger, useExisting: WalletLedgerPrismaRepository },
    { provide: DomainEventStore, useExisting: PrismaDomainEventStore },
    { provide: Outbox, useExisting: PrismaOutbox },
    {
      provide: ProcessedInboundEventRepository,
      useExisting: PrismaProcessedInboundEventRepository,
    },
  ],
  exports: [
    PaymentPrismaModule,
    RabbitmqModule,
    PaymentRepository,
    WalletRepository,
    WalletLedger,
    CardTokenizationGateway,
    PaymentGateway,
    DomainEventStore,
    Outbox,
    ProcessedInboundEventRepository,
  ],
})
export class InfrastructureModule {}
