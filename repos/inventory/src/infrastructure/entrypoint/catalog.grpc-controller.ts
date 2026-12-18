import { Controller, UseFilters } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  GetShopOffersRequest,
  GetShopOffersResponse,
} from '@tap/contracts/inventory/v1';
import { ShopOffersQuery } from 'src/application/catalog/queries/shop-offers.handler';
import type { ShopOfferView } from 'src/application/catalog/shop-offer-catalog';
import { GrpcExceptionFilter } from '../filters/grpc-exception.filter';

/** Leitura do catálogo pelo order no createOrder (ADR-011). Só consulta. */
@Controller()
@UseFilters(GrpcExceptionFilter)
export class CatalogGrpcController {
  constructor(private readonly queryBus: QueryBus) {}

  @GrpcMethod('CatalogService', 'GetShopOffers')
  async getShopOffers(
    request: GetShopOffersRequest,
  ): Promise<GetShopOffersResponse> {
    const offers: ShopOfferView[] = await this.queryBus.execute(
      new ShopOffersQuery(request.shopId, request.productIds ?? []),
    );
    return { offers };
  }
}
