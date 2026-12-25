import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { ActivateBarForChargingHandler } from './commands/activate-bar-for-charging.handler';
import { CreateBarHandler } from './commands/create-bar.handler';

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [
    CreateBarHandler,
    ActivateBarForChargingHandler,
    DomainEventPublisher,
  ],
})
export class BarModule {}
