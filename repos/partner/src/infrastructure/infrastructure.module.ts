import { Module } from '@nestjs/common';
import { DomainEventStore, Outbox } from '@tap/kernel/domain';
import {
  DOMAIN_EVENT_DELEGATE,
  OutboxModule,
  PrismaDomainEventStore,
  PrismaOutbox,
  RabbitmqModule,
  RetentionModule,
  outboxPublishedRetention,
} from '@tap/kernel/infrastructure';
import { PartnerDirectory } from 'src/domain/repositories/partner-directory';
import { PartnerSellerDirectory } from 'src/domain/repositories/partner-seller-directory';
import { PartnerSellerRepository } from 'src/domain/repositories/partner-seller.repository';
import { BarRepository } from 'src/domain/repositories/bar.repository';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import { PartnerRepository } from 'src/domain/repositories/partner.repository';
import { SellerResolutionGateway } from 'src/domain/repositories/seller-resolution.gateway';
import { WorkerIdentityGateway } from 'src/domain/repositories/worker-identity.gateway';
import { AuthWorkerIdentityGrpcClient } from './clients/auth-worker-identity.grpc-client';
import { PaymentSellerResolutionGrpcClient } from './clients/payment-seller-resolution.grpc-client';
import { PartnerPrismaModule } from './prisma/prisma-kernel.module';
import { BarPrismaRepository } from './repositories/bar-prisma.repository';
import { OperationPrismaRepository } from './repositories/operation-prisma.repository';
import { PartnerPrismaDirectory } from './repositories/partner-prisma.directory';
import { PartnerPrismaRepository } from './repositories/partner-prisma.repository';
import { PartnerSellerPrismaDirectory } from './repositories/partner-seller-prisma.directory';
import { PartnerSellerPrismaRepository } from './repositories/partner-seller-prisma.repository';

@Module({
  imports: [
    PartnerPrismaModule,
    RabbitmqModule,
    OutboxModule,
    // Sem ProcessedInboundEvent: o partner não consome eventos.
    RetentionModule.forRoot([outboxPublishedRetention]),
  ],
  providers: [
    { provide: DOMAIN_EVENT_DELEGATE, useValue: 'partnerDomainEvent' },
    OperationPrismaRepository,
    BarPrismaRepository,
    PartnerPrismaRepository,
    PartnerPrismaDirectory,
    PartnerSellerPrismaDirectory,
    PartnerSellerPrismaRepository,
    AuthWorkerIdentityGrpcClient,
    {
      provide: WorkerIdentityGateway,
      useExisting: AuthWorkerIdentityGrpcClient,
    },
    PaymentSellerResolutionGrpcClient,
    {
      provide: SellerResolutionGateway,
      useExisting: PaymentSellerResolutionGrpcClient,
    },
    {
      provide: PartnerSellerDirectory,
      useExisting: PartnerSellerPrismaDirectory,
    },
    {
      provide: PartnerSellerRepository,
      useExisting: PartnerSellerPrismaRepository,
    },
    PrismaDomainEventStore,
    PrismaOutbox,
    { provide: OperationRepository, useExisting: OperationPrismaRepository },
    { provide: BarRepository, useExisting: BarPrismaRepository },
    { provide: PartnerRepository, useExisting: PartnerPrismaRepository },
    { provide: PartnerDirectory, useExisting: PartnerPrismaDirectory },
    { provide: DomainEventStore, useExisting: PrismaDomainEventStore },
    { provide: Outbox, useExisting: PrismaOutbox },
  ],
  exports: [
    PartnerPrismaModule,
    RabbitmqModule,
    OperationRepository,
    BarRepository,
    PartnerRepository,
    PartnerDirectory,
    PartnerSellerDirectory,
    PartnerSellerRepository,
    WorkerIdentityGateway,
    SellerResolutionGateway,
    DomainEventStore,
    Outbox,
  ],
})
export class InfrastructureModule {}
