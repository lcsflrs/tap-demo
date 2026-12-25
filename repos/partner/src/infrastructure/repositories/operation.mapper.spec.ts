import { describe, expect, it } from 'bun:test';
import { Id } from '@tap/kernel/domain';
import { OperationKind } from 'src/domain/model/operation-kind.enum';
import { Operation } from 'src/domain/model/operation.aggregate';
import { OperationName } from 'src/domain/model/operation-name';
import { WorkerAccessStatus } from 'src/domain/model/worker-access-status.enum';
import { WorkerRole } from 'src/domain/model/worker-role.enum';
import { OperationMapper } from './operation.mapper';

const persistedRow = {
  id: 'operation-1',
  partnerId: 'partner-1',
  name: '  Operação Central  ',
  kind: OperationKind.ESTABLISHMENT,
  sellerId: null,
  workers: [],
  createdAt: new Date('2026-09-02T01:00:00.000Z'),
  updatedAt: new Date('2026-09-02T01:00:00.000Z'),
};

describe('OperationMapper', () => {
  it('mapeia ownership, nome exato, kind e Seller opcional', () => {
    const operation = Operation.createEstablishment(
      new Id('operation-1'),
      new Id('partner-1'),
      OperationName.create('  Operação Central  '),
    );

    expect(OperationMapper.toPersistence(operation)).toEqual({
      id: 'operation-1',
      partner: { connect: { id: 'partner-1' } },
      name: '  Operação Central  ',
      kind: OperationKind.ESTABLISHMENT,
      sellerId: null,
    });
  });

  it('reidrata uma Operation com roster vazio sem emitir eventos', () => {
    const operation = OperationMapper.toDomain(persistedRow);

    expect(operation.toJSON()).toEqual({
      id: 'operation-1',
      partnerId: 'partner-1',
      name: '  Operação Central  ',
      kind: OperationKind.ESTABLISHMENT,
      sellerId: null,
      workers: [],
    });
    expect(operation.pullDomainEvents()).toEqual([]);
  });

  it('preserva o roster no create e reidrata sem vazar campos de persistência', () => {
    const worker = {
      id: Id.generate().toJSON(),
      authSubjectId: Id.generate().toJSON(),
      role: WorkerRole.MANAGER,
      accessStatus: WorkerAccessStatus.ACTIVE,
    };
    const operation = OperationMapper.toDomain({
      ...persistedRow,
      workers: [
        {
          ...worker,
          operationId: persistedRow.id,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    expect(operation.roster).toEqual([worker]);
    expect(operation.pullDomainEvents()).toEqual([]);
    expect(OperationMapper.toPersistence(operation).workers).toEqual({
      createMany: { data: [worker] },
    });
    expect(OperationMapper.toUpdatePersistence(operation)).toEqual({
      sellerId: null,
    });
  });

  it('mapeia a referência de Seller no update para o passo correspondente', () => {
    const operation = Operation.createEstablishment(
      new Id('operation-1'),
      new Id('partner-1'),
      OperationName.create('Operação'),
    );
    operation.selectInitialSeller(new Id('seller-1'));

    expect(OperationMapper.toUpdatePersistence(operation)).toEqual({
      sellerId: 'seller-1',
    });
  });
});
