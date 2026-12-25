import { OperationKind } from 'src/domain/model/operation-kind.enum';
import { Operation } from 'src/domain/model/operation.aggregate';
import { WorkerAccessStatus } from 'src/domain/model/worker-access-status.enum';
import { WorkerRole } from 'src/domain/model/worker-role.enum';
import type { Prisma } from '../../../generated/prisma/client';
import type { OperationKind as PrismaOperationKind } from '../../../generated/prisma/enums';

export type OperationPersistenceRow = Prisma.OperationGetPayload<{
  include: { workers: true };
}>;

export class OperationMapper {
  static toPersistence(operation: Operation): Prisma.OperationCreateInput {
    const snapshot = operation.toJSON();
    return {
      id: snapshot.id,
      partner: { connect: { id: snapshot.partnerId } },
      name: snapshot.name,
      kind: snapshot.kind as PrismaOperationKind,
      sellerId: snapshot.sellerId,
      ...(snapshot.workers.length > 0 && {
        workers: { createMany: { data: snapshot.workers } },
      }),
    };
  }

  static toUpdatePersistence(
    operation: Operation,
  ): Prisma.OperationUpdateManyMutationInput {
    return { sellerId: operation.sellerId?.toJSON() ?? null };
  }

  static toDomain(row: OperationPersistenceRow): Operation {
    return Operation.fromJSON({
      id: row.id,
      partnerId: row.partnerId,
      name: row.name,
      kind: row.kind as OperationKind,
      sellerId: row.sellerId,
      workers: row.workers.map((worker) => ({
        id: worker.id,
        authSubjectId: worker.authSubjectId,
        role: worker.role as WorkerRole,
        accessStatus: worker.accessStatus as WorkerAccessStatus,
      })),
    });
  }
}
