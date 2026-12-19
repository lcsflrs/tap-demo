import { Args, Int, Query, Resolver } from '@nestjs/graphql';
import { ShopCatalogModel } from '../../application/catalog/dto/shop-catalog.models';
import { InventoryClient } from '../clients/inventory.client';

/**
 * Catálogo da loja (ADR-015). Público, como o endpoint legado: o catálogo
 * não é dado do cliente e a loja é navegada antes do login.
 */
@Resolver()
export class CatalogResolver {
  constructor(private readonly inventoryClient: InventoryClient) {}

  @Query(() => ShopCatalogModel, {
    description: 'Catálogo da loja: ofertas ativas com categoria e preço',
  })
  shopCatalog(
    @Args('shopId', { type: () => Int }) shopId: number,
  ): Promise<ShopCatalogModel> {
    return this.inventoryClient.listShopCatalog(shopId);
  }
}
