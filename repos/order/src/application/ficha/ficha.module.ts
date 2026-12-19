import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { InfrastructureModule } from '../../infrastructure/infrastructure.module';
import { CreateFichaHandler } from './commands/create-ficha.handler';
import { RedeemFichaHandler } from './commands/redeem-ficha.handler';
import { CounterFichaHandler } from './queries/counter-ficha.handler';
import { FichaByIdHandler } from './queries/ficha-by-id.handler';

/** Ficha do checkout e leitura no balcão (US-30b, ADR-016). */
@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [
    CreateFichaHandler,
    RedeemFichaHandler,
    FichaByIdHandler,
    CounterFichaHandler,
    DomainEventPublisher,
  ],
})
export class FichaModule {}
