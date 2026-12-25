import { BadRequestException, NotFoundException } from '@nestjs/common';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import {
  Operation,
  WorkerNotFoundError,
} from 'src/domain/model/operation.aggregate';
import { WorkerAccessStatus } from 'src/domain/model/worker-access-status.enum';
import { WorkerRole } from 'src/domain/model/worker-role.enum';
import { OperationRepository } from 'src/domain/repositories/operation.repository';

const PRODUCER = 'partner-service';

export type WorkerResult = {
  operationId: string;
  workerId: string;
  role: WorkerRole;
  accessStatus: WorkerAccessStatus;
};

export type WorkerAccessResult = WorkerResult & { correlationId?: string };

export function rosterId(value: string, field: string): Id {
  try {
    return new Id(value);
  } catch {
    throw new BadRequestException(`${field} is required`);
  }
}

export async function loadOperation(
  operations: OperationRepository,
  operationId: string,
  forUpdate: boolean,
): Promise<Operation> {
  const operation = await operations.findById(
    rosterId(operationId, 'operationId'),
    { forUpdate },
  );
  if (!operation) throw new NotFoundException('Operation not found');
  return operation;
}

export function applyRosterChange<T>(change: () => T): T {
  try {
    return change();
  } catch (error) {
    if (error instanceof WorkerNotFoundError)
      throw new NotFoundException(error.message);
    throw new BadRequestException(
      error instanceof Error ? error.message : 'Invalid worker',
    );
  }
}

export function workerResult(operation: Operation, workerId: Id): WorkerResult {
  const { id, role, accessStatus } = operation.workerSnapshot(workerId);
  return {
    operationId: operation.id.toJSON(),
    workerId: id,
    role,
    accessStatus,
  };
}

export async function changeWorkerAccess(
  operations: OperationRepository,
  publisher: DomainEventPublisher,
  command: { operationId: string; workerId: string },
  target: WorkerAccessStatus,
): Promise<WorkerAccessResult> {
  const workerId = rosterId(command.workerId, 'workerId');
  const operation = await loadOperation(operations, command.operationId, true);
  const changed = applyRosterChange(() =>
    target === WorkerAccessStatus.ACTIVE
      ? operation.activateWorker(workerId)
      : operation.deactivateWorker(workerId),
  );
  const result = workerResult(operation, workerId);
  if (!changed) return result;

  await operations.saveWorker(operation, workerId, 'accessStatus');
  const { correlationId } = await publisher.publishFrom(operation, {
    producer: PRODUCER,
  });
  return { ...result, correlationId };
}
