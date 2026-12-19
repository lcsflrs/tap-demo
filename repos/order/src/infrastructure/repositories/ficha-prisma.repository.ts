import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { Ficha } from 'src/domain/model/ficha.aggregate';
import {
  FichaRepository,
  IdempotentFichaLookup,
} from 'src/domain/repositories/ficha.repository';
import type { PaymentMethod as PrismaPaymentMethod } from '../../../generated/prisma/enums';
import { FichaMapper } from './ficha.mapper';

@Injectable()
export class FichaPrismaRepository extends FichaRepository {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {
    super();
  }

  async save(
    ficha: Ficha,
    meta: { idempotencyKey: string; requestHash: string },
  ): Promise<void> {
    const json = ficha.toJSON();
    await this.txHost.tx.ficha.create({
      data: {
        id: json.id,
        code: json.code,
        customerId: json.customerId,
        shopId: json.shopId,
        installments: json.installments,
        idempotencyKey: meta.idempotencyKey,
        requestHash: meta.requestHash,
        totalInCents: json.totalInCents,
        createdAt: json.createdAt,
        expiresAt: json.expiresAt,
        paymentMethod: json.paymentMethod as PrismaPaymentMethod | null,
        cardId: json.cardId,
        items: {
          create: json.items.map((item) => ({
            productId: item.productId,
            productName: item.productName,
            quantity: item.quantity,
            unitPriceInCents: item.unitPriceInCents,
          })),
        },
      },
    });
  }

  async findById(id: Id): Promise<Ficha | null> {
    const row = await this.txHost.tx.ficha.findUnique({
      where: { id: id.toJSON() },
      include: { items: true },
    });
    return row ? FichaMapper.toDomain(row) : null;
  }

  async findByCode(code: string): Promise<Ficha | null> {
    const row = await this.txHost.tx.ficha.findUnique({
      where: { code },
      include: { items: true },
    });
    return row ? FichaMapper.toDomain(row) : null;
  }

  async findByIdempotencyKey(
    customerId: string,
    idempotencyKey: string,
  ): Promise<IdempotentFichaLookup | null> {
    const row = await this.txHost.tx.ficha.findUnique({
      where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
      include: { items: true },
    });
    if (!row) return null;
    return { ficha: FichaMapper.toDomain(row), requestHash: row.requestHash };
  }

  async markRedeemed(ficha: Ficha): Promise<boolean> {
    const json = ficha.toJSON();
    const { count } = await this.txHost.tx.ficha.updateMany({
      where: { id: json.id, redeemedAt: null },
      data: {
        redeemedAt: json.redeemedAt,
        redeemedBy: json.redeemedBy,
        orderId: json.orderId,
      },
    });
    return count === 1;
  }
}
