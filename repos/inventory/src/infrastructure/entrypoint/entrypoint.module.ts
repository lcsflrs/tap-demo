import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InventoryPrismaModule } from '../prisma/prisma-kernel.module';
import {
  OutboxEventTimeline,
  OutboxEventTimelineResolver,
} from '@tap/kernel/infrastructure';
import { InventoryAdminToken } from '../auth/inventory-admin-token';
import { CatalogGrpcController } from './catalog.grpc-controller';
import { StockAdminResolver } from './stock-admin.resolver';

@Module({
  imports: [InventoryPrismaModule, CqrsModule],
  controllers: [CatalogGrpcController],
  providers: [
    OutboxEventTimelineResolver,
    OutboxEventTimeline,
    StockAdminResolver,
    {
      provide: InventoryAdminToken,
      useFactory: () => new InventoryAdminToken(),
    },
  ],
})
export class EntrypointModule {}
