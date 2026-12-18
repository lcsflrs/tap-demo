import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Inject, Injectable } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import {
  PRISMA_MODULE_OPTIONS,
  assertSchemaName,
} from '@tap/kernel/infrastructure';
import { StockItem } from 'src/domain/model/stock-item.aggregate';
import {
  StockConcurrencyError,
  StockRepository,
} from 'src/domain/repositories/stock.repository';

type StockRow = {
  shopId: number;
  productId: string;
  onHand: number;
  reserved: number;
  version: number;
};

/** A loja é INTEGER na tabela; o Id do domínio vira número só aqui. */
function shopNumber(shopId: Id): number {
  const value = Number(shopId.toJSON());
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`Invalid shop id for stock: ${shopId.toJSON()}`);
  }
  return value;
}

/**
 * Adapter do saldo (ADR-014). O `FOR UPDATE` exige SQL cru, qualificado à
 * mão pelo schema: o Prisma só qualifica as queries do ORM.
 */
@Injectable()
export class StockItemPrismaRepository extends StockRepository {
  private readonly stockTable: string;
  private readonly offerTable: string;

  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
    @Inject(PRISMA_MODULE_OPTIONS) prismaOptions: { schema: string },
  ) {
    super();
    const schema = assertSchemaName(prismaOptions.schema);
    this.stockTable = `"${schema}"."StockItem"`;
    this.offerTable = `"${schema}"."ShopOffer"`;
  }

  async lockForUpdate(shopId: Id, productIds: Id[]): Promise<StockItem[]> {
    if (productIds.length === 0) return [];
    const rows = await this.txHost.tx.$queryRawUnsafe<StockRow[]>(
      `SELECT "shopId", "productId", "onHand", "reserved", "version"
         FROM ${this.stockTable}
        WHERE "shopId" = $1 AND "productId" = ANY($2::text[])
        ORDER BY "productId"
          FOR UPDATE`,
      shopNumber(shopId),
      [...new Set(productIds.map((id) => id.toJSON()))],
    );
    return rows.map(toDomain);
  }

  async lockOrCreate(shopId: Id, productId: Id): Promise<StockItem | null> {
    await this.txHost.tx.$executeRawUnsafe(
      `INSERT INTO ${this.stockTable} ("shopId", "productId")
       SELECT o."shopId", o."productId" FROM ${this.offerTable} o
        WHERE o."shopId" = $1 AND o."productId" = $2
       ON CONFLICT ("shopId", "productId") DO NOTHING`,
      shopNumber(shopId),
      productId.toJSON(),
    );
    const [item] = await this.lockForUpdate(shopId, [productId]);
    return item ?? null;
  }

  async save(item: StockItem): Promise<void> {
    const updated = await this.txHost.tx.$executeRawUnsafe(
      `UPDATE ${this.stockTable}
          SET "onHand" = $3, "reserved" = $4, "version" = "version" + 1,
              "updatedAt" = CURRENT_TIMESTAMP
        WHERE "shopId" = $1 AND "productId" = $2 AND "version" = $5`,
      shopNumber(item.shopId),
      item.productId.toJSON(),
      item.onHand,
      item.reserved,
      item.version,
    );
    if (updated !== 1) {
      throw new StockConcurrencyError(item.shopId, item.productId);
    }
  }
}

function toDomain(row: StockRow): StockItem {
  return new StockItem(
    new Id(String(row.shopId)),
    new Id(row.productId),
    row.onHand,
    row.reserved,
    row.version,
  );
}
