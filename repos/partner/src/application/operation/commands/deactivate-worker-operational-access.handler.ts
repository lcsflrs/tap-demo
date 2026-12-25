import { Transactional } from '@nestjs-cls/transactional';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { WorkerAccessStatus } from 'src/domain/model/worker-access-status.enum';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import { changeWorkerAccess, WorkerAccessResult } from '../worker-roster';

export class DeactivateWorkerOperationalAccessCommand implements ICommand {
  constructor(
    public readonly operationId: string,
    public readonly workerId: string,
  ) {}
}

@CommandHandler(DeactivateWorkerOperationalAccessCommand)
export class DeactivateWorkerOperationalAccessHandler implements ICommandHandler<
  DeactivateWorkerOperationalAccessCommand,
  WorkerAccessResult
> {
  constructor(
    private readonly operations: OperationRepository,
    private readonly publisher: DomainEventPublisher,
  ) {}

  @Transactional()
  async execute(
    command: DeactivateWorkerOperationalAccessCommand,
  ): Promise<WorkerAccessResult> {
    return changeWorkerAccess(
      this.operations,
      this.publisher,
      command,
      WorkerAccessStatus.INACTIVE,
    );
  }
}
