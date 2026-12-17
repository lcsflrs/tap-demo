import { describe, expect, it } from 'bun:test';
import { groupForPublication } from './outbox-groups';

function row(
  id: string,
  correlationId: string,
  aggregateId: string,
  s: number,
) {
  return {
    id,
    correlationId,
    envelope: { aggregateId },
    createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, s)),
  };
}

describe('groupForPublication', () => {
  it('junta linhas do mesmo fluxo ou do mesmo agregado, mesmo por transitividade', () => {
    const rows = [
      row('w2', 'flow-b', 'wallet-1', 3),
      row('o1', 'flow-a', 'order-1', 1),
      row('w1', 'flow-a', 'wallet-1', 2),
      row('x1', 'flow-c', 'order-9', 4),
    ];

    const groups = groupForPublication(rows).map((g) => g.map((r) => r.id));

    expect(groups).toEqual([['o1', 'w1', 'w2'], ['x1']]);
  });

  it('ordena cada grupo por createdAt e desempata por id', () => {
    const rows = [
      row('b', 'flow', 'agg', 1),
      row('c', 'flow', 'agg', 0),
      row('a', 'flow', 'agg', 1),
    ];

    expect(groupForPublication(rows)[0].map((r) => r.id)).toEqual([
      'c',
      'a',
      'b',
    ]);
  });

  it('aceita createdAt em texto e envelope sem aggregateId', () => {
    const rows = [
      {
        id: '2',
        correlationId: 'f',
        envelope: {},
        createdAt: '2026-01-01T00:00:02Z',
      },
      {
        id: '1',
        correlationId: 'f',
        envelope: null,
        createdAt: '2026-01-01T00:00:01Z',
      },
    ];

    expect(groupForPublication(rows)[0].map((r) => r.id)).toEqual(['1', '2']);
  });
});
