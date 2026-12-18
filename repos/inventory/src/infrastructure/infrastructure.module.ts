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
import { StockItemPrismaRepository } from './repositories/stock-item-prisma.repository';
import {
  RandomReservationFailureSimulator,
  parseFailureRate,
} from './simulation/random-reservation-failure.simulator';
import { ReservationFailureSimulator } from 'src/application/inventory/reservation-failure-simulator';
import { StockRepository } from 'src/domain/repositories/stock.repository';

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
    StockItemPrismaRepository,
    { provide: StockRepository, useExisting: StockItemPrismaRepository },
    {
      provide: ReservationFailureSimulator,
      useFactory: () =>
        new RandomReservationFailureSimulator(
          parseFailureRate(process.env.INVENTORY_SIMULATE_FAILURE_RATE),
        ),
    },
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
    StockRepository,
    ReservationFailureSimulator,
    DomainEventStore,
    Outbox,
    ProcessedInboundEventRepository,
  ],
})
export class InfrastructureModule {}
