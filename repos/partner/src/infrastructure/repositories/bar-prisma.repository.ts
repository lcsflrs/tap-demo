import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { Bar } from 'src/domain/model/bar.aggregate';
import {
  BarActivationContext,
  BarRepository,
} from 'src/domain/repositories/bar.repository';
import { BarMapper, BarPersistenceRow } from './bar.mapper';

@Injectable()
export class BarPrismaRepository extends BarRepository {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {
    super();
  }

  async save(bar: Bar): Promise<void> {
    await this.txHost.tx.bar.create({ data: BarMapper.toPersistence(bar) });
  }

  async update(bar: Bar): Promise<void> {
    await this.txHost.tx.bar.update({
      where: {
        id: bar.id.toJSON(),
        ownerOperationId: bar.ownerOperationId.toJSON(),
      },
      data: BarMapper.toUpdatePersistence(bar),
    });
  }

  async findById(id: Id): Promise<Bar | null> {
    const row = await this.txHost.tx.bar.findUnique({
      where: { id: id.toJSON() },
    });
    return row ? BarMapper.toDomain(row) : null;
  }

  async lockForActivation(
    id: Id,
    expected: BarActivationContext,
  ): Promise<Bar | null> {
    // Serialize only this Bar. Other Bars can share the same owner and link.
    const [row] = await this.txHost.tx.$queryRaw<BarPersistenceRow[]>`
      SELECT b.id, b."ownerOperationId", b."chargeActivationStatus"::text AS "chargeActivationStatus"
      FROM partner."Bar" b
      JOIN partner."Operation" o ON o.id = b."ownerOperationId"
      JOIN partner."PartnerSeller" s
        ON s."partnerId" = o."partnerId" AND s."sellerId" = o."sellerId"
      WHERE b.id = ${id.toJSON()}
        AND o.id = ${expected.ownerOperationId.toJSON()}
        AND o."partnerId" = ${expected.partnerId.toJSON()}
        AND o."sellerId" = ${expected.sellerId.toJSON()}
      FOR UPDATE OF b FOR SHARE OF o, s
    `;
    return row ? BarMapper.toDomain(row) : null;
  }

  async listByOwnerOperationId(ownerOperationId: Id): Promise<Bar[]> {
    const rows = await this.txHost.tx.bar.findMany({
      where: { ownerOperationId: ownerOperationId.toJSON() },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => BarMapper.toDomain(row));
  }
}
