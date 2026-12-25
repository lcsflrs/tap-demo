import { TransactionHost } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { OperationName } from 'src/domain/model/operation-name';
import { Operation } from 'src/domain/model/operation.aggregate';
import {
  SelectOperationSellerCommand,
  SelectOperationSellerHandler,
} from './select-operation-seller.handler';

describe('SelectOperationSellerHandler', () => {
  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) =>
        (args.at(-1) as () => Promise<unknown>)(),
    } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  function operation(selected?: string) {
    const root = Operation.createEstablishment(
      new Id('operation-1'),
      new Id('partner-1'),
      OperationName.create('Bar Central'),
    );
    if (selected) root.selectInitialSeller(new Id(selected));
    return Operation.fromJSON(root.toJSON());
  }

  function setup(selected?: string) {
    const root = operation(selected);
    const findById = jest.fn().mockResolvedValue(root);
    const update = jest.fn().mockResolvedValue(true);
    const contains = jest.fn().mockResolvedValue(true);
    const append = jest.fn().mockResolvedValue(undefined);
    const enqueue = jest.fn().mockResolvedValue(undefined);
    const handler = new SelectOperationSellerHandler(
      {
        findById,
        update,
        saveWorker: jest.fn(),
        save: jest.fn(),
        findByPartnerId: jest.fn(),
        existsByPartnerAndName: jest.fn(),
      },
      { contains },
      new DomainEventPublisher(
        { nextVersion: async () => 1, append },
        { enqueue },
      ),
    );
    const command = new SelectOperationSellerCommand('operation-1', 'seller-1');
    return {
      handler,
      command,
      root,
      findById,
      contains,
      update,
      append,
      enqueue,
    };
  }

  it('rejeita identificadores vazios antes de consultar o banco', async () => {
    const { handler, command, findById } = setup();
    for (const field of ['operationId', 'sellerId']) {
      await expect(
        handler.execute({ ...command, [field]: ' ' }),
      ).rejects.toBeInstanceOf(BadRequestException);
    }
    expect(findById).not.toHaveBeenCalled();
  });

  it('recusa Operation ausente antes de procurar o vínculo', async () => {
    const { handler, command, findById, contains, update } = setup();
    findById.mockResolvedValue(null);
    await expect(handler.execute(command)).rejects.toBeInstanceOf(
      NotFoundException,
    );
    expect(contains).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it('R-111 exige o vínculo com o Partner persistido na Operation', async () => {
    const { handler, command, root, contains, update, append, enqueue } =
      setup();
    contains.mockResolvedValue(false);
    await expect(handler.execute(command)).rejects.toBeInstanceOf(
      UnprocessableEntityException,
    );
    expect(contains).toHaveBeenCalledWith(
      root.partnerId,
      new Id(command.sellerId),
    );
    expect(root.sellerId).toBeNull();
    expect(update).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('R-008 grava a primeira seleção antes de publicar o fato', async () => {
    const { handler, command, root, update, append, enqueue } = setup();
    expect(await handler.execute(command)).toEqual({ ...command });
    expect(update).toHaveBeenCalledWith(root, null);
    expect(append).toHaveBeenCalledTimes(1);
    expect(enqueue).toHaveBeenCalledTimes(1);
    expect(enqueue.mock.calls[0][0].domainEventId).toBe(
      append.mock.calls[0][0].eventId,
    );
  });

  it('repete o mesmo Seller e recusa substituição sem nova escrita', async () => {
    const { handler, command, update, append, enqueue } = setup('seller-1');
    expect(await handler.execute(command)).toEqual({ ...command });
    await expect(
      handler.execute({ ...command, sellerId: 'seller-2' }),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(update).not.toHaveBeenCalled();
    expect(append).not.toHaveBeenCalled();
    expect(enqueue).not.toHaveBeenCalled();
  });

  it('relê o vencedor da concorrência sem publicar o evento perdedor', async () => {
    for (const winner of ['seller-1', 'seller-2']) {
      const { command, handler, findById, update, append, enqueue } = setup();
      update.mockResolvedValue(false);
      findById
        .mockResolvedValueOnce(operation())
        .mockResolvedValueOnce(operation(winner));
      if (winner === command.sellerId) {
        expect(await handler.execute(command)).toEqual({ ...command });
      } else {
        await expect(handler.execute(command)).rejects.toBeInstanceOf(
          ConflictException,
        );
      }
      expect(findById).toHaveBeenCalledTimes(2);
      expect(append).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    }
  });

  it('propaga falha na consulta ou escrita sem publicar o evento', async () => {
    for (const stage of ['contains', 'update'] as const) {
      const ctx = setup();
      const failure = new Error('database unavailable');
      ctx[stage].mockRejectedValue(failure);
      await expect(ctx.handler.execute(ctx.command)).rejects.toBe(failure);
      expect(ctx.append).not.toHaveBeenCalled();
      expect(ctx.enqueue).not.toHaveBeenCalled();
    }
  });
});
