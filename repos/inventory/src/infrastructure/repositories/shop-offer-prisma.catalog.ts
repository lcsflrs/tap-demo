import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { ShopOfferCatalog } from 'src/application/catalog/shop-offer-catalog';
import type {
  CatalogEntryView,
  ShopOfferView,
} from 'src/application/catalog/shop-offer-catalog';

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

  async listActiveOffers(
    shopId: number,
    limit: number,
  ): Promise<CatalogEntryView[]> {
    const rows = await this.txHost.tx.shopOffer.findMany({
      where: { shopId, active: true },
      include: { product: { include: { category: true } } },
      // Sem categoria no fim: ASC no Postgres põe NULL por último.
      orderBy: [
        { product: { category: { position: 'asc' } } },
        { product: { category: { id: 'asc' } } },
        { product: { position: 'asc' } },
        { product: { name: 'asc' } },
        { productId: 'asc' },
      ],
      take: limit,
    });
    return rows.map((row) => ({
      productId: row.productId,
      name: row.product.name,
      category: row.product.category
        ? { id: row.product.category.id, title: row.product.category.title }
        : null,
      dosage: row.product.dosage,
      containerType: row.product.containerType,
      priceInCents: row.priceInCents,
    }));
  }
}
