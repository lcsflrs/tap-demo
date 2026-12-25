import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InfrastructureModule } from 'src/infrastructure/infrastructure.module';
import { RegisterSellerHandler } from './commands/register-seller.handler';
import { ResolveSellerHandler } from './queries/resolve-seller.handler';

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [RegisterSellerHandler, ResolveSellerHandler],
})
export class SellerModule {}
