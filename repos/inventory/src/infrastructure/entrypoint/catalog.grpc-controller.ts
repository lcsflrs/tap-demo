import { Controller, UseFilters } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  GetShopOffersRequest,
  GetShopOffersResponse,
  ListShopCatalogRequest,
  ListShopCatalogResponse,
} from '@tap/contracts/inventory/v1';
import { ShopCatalogQuery } from 'src/application/catalog/queries/shop-catalog.handler';
import type { ShopCatalogView } from 'src/application/catalog/queries/shop-catalog.handler';
import { ShopOffersQuery } from 'src/application/catalog/queries/shop-offers.handler';
import type { ShopOfferView } from 'src/application/catalog/shop-offer-catalog';
import { GrpcExceptionFilter } from '../filters/grpc-exception.filter';

/**
 * Leitura do catálogo: pelo order no createOrder (ADR-011) e pelo api-gateway
 * para o catálogo da loja (ADR-015). Só consulta.
 */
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

  /** Campos opcionais viram '' no proto (proto3 sem `optional`). */
  @GrpcMethod('CatalogService', 'ListShopCatalog')
  async listShopCatalog(
    request: ListShopCatalogRequest,
  ): Promise<ListShopCatalogResponse> {
    const view: ShopCatalogView = await this.queryBus.execute(
      new ShopCatalogQuery(request.shopId),
    );
    return {
      categories: view.categories,
      items: view.items.map((item) => ({
        productId: item.productId,
        name: item.name,
        categoryId: item.categoryId ?? '',
        dosage: item.dosage ?? '',
        containerType: item.containerType ?? '',
        priceInCents: item.priceInCents,
      })),
    };
  }
}
