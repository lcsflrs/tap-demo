import { TransactionHost } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { Operation } from 'src/domain/model/operation.aggregate';
import { OperationName } from 'src/domain/model/operation-name';
import { WorkerAccessStatus } from 'src/domain/model/worker-access-status.enum';
import { WorkerRole } from 'src/domain/model/worker-role.enum';
import { OperationRepository } from 'src/domain/repositories/operation.repository';
import {
  ActivateWorkerOperationalAccessCommand,
  ActivateWorkerOperationalAccessHandler,
} from './activate-worker-operational-access.handler';
import {
  AddWorkerToRosterCommand,
  AddWorkerToRosterHandler,
} from './add-worker-to-roster.handler';
import {
  ChangeWorkerRoleCommand,
  ChangeWorkerRoleHandler,
} from './change-worker-role.handler';
import {
  DeactivateWorkerOperationalAccessCommand,
  DeactivateWorkerOperationalAccessHandler,
} from './deactivate-worker-operational-access.handler';

function fixture() {
  const operation = Operation.createEstablishment(
    Id.generate(),
    Id.generate(),
    OperationName.create('Central'),
  );
  const id = operation.id.toJSON();
  const subject = Id.generate();
  const exists = jest.fn().mockResolvedValue(true);
  const findById = jest.fn().mockResolvedValue(operation);
  const saveWorker = jest.fn();
  const operations: OperationRepository = {
    findById,
    saveWorker,
    save: jest.fn(),
    update: jest.fn(),
    existsByPartnerAndName: jest.fn(),
    findByPartnerId: jest.fn(),
  };
  const publisher = new DomainEventPublisher(
    { nextVersion: jest.fn().mockResolvedValue(1), append: jest.fn() },
    { enqueue: jest.fn() },
  );
  const publish = jest.spyOn(publisher, 'publishFrom');
  const add = new AddWorkerToRosterHandler(operations, { exists });
  const command = new AddWorkerToRosterCommand(
    id,
    subject.toJSON(),
    WorkerRole.CASHIER,
  );
  return {
    id,
    subject,
    operation,
    operations,
    exists,
    findById,
    saveWorker,
    publisher,
    publish,
    add,
    command,
  };
}

describe('Worker roster commands', () => {
  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) =>
        (args.at(-1) as () => Promise<unknown>)(),
    } as never);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('verifica Operation antes do subject, recusa ausência e propaga falha transitória', async () => {
    const { add, command, exists, findById, saveWorker, operation } = fixture();
    findById.mockResolvedValueOnce(null);
    await expect(add.execute(command)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(exists).not.toHaveBeenCalled();
    exists.mockResolvedValueOnce(false);
    await expect(add.execute(command)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    const error = new ServiceUnavailableException();
    exists.mockRejectedValueOnce(error);
    await expect(add.execute(command)).rejects.toBe(error);
    expect(exists).toHaveBeenCalledTimes(2);
    expect(saveWorker).not.toHaveBeenCalled();
    expect(operation.roster).toEqual([]);
  });

  it('recusa role inválida e preserva a identidade sem emitir fato cadastral', async () => {
    const {
      add,
      command,
      operations,
      exists,
      subject,
      id,
      operation,
      saveWorker,
    } = fixture();
    await expect(
      add.execute(
        new AddWorkerToRosterCommand(
          id,
          subject.toJSON(),
          'PROMOTER' as WorkerRole,
        ),
      ),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(saveWorker).not.toHaveBeenCalled();
    const { workerId } = await add.execute(command);
    expect(exists).toHaveBeenCalledWith(subject);
    expect(workerId).not.toBe(subject.toJSON());
    const handler = new ChangeWorkerRoleHandler(operations);
    await handler.execute(
      new ChangeWorkerRoleCommand(id, workerId, WorkerRole.READER),
    );
    expect(operation.roster).toEqual([
      {
        id: workerId,
        authSubjectId: subject.toJSON(),
        role: WorkerRole.READER,
        accessStatus: WorkerAccessStatus.INACTIVE,
      },
    ]);
    expect(operation.pullDomainEvents()).toEqual([]);
    expect(saveWorker).toHaveBeenCalledTimes(2);
    expect(operations.update).not.toHaveBeenCalled();
  });

  it('repetições não salvam nem publicam, e cada transição usa o publisher do kernel', async () => {
    const {
      add,
      command,
      operations,
      publisher,
      publish,
      saveWorker,
      id,
      operation,
    } = fixture();
    const { workerId } = await add.execute(command);
    const enable = new ActivateWorkerOperationalAccessHandler(
      operations,
      publisher,
    );
    const disable = new DeactivateWorkerOperationalAccessHandler(
      operations,
      publisher,
    );
    const activate = new ActivateWorkerOperationalAccessCommand(id, workerId);
    const deactivate = new DeactivateWorkerOperationalAccessCommand(
      id,
      workerId,
    );
    expect((await disable.execute(deactivate)).correlationId).toBeUndefined();
    expect((await enable.execute(activate)).correlationId).toBeTruthy();
    expect((await enable.execute(activate)).correlationId).toBeUndefined();
    expect((await disable.execute(deactivate)).correlationId).toBeTruthy();
    expect((await disable.execute(deactivate)).correlationId).toBeUndefined();
    expect(saveWorker).toHaveBeenCalledTimes(3);
    expect(publish).toHaveBeenCalledTimes(2);
    expect(publish).toHaveBeenCalledWith(operation, {
      producer: 'partner-service',
    });
    expect(operations.update).not.toHaveBeenCalled();
  });
});
