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
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { OrderPrismaRepository } from './repositories/order-prisma.repository';
import { InventoryCatalogModule } from './clients/inventory-catalog.module';
import { OrderPrismaModule } from './prisma/prisma-kernel.module';

@Module({
  imports: [
    OrderPrismaModule,
    RabbitmqModule,
    OutboxModule,
    InventoryCatalogModule,
    RetentionModule.forRoot([
      outboxPublishedRetention,
      processedInboundRetention,
    ]),
  ],
  providers: [
    { provide: DOMAIN_EVENT_DELEGATE, useValue: 'orderDomainEvent' },
    OrderPrismaRepository,
    PrismaDomainEventStore,
    PrismaOutbox,
    PrismaProcessedInboundEventRepository,
    { provide: OrderRepository, useExisting: OrderPrismaRepository },
    { provide: DomainEventStore, useExisting: PrismaDomainEventStore },
    { provide: Outbox, useExisting: PrismaOutbox },
    {
      provide: ProcessedInboundEventRepository,
      useExisting: PrismaProcessedInboundEventRepository,
    },
  ],
  exports: [
    InventoryCatalogModule,
    OrderPrismaModule,
    RabbitmqModule,
    OrderRepository,
    DomainEventStore,
    Outbox,
    ProcessedInboundEventRepository,
  ],
})
export class InfrastructureModule {}
