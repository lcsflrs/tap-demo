export type OutboxStatus = 'PENDING' | 'CLAIMED' | 'PUBLISHED' | 'FAILED';

export const OutboxStatusValues = {
  PENDING: 'PENDING' as const,
  CLAIMED: 'CLAIMED' as const,
  PUBLISHED: 'PUBLISHED' as const,
  FAILED: 'FAILED' as const,
};

export type DomainEventDelegate = {
  create: (args: {
    data: {
      id: string;
      aggregateType: string;
      aggregateId: string;
      aggregateVersion: number;
      eventType: string;
      eventVersion: number;
      payload: unknown;
      occurredAt: Date;
    };
  }) => Promise<unknown>;
  findFirst: (args: {
    where: { aggregateType: string; aggregateId: string };
    orderBy: { aggregateVersion: 'desc' };
    select: { aggregateVersion: true };
  }) => Promise<{ aggregateVersion: number } | null>;
};

export type MessageOutboxDelegate = {
  create: (args: {
    data: {
      routingKey: string;
      envelope: unknown;
      correlationId: string;
      causationId: string | null;
      domainEvent?: { connect: { id: string } };
    };
  }) => Promise<unknown>;
  findMany: (args: {
    where: { status: OutboxStatus };
    orderBy: { createdAt: 'asc' };
    take: number;
    select: {
      id: true;
      routingKey: true;
      envelope: true;
      attempts: true;
    };
  }) => Promise<
    Array<{
      id: string;
      routingKey: string;
      envelope: unknown;
      attempts: number;
    }>
  >;
  count: (args: {
    where:
      | { status: OutboxStatus; createdAt?: { lt: Date } }
      | {
          OR: Array<
            | { status: OutboxStatus; createdAt: { lt: Date } }
            | { status: OutboxStatus; claimedAt: { lt: Date } }
          >;
        };
  }) => Promise<number>;
  updateMany: (args: {
    where: {
      id?: string | { in: string[] };
      claimedBy: string;
      status: OutboxStatus;
    };
    data: {
      status: OutboxStatus;
      claimedBy: null;
      claimedAt: null;
      lastError?: string;
      attempts?: number;
    };
  }) => Promise<{ count: number }>;
  update: (args: {
    where: { id: string };
    data: {
      status?: OutboxStatus;
      publishedAt?: Date;
      lastError?: string | null;
      attempts?: number;
      claimedBy?: null;
      claimedAt?: null;
    };
  }) => Promise<unknown>;
};

/** SQL cru: o claim usa `FOR UPDATE SKIP LOCKED`, que o Prisma não expõe. */
export type KernelRawClient = {
  $queryRawUnsafe: <T = unknown>(
    query: string,
    ...values: unknown[]
  ) => Promise<T>;
  $executeRawUnsafe: (query: string, ...values: unknown[]) => Promise<number>;
};

export type ProcessedInboundEventDelegate = {
  createMany: (args: {
    data: { eventId: string; eventType: string }[];
    skipDuplicates: true;
  }) => Promise<{ count: number }>;
};

export type KernelPrismaTransaction = {
  messageOutbox: MessageOutboxDelegate;
  processedInboundEvent: ProcessedInboundEventDelegate;
  [key: string]: unknown;
};

export type KernelPrismaClient = KernelRawClient & {
  messageOutbox: MessageOutboxDelegate;
  $transaction: <T>(fn: (tx: KernelRawClient) => Promise<T>) => Promise<T>;
};
