import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InventoryPrismaModule } from '../prisma/prisma-kernel.module';
import {
  OutboxEventTimeline,
  OutboxEventTimelineResolver,
} from '@tap/kernel/infrastructure';
import { CatalogGrpcController } from './catalog.grpc-controller';

@Module({
  imports: [InventoryPrismaModule, CqrsModule],
  controllers: [CatalogGrpcController],
  providers: [OutboxEventTimelineResolver, OutboxEventTimeline],
})
export class EntrypointModule {}
