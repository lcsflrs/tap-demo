type GroupableRow = {
  id: string;
  envelope: unknown;
  correlationId: string;
  createdAt: Date | string;
};

/**
 * Divide o lote em grupos que precisam sair em ordem: linhas que compartilham
 * agregado (`envelope.aggregateId`) ou fluxo (`correlationId`) ficam juntas,
 * mesmo que por transitividade. Cada grupo vem ordenado por `createdAt, id`;
 * os grupos, pela primeira linha. O `RETURNING` do claim não garante ordem.
 */
export function groupForPublication<T extends GroupableRow>(rows: T[]): T[][] {
  const sorted = [...rows].sort(compareRows);
  const parent = sorted.map((_, i) => i);
  const find = (i: number): number => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]];
      i = parent[i];
    }
    return i;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
  };

  const firstByKey = new Map<string, number>();
  sorted.forEach((row, i) => {
    for (const key of keysOf(row)) {
      const seen = firstByKey.get(key);
      if (seen === undefined) firstByKey.set(key, i);
      else union(seen, i);
    }
  });

  const groups = new Map<number, T[]>();
  sorted.forEach((row, i) => {
    const root = find(i);
    const group = groups.get(root) ?? [];
    group.push(row);
    groups.set(root, group);
  });
  return [...groups.entries()]
    .sort(([a], [b]) => a - b)
    .map(([, group]) => group);
}

function keysOf(row: GroupableRow): string[] {
  const keys = [`c:${row.correlationId}`];
  const envelope = row.envelope as { aggregateId?: unknown } | null;
  const aggregateId =
    envelope && typeof envelope === 'object' ? envelope.aggregateId : undefined;
  if (typeof aggregateId === 'string' && aggregateId !== '') {
    keys.push(`a:${aggregateId}`);
  }
  return keys;
}

function compareRows(a: GroupableRow, b: GroupableRow): number {
  const diff = toTime(a.createdAt) - toTime(b.createdAt);
  if (diff !== 0) return diff;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

function toTime(value: Date | string): number {
  return value instanceof Date ? value.getTime() : new Date(value).getTime();
}
