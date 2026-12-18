import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { ShopOfferCatalog } from 'src/application/catalog/shop-offer-catalog';
import type { ShopOfferView } from 'src/application/catalog/shop-offer-catalog';

@Injectable()
export class ShopOfferPrismaCatalog implements ShopOfferCatalog {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {}

  async findOffers(
    shopId: number,
    productIds: string[],
  ): Promise<ShopOfferView[]> {
    const rows = await this.txHost.tx.shopOffer.findMany({
      where: { shopId, productId: { in: productIds } },
      include: { product: { select: { name: true } } },
    });
    return rows.map((row) => ({
      productId: row.productId,
      name: row.product.name,
      priceInCents: row.priceInCents,
      active: row.active,
    }));
  }
}
