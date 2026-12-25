import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { ActivateWorkerOperationalAccessHandler } from './commands/activate-worker-operational-access.handler';
import { AddWorkerToRosterHandler } from './commands/add-worker-to-roster.handler';
import { ChangeWorkerRoleHandler } from './commands/change-worker-role.handler';
import { CreateEstablishmentHandler } from './commands/create-establishment.handler';
import { DeactivateWorkerOperationalAccessHandler } from './commands/deactivate-worker-operational-access.handler';
import { SelectOperationSellerHandler } from './commands/select-operation-seller.handler';

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [
    CreateEstablishmentHandler,
    SelectOperationSellerHandler,
    AddWorkerToRosterHandler,
    ChangeWorkerRoleHandler,
    ActivateWorkerOperationalAccessHandler,
    DeactivateWorkerOperationalAccessHandler,
    DomainEventPublisher,
  ],
})
export class OperationModule {}
