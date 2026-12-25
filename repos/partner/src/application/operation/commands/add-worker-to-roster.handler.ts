import { Transactional } from '@nestjs-cls/transactional';
import { NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { WorkerRole } from 'src/domain/model/worker-role.enum';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import { WorkerIdentityGateway } from 'src/domain/repositories/worker-identity.gateway';
import {
  applyRosterChange,
  loadOperation,
  rosterId,
  WorkerResult,
  workerResult,
} from '../worker-roster';

export class AddWorkerToRosterCommand implements ICommand {
  constructor(
    public readonly operationId: string,
    public readonly authSubjectId: string,
    public readonly role: WorkerRole,
  ) {}
}

@CommandHandler(AddWorkerToRosterCommand)
export class AddWorkerToRosterHandler implements ICommandHandler<
  AddWorkerToRosterCommand,
  WorkerResult
> {
  constructor(
    private readonly operations: OperationRepository,
    private readonly identities: WorkerIdentityGateway,
  ) {}

  @Transactional()
  async execute(command: AddWorkerToRosterCommand): Promise<WorkerResult> {
    const operation = await loadOperation(
      this.operations,
      command.operationId,
      false,
    );
    const subject = rosterId(command.authSubjectId, 'authSubjectId');
    if (!(await this.identities.exists(subject))) {
      throw new NotFoundException('Auth subject not found');
    }

    const workerId = Id.generate();
    applyRosterChange(() =>
      operation.addWorker(workerId, subject, command.role),
    );
    await this.operations.saveWorker(operation, workerId, 'add');
    return workerResult(operation, workerId);
  }
}
