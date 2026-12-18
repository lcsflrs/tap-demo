import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InfrastructureModule } from 'src/infrastructure/infrastructure.module';
import { ShopOffersHandler } from './queries/shop-offers.handler';

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [ShopOffersHandler],
})
export class CatalogModule {}
