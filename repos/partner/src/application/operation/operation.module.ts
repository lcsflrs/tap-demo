import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { CreateEstablishmentHandler } from './commands/create-establishment.handler';
import { SelectOperationSellerHandler } from './commands/select-operation-seller.handler';

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [
    CreateEstablishmentHandler,
    SelectOperationSellerHandler,
    DomainEventPublisher,
  ],
})
export class OperationModule {}
