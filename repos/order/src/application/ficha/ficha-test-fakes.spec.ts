// Fakes em memória para os specs da ficha (sufixo .spec: fica fora do build).
import { jest } from 'bun:test';
import { Id } from '@tap/kernel/domain';
import { Ficha } from 'src/domain/model/ficha.aggregate';
import type { Order } from 'src/domain/model/order.aggregate';
import type { IdempotentOrderLookup } from 'src/domain/repositories/order.repository';

/** Repositório de fichas em memória, com a semântica condicional do Prisma. */
export function makeFichaRepo() {
  const rows = new Map<
    string,
    { json: ReturnType<Ficha['toJSON']>; key: string; hash: string }
  >();
  return {
    rows,
    save: jest.fn(
      async (
        ficha: Ficha,
        meta: { idempotencyKey: string; requestHash: string },
      ) => {
        const json = ficha.toJSON();
        for (const row of rows.values()) {
          if (
            row.json.code === json.code ||
            (row.json.customerId === json.customerId &&
              row.key === meta.idempotencyKey)
          ) {
            throw Object.assign(new Error('unique'), { code: 'P2002' });
          }
        }
        rows.set(json.id, {
          json,
          key: meta.idempotencyKey,
          hash: meta.requestHash,
        });
      },
    ),
    findById: jest.fn(async (id: Id) => {
      const row = rows.get(id.toJSON());
      return row ? Ficha.fromJSON(row.json) : null;
    }),
    findByCode: jest.fn(async (code: string) => {
      for (const row of rows.values()) {
        if (row.json.code === code) return Ficha.fromJSON(row.json);
      }
      return null;
    }),
    findByIdempotencyKey: jest.fn(async (customerId: string, key: string) => {
      for (const row of rows.values()) {
        if (row.json.customerId === customerId && row.key === key) {
          return { ficha: Ficha.fromJSON(row.json), requestHash: row.hash };
        }
      }
      return null;
    }),
    markRedeemed: jest.fn(async (ficha: Ficha) => {
      const json = ficha.toJSON();
      const row = rows.get(json.id);
      if (!row || row.json.redeemedAt !== null) return false;
      row.json = {
        ...row.json,
        redeemedAt: json.redeemedAt,
        redeemedBy: json.redeemedBy,
        orderId: json.orderId,
      };
      return true;
    }),
  };
}

/** Repositório de pedidos em memória: só o que a ficha usa. */
export function makeOrderRepo() {
  const byKey = new Map<string, IdempotentOrderLookup>();
  return {
    byKey,
    save: jest.fn(
      async (
        order: Order,
        meta: {
          correlationId: string;
          idempotencyKey?: string;
          requestHash?: string;
        },
      ) => {
        const json = order.toJSON();
        const key = `${json.customerId}:${meta.idempotencyKey}`;
        if (byKey.has(key)) {
          throw Object.assign(new Error('unique'), { code: 'P2002' });
        }
        byKey.set(key, {
          order,
          correlationId: meta.correlationId,
          requestHash: meta.requestHash ?? null,
        });
        return { createdAt: new Date() };
      },
    ),
    findByIdempotencyKey: jest.fn(
      async (customerId: string, key: string) =>
        byKey.get(`${customerId}:${key}`) ?? null,
    ),
  };
}

export function makePublisher() {
  return {
    publishFrom: jest.fn(async (aggregate: { pullDomainEvents(): unknown[] }) =>
      aggregate.pullDomainEvents(),
    ),
  };
}

export function idFor(value: string): Id {
  return new Id(value);
}
