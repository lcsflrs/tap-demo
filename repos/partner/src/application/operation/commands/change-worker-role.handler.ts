import { Transactional } from '@nestjs-cls/transactional';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { WorkerRole } from 'src/domain/model/worker-role.enum';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import {
  applyRosterChange,
  loadOperation,
  rosterId,
  WorkerResult,
  workerResult,
} from '../worker-roster';

export class ChangeWorkerRoleCommand implements ICommand {
  constructor(
    public readonly operationId: string,
    public readonly workerId: string,
    public readonly role: WorkerRole,
  ) {}
}

@CommandHandler(ChangeWorkerRoleCommand)
export class ChangeWorkerRoleHandler implements ICommandHandler<
  ChangeWorkerRoleCommand,
  WorkerResult
> {
  constructor(private readonly operations: OperationRepository) {}

  @Transactional()
  async execute(command: ChangeWorkerRoleCommand): Promise<WorkerResult> {
    const workerId = rosterId(command.workerId, 'workerId');
    const operation = await loadOperation(
      this.operations,
      command.operationId,
      true,
    );
    applyRosterChange(() => operation.changeWorkerRole(workerId, command.role));
    await this.operations.saveWorker(operation, workerId, 'role');
    return workerResult(operation, workerId);
  }
}
