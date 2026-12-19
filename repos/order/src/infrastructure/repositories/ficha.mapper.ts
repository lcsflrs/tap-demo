import type { Prisma } from '../../../generated/prisma/client';
import { Ficha } from 'src/domain/model/ficha.aggregate';

type FichaRow = Prisma.FichaGetPayload<{ include: { items: true } }>;

export const FichaMapper = {
  toDomain(row: FichaRow): Ficha {
    return Ficha.fromJSON({
      id: row.id,
      code: row.code,
      customerId: row.customerId,
      shopId: row.shopId,
      installments: row.installments,
      totalInCents: row.totalInCents,
      items: row.items.map((item) => ({
        productId: item.productId,
        productName: item.productName,
        quantity: item.quantity,
        unitPriceInCents: item.unitPriceInCents,
      })),
      createdAt: row.createdAt,
      expiresAt: row.expiresAt,
      redeemedAt: row.redeemedAt,
      redeemedBy: row.redeemedBy,
      orderId: row.orderId,
      paymentMethod: row.paymentMethod,
      cardId: row.cardId,
    });
  },
};
