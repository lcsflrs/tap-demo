import { Module } from '@nestjs/common';
import { DomainEventConsumer } from './domain-event.consumer';
import { EventStreamService } from './event-stream.service';
import { OwnerIndex } from './owner-index';

@Module({
  providers: [
    EventStreamService,
    DomainEventConsumer,
    {
      provide: OwnerIndex,
      useFactory: () => {
        const max = Number(process.env.REALTIME_OWNER_INDEX_MAX);
        return new OwnerIndex(Number.isInteger(max) && max > 0 ? max : 50_000);
      },
    },
  ],
  exports: [EventStreamService],
})
export class EventStreamModule {}
