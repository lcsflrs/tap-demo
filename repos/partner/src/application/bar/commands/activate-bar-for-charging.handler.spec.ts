import { TransactionHost } from '@nestjs-cls/transactional';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { afterEach, beforeEach, describe, expect, it, jest } from 'bun:test';
import { BarActivatedForChargingEvent } from 'src/domain/events/bar-activated-for-charging.event';
import { Bar } from 'src/domain/model/bar.aggregate';
import { ChargeActivationStatus } from 'src/domain/model/charge-activation-status.enum';
import { OperationName } from 'src/domain/model/operation-name';
import { Operation } from 'src/domain/model/operation.aggregate';
import {
  ActivateBarForChargingCommand,
  ActivateBarForChargingHandler,
} from './activate-bar-for-charging.handler';

describe('ActivateBarForChargingHandler', () => {
  beforeEach(() => {
    jest.spyOn(TransactionHost, 'getInstance').mockReturnValue({
      withTransaction: (...args: unknown[]) =>
        (args.at(-1) as () => Promise<unknown>)(),
    } as never);
  });
  afterEach(() => jest.restoreAllMocks());

  function setup(selected = true) {
    const owner = Operation.createEstablishment(
      Id.generate(),
      Id.generate(),
      OperationName.create('Bar Central'),
    );
    const sellerId = Id.generate();
    if (selected) owner.selectInitialSeller(sellerId);
    const bar = Bar.create(Id.generate(), owner.id);
    const command = new ActivateBarForChargingCommand(bar.id.toJSON());
    const findBar = jest.fn().mockResolvedValue(bar);
    const findOwner = jest.fn().mockResolvedValue(owner);
    const contains = jest.fn().mockResolvedValue(true);
    const resolve = jest.fn().mockResolvedValue({ sellerId });
    const lockForActivation = jest
      .fn()
      .mockResolvedValue(Bar.fromJSON(bar.toJSON()));
    const update = jest.fn();
    const append = jest.fn();
    const enqueue = jest.fn();
    const handler = new ActivateBarForChargingHandler(
      {
        findById: findBar,
        lockForActivation,
        update,
        save: jest.fn(),
        listByOwnerOperationId: jest.fn(),
      },
      {
        findById: findOwner,
        saveWorker: jest.fn(),
        save: jest.fn(),
        update: jest.fn(),
        findByPartnerId: jest.fn(),
        existsByPartnerAndName: jest.fn(),
      },
      { contains },
      { resolve },
      new DomainEventPublisher(
        { nextVersion: async () => 1, append },
        { enqueue },
      ),
    );
    const run = () => handler.execute(command);
    function expectNoWrites() {
      expect(update).not.toHaveBeenCalled();
      expect(append).not.toHaveBeenCalled();
      expect(enqueue).not.toHaveBeenCalled();
    }
    return {
      owner,
      bar,
      sellerId,
      handler,
      command,
      run,
      findBar,
      findOwner,
      contains,
      resolve,
      lockForActivation,
      update,
      append,
      enqueue,
      expectNoWrites,
    };
  }

  it('recebe só barId e rejeita entrada vazia antes do acesso ao banco', async () => {
    const { handler, command, findBar } = setup();
    expect(Object.keys(command)).toEqual(['barId']);
    await expect(
      handler.execute(new ActivateBarForChargingCommand(' ')),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(findBar).not.toHaveBeenCalled();
  });

  it('recusa Bar inexistente sem buscar a Operation', async () => {
    const ctx = setup();
    ctx.findBar.mockResolvedValue(null);
    await expect(ctx.run()).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.findOwner).not.toHaveBeenCalled();
    expect(ctx.resolve).not.toHaveBeenCalled();
    ctx.expectNoWrites();
  });

  it('recusa Operation dona inexistente', async () => {
    const ctx = setup();
    ctx.findOwner.mockResolvedValue(null);
    await expect(ctx.run()).rejects.toBeInstanceOf(NotFoundException);
    expect(ctx.findOwner).toHaveBeenCalledWith(ctx.bar.ownerOperationId);
    expect(ctx.resolve).not.toHaveBeenCalled();
    ctx.expectNoWrites();
  });

  it('exige seleção e vínculo antes de consultar payment', async () => {
    for (const selected of [false, true]) {
      const ctx = setup(selected);
      ctx.contains.mockResolvedValue(false);
      await expect(ctx.run()).rejects.toBeInstanceOf(
        PreconditionFailedException,
      );
      expect(ctx.contains).toHaveBeenCalledTimes(selected ? 1 : 0);
      expect(ctx.resolve).not.toHaveBeenCalled();
      ctx.expectNoWrites();
    }
  });

  it('preserva falha técnica do vínculo e de payment sem iniciar a escrita', async () => {
    for (const stage of ['contains', 'resolve'] as const) {
      const ctx = setup();
      const error = new ServiceUnavailableException();
      ctx[stage].mockRejectedValue(error);
      await expect(ctx.run()).rejects.toBe(error);
      expect(ctx.lockForActivation).not.toHaveBeenCalled();
      ctx.expectNoWrites();
    }
  });

  it('recusa resposta para outro Seller mesmo com vínculo local válido', async () => {
    const ctx = setup();
    ctx.resolve.mockResolvedValue({ sellerId: Id.generate() });
    await expect(ctx.run()).rejects.toBeInstanceOf(BadGatewayException);
    expect(ctx.lockForActivation).not.toHaveBeenCalled();
    ctx.expectNoWrites();
  });

  it('descarta confirmação se o contexto mudou durante o RPC', async () => {
    const ctx = setup();
    ctx.lockForActivation.mockResolvedValue(null);
    await expect(ctx.run()).rejects.toBeInstanceOf(ConflictException);
    expect(ctx.lockForActivation).toHaveBeenCalledWith(ctx.bar.id, {
      ownerOperationId: ctx.owner.id,
      partnerId: ctx.owner.partnerId,
      sellerId: ctx.sellerId,
    });
    ctx.expectNoWrites();
  });

  it('usa o Seller do dono e conserva o eventId do aggregate até o envelope', async () => {
    const ctx = setup();
    let eventId: string;
    ctx.update.mockImplementation(async (bar: Bar) => {
      const events = bar.getUncommittedEvents();
      expect(events).toHaveLength(1);
      if (!(events[0] instanceof BarActivatedForChargingEvent))
        throw new Error('Unexpected event');
      eventId = events[0].eventId;
    });
    const result = await ctx.run();
    expect(ctx.contains).toHaveBeenCalledWith(
      ctx.owner.partnerId,
      ctx.sellerId,
    );
    expect(ctx.resolve).toHaveBeenCalledWith(ctx.sellerId);
    expect(ctx.resolve).toHaveBeenCalledTimes(1);
    expect(ctx.update).toHaveBeenCalledTimes(1);
    expect(result.chargeActivationStatus).toBe(
      ChargeActivationStatus.ACTIVATED_FOR_CHARGING,
    );
    expect(eventId).toBeTruthy();
    expect(ctx.append).toHaveBeenCalledTimes(1);
    expect(ctx.append.mock.calls[0][0].eventId).toBe(eventId);
    expect(ctx.enqueue).toHaveBeenCalledTimes(1);
    expect(ctx.enqueue.mock.calls[0][0]).toMatchObject({
      domainEventId: eventId,
      envelope: {
        eventId,
        producer: 'partner-service',
        correlationId: result.correlationId,
      },
    });
  });

  it('repetição e concorrente perdedor retornam o estado sem publicar', async () => {
    for (const alreadyActive of [true, false]) {
      const ctx = setup();
      const active = Bar.fromJSON(ctx.bar.toJSON());
      active.activateForCharging(true);
      active.pullDomainEvents();
      (alreadyActive ? ctx.findBar : ctx.lockForActivation).mockResolvedValue(
        active,
      );
      expect(await ctx.run()).toEqual({
        barId: ctx.command.barId,
        ownerOperationId: ctx.owner.id.toJSON(),
        chargeActivationStatus: ChargeActivationStatus.ACTIVATED_FOR_CHARGING,
      });
      expect(ctx.resolve).toHaveBeenCalledTimes(alreadyActive ? 0 : 1);
      ctx.expectNoWrites();
    }
  });
});
