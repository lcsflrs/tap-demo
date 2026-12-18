import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { Order } from 'src/domain/model/order.aggregate';
import {
  IdempotentOrderLookup,
  OrderConcurrencyError,
  OrderCreationMeta,
  OrderRepository,
  SagaTimeoutCandidate,
} from 'src/domain/repositories/order.repository';
import { OrderMapper } from './order.mapper';

@Injectable()
export class OrderPrismaRepository extends OrderRepository {
  constructor(
    private readonly txHost: TransactionHost<TransactionalAdapterPrisma>,
  ) {
    super();
  }

  async save(
    order: Order,
    meta: OrderCreationMeta,
  ): Promise<{ createdAt: Date }> {
    const created = await this.txHost.tx.order.create({
      data: {
        ...OrderMapper.toPersistence(order),
        correlationId: meta.correlationId,
        idempotencyKey: meta.idempotencyKey ?? null,
        requestHash: meta.requestHash ?? null,
      },
    });
    order.markPersisted(created.version);
    return { createdAt: created.createdAt };
  }

  async update(order: Order): Promise<void> {
    const expectedVersion = order.version;
    const { count } = await this.txHost.tx.order.updateMany({
      where: { id: order.id.toJSON(), version: expectedVersion },
      data: {
        ...OrderMapper.toUpdatePersistence(order),
        version: { increment: 1 },
      },
    });
    if (count === 0) {
      throw new OrderConcurrencyError(order.id.toJSON(), expectedVersion);
    }
    order.markPersisted(expectedVersion + 1);
  }

  async findByIdempotencyKey(
    customerId: string,
    idempotencyKey: string,
  ): Promise<IdempotentOrderLookup | null> {
    const row = await this.txHost.tx.order.findUnique({
      where: { customerId_idempotencyKey: { customerId, idempotencyKey } },
      include: { items: true },
    });
    if (!row) return null;
    return {
      order: OrderMapper.toDomain(row),
      correlationId: row.correlationId,
      requestHash: row.requestHash,
    };
  }

  async findSagaTimeoutCandidates(
    cutoff: Date,
    limit: number,
    maxReemits: number,
  ): Promise<SagaTimeoutCandidate[]> {
    const rows = await this.txHost.tx.order.findMany({
      where: {
        status: 'PROCESSING',
        sagaStep: { not: 'DONE' },
        sagaStepChangedAt: { lt: cutoff },
        NOT: [
          // Confirmação já escalada: o watchdog não tem mais o que fazer.
          {
            sagaStep: 'AWAITING_CONFIRM',
            sagaStepTimeouts: { gt: maxReemits },
          },
          // Comando ainda na outbox (PENDING, ou CLAIMED com o publish preso
          // num broker fora): o participante nem recebeu o pedido.
          {
            domainEvents: {
              some: {
                outboxMessages: {
                  some: { status: { in: ['PENDING', 'CLAIMED'] } },
                },
              },
            },
          },
        ],
      },
      orderBy: { sagaStepChangedAt: 'asc' },
      take: limit,
      select: {
        id: true,
        correlationId: true,
        domainEvents: {
          orderBy: { occurredAt: 'asc' },
          take: 1,
          select: {
            outboxMessages: { take: 1, select: { correlationId: true } },
          },
        },
      },
    });
    return rows.map((row) => ({
      orderId: row.id,
      // Pedidos anteriores à coluna correlationId: o fluxo está na outbox.
      correlationId:
        row.correlationId ??
        row.domainEvents[0]?.outboxMessages[0]?.correlationId ??
        null,
    }));
  }

  async findById(id: Id): Promise<Order | null> {
    const row = await this.txHost.tx.order.findUnique({
      where: { id: id.toJSON() },
      include: { items: true },
    });
    return row ? OrderMapper.toDomain(row) : null;
  }

  async findCustomerIds(ids: Id[]): Promise<Map<string, string>> {
    const rows = await this.txHost.tx.order.findMany({
      where: { id: { in: ids.map((id) => id.toJSON()) } },
      select: { id: true, customerId: true },
    });
    return new Map(rows.map((row) => [row.id, row.customerId]));
  }
}
