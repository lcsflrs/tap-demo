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
import { InventoryReservationRepository } from 'src/domain/repositories/inventory-reservation.repository';
import { InventoryReservationPrismaRepository } from './repositories/inventory-reservation-prisma.repository';
import { ShopOfferCatalog } from 'src/application/catalog/shop-offer-catalog';
import { InventoryPrismaModule } from './prisma/prisma-kernel.module';
import { ShopOfferPrismaCatalog } from './repositories/shop-offer-prisma.catalog';

@Module({
  imports: [
    InventoryPrismaModule,
    RabbitmqModule,
    OutboxModule,
    RetentionModule.forRoot([
      outboxPublishedRetention,
      processedInboundRetention,
    ]),
  ],
  providers: [
    { provide: DOMAIN_EVENT_DELEGATE, useValue: 'inventoryDomainEvent' },
    InventoryReservationPrismaRepository,
    ShopOfferPrismaCatalog,
    { provide: ShopOfferCatalog, useExisting: ShopOfferPrismaCatalog },
    PrismaDomainEventStore,
    PrismaOutbox,
    PrismaProcessedInboundEventRepository,
    {
      provide: InventoryReservationRepository,
      useExisting: InventoryReservationPrismaRepository,
    },
    { provide: DomainEventStore, useExisting: PrismaDomainEventStore },
    { provide: Outbox, useExisting: PrismaOutbox },
    {
      provide: ProcessedInboundEventRepository,
      useExisting: PrismaProcessedInboundEventRepository,
    },
  ],
  exports: [
    InventoryPrismaModule,
    RabbitmqModule,
    InventoryReservationRepository,
    ShopOfferCatalog,
    DomainEventStore,
    Outbox,
    ProcessedInboundEventRepository,
  ],
})
export class InfrastructureModule {}
