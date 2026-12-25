import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { describe, expect, it, jest } from 'bun:test';
import { Id } from '@tap/kernel/domain';
import { OperationKind } from 'src/domain/model/operation-kind.enum';
import { Operation } from 'src/domain/model/operation.aggregate';
import { OperationName } from 'src/domain/model/operation-name';
import { OperationPrismaRepository } from './operation-prisma.repository';

const persistedRow = {
  id: 'operation-1',
  partnerId: 'partner-1',
  name: 'Operação',
  kind: OperationKind.ESTABLISHMENT,
  sellerId: null,
  workers: [],
  createdAt: new Date('2026-09-02T01:00:00.000Z'),
  updatedAt: new Date('2026-09-02T01:00:00.000Z'),
};

function repositoryWith(
  delegate: Record<string, unknown>,
): OperationPrismaRepository {
  const txHost = {
    tx: { operation: delegate },
  } as unknown as TransactionHost<TransactionalAdapterPrisma>;
  return new OperationPrismaRepository(txHost);
}

function operation(): Operation {
  return Operation.createEstablishment(
    new Id('operation-1'),
    new Id('partner-1'),
    OperationName.create('Operação'),
  );
}

describe('OperationPrismaRepository', () => {
  it('persiste o root pelo TransactionHost', async () => {
    const create = jest.fn().mockResolvedValue(persistedRow);
    const repository = repositoryWith({ create });

    await repository.save(operation());

    expect(create).toHaveBeenCalledWith({
      data: {
        id: 'operation-1',
        partner: { connect: { id: 'partner-1' } },
        name: 'Operação',
        kind: OperationKind.ESTABLISHMENT,
        sellerId: null,
      },
    });
  });

  it('consulta identidade, unicidade e lista por Partner', async () => {
    const findUnique = jest.fn().mockResolvedValue(persistedRow);
    const count = jest.fn().mockResolvedValue(1);
    const findMany = jest.fn().mockResolvedValue([persistedRow]);
    const repository = repositoryWith({ findUnique, count, findMany });

    await expect(
      repository.findById(new Id('operation-1')),
    ).resolves.toMatchObject({ id: expect.any(Id) });
    await expect(
      repository.existsByPartnerAndName(
        new Id('partner-1'),
        OperationName.create('Operação'),
      ),
    ).resolves.toBe(true);
    await expect(
      repository.findByPartnerId(new Id('partner-1')),
    ).resolves.toHaveLength(1);

    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'operation-1' },
      include: { workers: true },
    });
    expect(count).toHaveBeenCalledWith({
      where: { partnerId: 'partner-1', name: 'Operação' },
    });
    expect(findMany).toHaveBeenCalledWith({
      where: { partnerId: 'partner-1' },
      include: { workers: true },
      orderBy: { createdAt: 'asc' },
    });
  });

  it('atualiza somente o Seller esperado e detecta uma escrita concorrente', async () => {
    const updateMany = jest
      .fn()
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 });
    const findUnique = jest.fn().mockResolvedValue(null);
    const repository = repositoryWith({ updateMany, findUnique });
    const aggregate = operation();
    aggregate.selectInitialSeller(new Id('seller-1'));

    expect(await repository.update(aggregate, null)).toBe(true);
    expect(await repository.update(aggregate, null)).toBe(false);
    await expect(
      repository.findById(new Id('operation-missing')),
    ).resolves.toBeNull();
    expect(updateMany).toHaveBeenCalledWith({
      where: { id: 'operation-1', partnerId: 'partner-1', sellerId: null },
      data: { sellerId: 'seller-1' },
    });
  });
});
