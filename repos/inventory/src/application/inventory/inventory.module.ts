import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { ProcessedInboundEventRepository } from '@tap/kernel/domain';
import { InfrastructureModule } from 'src/infrastructure/infrastructure.module';
import { PrismaProcessedInboundEventRepository } from '@tap/kernel/infrastructure';
import { DomainEventPublisher } from '@tap/kernel/application';
import { OrderInventoryConfirmationRequestedConsumer } from '../order/order-inventory-confirmation-requested.consumer';
import { OrderInventoryReleaseRequestedConsumer } from '../order/order-inventory-release-requested.consumer';
import { OrderInventoryReservationRequestedConsumer } from '../order/order-inventory-reservation-requested.consumer';
import { AdjustStockHandler } from './commands/adjust-stock.handler';
import { ConfirmInventoryHandler } from './commands/confirm-inventory.handler';
import { ReleaseInventoryHandler } from './commands/release-inventory.handler';
import { ReserveInventoryHandler } from './commands/reserve-inventory.handler';
import { StockMovements } from './stock-movements';

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [
    ReserveInventoryHandler,
    ConfirmInventoryHandler,
    ReleaseInventoryHandler,
    AdjustStockHandler,
    StockMovements,
    DomainEventPublisher,
    PrismaProcessedInboundEventRepository,
    {
      provide: ProcessedInboundEventRepository,
      useExisting: PrismaProcessedInboundEventRepository,
    },
    OrderInventoryReservationRequestedConsumer,
    OrderInventoryConfirmationRequestedConsumer,
    OrderInventoryReleaseRequestedConsumer,
  ],
  exports: [ReserveInventoryHandler],
})
export class InventoryModule {}
