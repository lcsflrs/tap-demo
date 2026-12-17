import { Module } from '@nestjs/common';
import { OutboxHealth } from './outbox-health';
import { OutboxWorkerService } from './outbox-worker.service';

@Module({
  providers: [OutboxWorkerService, OutboxHealth],
  exports: [OutboxHealth],
})
export class OutboxModule {}
