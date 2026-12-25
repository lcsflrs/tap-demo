import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { Operation } from 'src/domain/model/operation.aggregate';
import { OperationName } from 'src/domain/model/operation-name';
import {
  OperationRepository,
  WorkerChange,
} from 'src/domain/repositories/operation.repository';
import type { PrismaClient } from '../../../generated/prisma/client';
import { OperationMapper } from './operation.mapper';

@Injectable()
export class OperationPrismaRepository extends OperationRepository {
  constructor(
    private readonly txHost: TransactionHost<
      TransactionalAdapterPrisma<PrismaClient>
    >,
  ) {
    super();
  }

  async save(operation: Operation): Promise<void> {
    await this.txHost.tx.operation.create({
      data: OperationMapper.toPersistence(operation),
    });
  }

  async update(
    operation: Operation,
    expectedSellerId: Id | null,
  ): Promise<boolean> {
    const { count } = await this.txHost.tx.operation.updateMany({
      where: {
        id: operation.id.toJSON(),
        partnerId: operation.partnerId.toJSON(),
        sellerId: expectedSellerId?.toJSON() ?? null,
      },
      data: OperationMapper.toUpdatePersistence(operation),
    });
    return count === 1;
  }

  async saveWorker(
    operation: Operation,
    workerId: Id,
    change: WorkerChange,
  ): Promise<void> {
    const worker = operation.workerSnapshot(workerId);
    const operationId = operation.id.toJSON();
    if (change === 'add') {
      await this.txHost.tx.operationWorker.create({
        data: { operationId, ...worker },
      });
      return;
    }
    await this.txHost.tx.operationWorker.update({
      where: { id: worker.id, operationId },
      data:
        change === 'role'
          ? { role: worker.role }
          : { accessStatus: worker.accessStatus },
    });
  }

  async findById(
    id: Id,
    options?: { forUpdate: boolean },
  ): Promise<Operation | null> {
    if (options?.forUpdate) {
      // O UPDATE de Seller disputa a mesma linha. Leia o roster após adquirir
      // o lock para ver a transição anterior e serializar a versão do stream.
      const locked = await this.txHost.tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "partner"."Operation" WHERE id = ${id.toJSON()} FOR UPDATE
      `;
      if (locked.length === 0) return null;
    }
    const row = await this.txHost.tx.operation.findUnique({
      where: { id: id.toJSON() },
      include: { workers: true },
    });
    return row ? OperationMapper.toDomain(row) : null;
  }

  async existsByPartnerAndName(
    partnerId: Id,
    name: OperationName,
  ): Promise<boolean> {
    const count = await this.txHost.tx.operation.count({
      where: {
        partnerId: partnerId.toJSON(),
        name: name.toJSON(),
      },
    });
    return count > 0;
  }

  async findByPartnerId(partnerId: Id): Promise<Operation[]> {
    const rows = await this.txHost.tx.operation.findMany({
      where: { partnerId: partnerId.toJSON() },
      include: { workers: true },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((row) => OperationMapper.toDomain(row));
  }
}
