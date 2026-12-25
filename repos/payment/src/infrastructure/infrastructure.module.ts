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
} from '@tap/kernel/infrastructure';
import { CardTokenizationGateway } from 'src/domain/repositories/card-tokenization.gateway';
import { PaymentRepository } from 'src/domain/repositories/payment.repository';
import { SellerEligibilityGateway } from 'src/domain/repositories/seller-eligibility.gateway';
import { SellerRegistrationGateway } from 'src/domain/repositories/seller-registration.gateway';
import { SellerRepository } from 'src/domain/repositories/seller.repository';
import { WalletRepository } from 'src/domain/repositories/wallet.repository';
import { IopayCardTokenizationGateway } from './iopay/iopay-card-tokenization.gateway';
import { IopayClient } from './iopay/iopay-client';
import { IopaySellerEligibilityGateway } from './iopay/iopay-seller-eligibility.gateway';
import { IopaySellerRegistrationGateway } from './iopay/iopay-seller-registration.gateway';
import { SellerPrismaRepository } from './repositories/seller-prisma.repository';
import { PaymentPrismaRepository } from './repositories/payment-prisma.repository';
import { WalletPrismaRepository } from './repositories/wallet-prisma.repository';
import { PaymentPrismaModule } from './prisma/prisma-kernel.module';

@Module({
  imports: [PaymentPrismaModule, RabbitmqModule, OutboxModule],
  providers: [
    { provide: DOMAIN_EVENT_DELEGATE, useValue: 'paymentDomainEvent' },
    PaymentPrismaRepository,
    WalletPrismaRepository,
    SellerPrismaRepository,
    IopayClient,
    IopaySellerEligibilityGateway,
    {
      provide: SellerEligibilityGateway,
      useExisting: IopaySellerEligibilityGateway,
    },
    IopaySellerRegistrationGateway,
    {
      provide: SellerRegistrationGateway,
      useExisting: IopaySellerRegistrationGateway,
    },
    { provide: SellerRepository, useExisting: SellerPrismaRepository },
    IopayCardTokenizationGateway,
    {
      provide: CardTokenizationGateway,
      useExisting: IopayCardTokenizationGateway,
    },
    PrismaDomainEventStore,
    PrismaOutbox,
    PrismaProcessedInboundEventRepository,
    { provide: PaymentRepository, useExisting: PaymentPrismaRepository },
    { provide: WalletRepository, useExisting: WalletPrismaRepository },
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
    SellerRepository,
    SellerEligibilityGateway,
    SellerRegistrationGateway,
    CardTokenizationGateway,
    DomainEventStore,
    Outbox,
    ProcessedInboundEventRepository,
  ],
})
export class InfrastructureModule {}
