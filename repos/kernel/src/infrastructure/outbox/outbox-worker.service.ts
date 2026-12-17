import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from '@nestjs/common';
import type { KernelPrismaClient } from '../prisma/prisma-delegates';
import { OutboxStatusValues } from '../prisma/prisma-delegates';
import {
  KERNEL_PRISMA_CLIENT,
  PRISMA_MODULE_OPTIONS,
} from '../prisma/prisma.tokens';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { groupForPublication } from './outbox-groups';

export type ClaimedRow = {
  id: string;
  routingKey: string;
  envelope: unknown;
  attempts: number;
  correlationId: string;
  createdAt: Date | string;
};

/**
 * Publica a MessageOutbox no exchange topic, com várias réplicas do mesmo
 * serviço lendo a mesma tabela.
 *
 * Cada ciclo: devolve claims órfãos (reaper), reserva um lote (`CLAIMED`) numa
 * transação curta e publica fora dela. O lote é dividido em grupos que
 * compartilham agregado ou fluxo: dentro do grupo a publicação é sequencial,
 * grupos rodam em paralelo até `OUTBOX_PUBLISH_CONCURRENCY`.
 *
 * Semântica: at-least-once. Publicou e falhou ao marcar `PUBLISHED`: a linha
 * fica `CLAIMED`, o reaper a devolve e ela sai de novo; o consumidor deduplica
 * por `eventId`.
 */
@Injectable()
export class OutboxWorkerService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(OutboxWorkerService.name);
  private readonly enabled =
    (process.env.OUTBOX_WORKER_ENABLED ?? 'true').toLowerCase() !== 'false';
  private readonly pollMs = parsePositiveInt(process.env.OUTBOX_POLL_MS, 1000);
  private readonly batchSize = parsePositiveInt(
    process.env.OUTBOX_BATCH_SIZE,
    50,
  );
  private readonly maxAttempts = parsePositiveInt(
    process.env.OUTBOX_MAX_ATTEMPTS,
    10,
  );
  private readonly shutdownDrainMs = parsePositiveInt(
    process.env.OUTBOX_SHUTDOWN_DRAIN_MS,
    5000,
  );
  private readonly postPublishBackoffMs = parsePostPublishBackoff(
    process.env.OUTBOX_POST_PUBLISH_BACKOFF_MS,
  );
  private readonly concurrency = parsePositiveInt(
    process.env.OUTBOX_PUBLISH_CONCURRENCY,
    8,
  );
  private readonly claimTimeoutMs = parsePositiveInt(
    process.env.OUTBOX_CLAIM_TIMEOUT_MS,
    60_000,
  );
  /** Identifica esta instância nas linhas que ela reservou. */
  private readonly instanceId = randomUUID();
  private readonly table: string;
  private readonly lockKey: string;
  private interval: ReturnType<typeof setInterval> | undefined;
  private processing = false;
  private stopping = false;

  constructor(
    @Inject(KERNEL_PRISMA_CLIENT)
    private readonly prisma: KernelPrismaClient,
    private readonly rabbitmq: RabbitmqService,
    @Inject(PRISMA_MODULE_OPTIONS)
    prismaOptions: { schema: string },
  ) {
    const schema = assertSchemaName(prismaOptions.schema);
    this.table = `"${schema}"."MessageOutbox"`;
    this.lockKey = `tap-outbox-claim:${schema}`;
  }

  onApplicationBootstrap() {
    if (!this.enabled) {
      this.logger.log('Outbox worker disabled (OUTBOX_WORKER_ENABLED=false)');
      return;
    }
    this.interval = setInterval(() => {
      void this.dispatchPending().catch((err: unknown) =>
        this.logger.error(
          'Outbox dispatch loop crashed',
          err instanceof Error ? err.stack : String(err),
        ),
      );
    }, this.pollMs);
    void this.dispatchPending().catch((err: unknown) =>
      this.logger.error(
        'Outbox dispatch loop crashed',
        err instanceof Error ? err.stack : String(err),
      ),
    );
  }

  async onModuleDestroy() {
    this.stopping = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    const deadline = Date.now() + this.shutdownDrainMs;
    while (this.processing && Date.now() < deadline) {
      await delay(50);
    }
    if (this.processing) {
      this.logger.warn(
        `Outbox drain timeout (${this.shutdownDrainMs}ms); forcing shutdown`,
      );
    }
    await this.releaseOwnClaims();
  }

  private async dispatchPending(): Promise<void> {
    if (!this.enabled || this.processing || this.stopping) return;
    this.processing = true;
    try {
      await this.reapOrphanClaims();
      // Envelope em texto ilegível segue como texto: falha só na sua linha.
      const rows = (await this.claimBatch()).map((row) => ({
        ...row,
        envelope: tryParseEnvelope(row.envelope),
      }));
      if (rows.length === 0) return;
      const claimedAt = performance.now();
      const groups = groupForPublication(rows);
      await runWithConcurrency(groups, this.concurrency, (group) =>
        this.dispatchGroup(group, claimedAt),
      );
    } finally {
      this.processing = false;
    }
  }

  /**
   * Reserva até `batchSize` linhas PENDING, mais antigas primeiro. O advisory
   * lock serializa só este statement entre réplicas, para que o `NOT EXISTS`
   * veja o claim já commitado de outra réplica e não pegue a continuação de um
   * fluxo que ela ainda está publicando.
   */
  private async claimBatch(): Promise<ClaimedRow[]> {
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRawUnsafe(
        'SELECT pg_advisory_xact_lock(hashtext($1::text))::text AS locked',
        this.lockKey,
      );
      return tx.$queryRawUnsafe<ClaimedRow[]>(
        `WITH picked AS MATERIALIZED (
           SELECT c.id FROM ${this.table} c
            WHERE c.status = 'PENDING'
              AND NOT EXISTS (
                SELECT 1 FROM ${this.table} h
                 WHERE h."correlationId" = c."correlationId"
                   AND h.status = 'CLAIMED')
            ORDER BY c."createdAt", c.id
            LIMIT $2::int
            FOR UPDATE SKIP LOCKED)
         -- clock_timestamp(), não now(): now() é o início da transação, antes
         -- da espera pelo advisory lock, e envelheceria o claim.
         UPDATE ${this.table} o
            SET status = 'CLAIMED',
                "claimedBy" = $1::text,
                "claimedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
          WHERE o.id IN (SELECT id FROM picked)
         RETURNING o.id, o."routingKey", o.envelope, o.attempts,
                   o."correlationId", o."createdAt"`,
        this.instanceId,
        this.batchSize,
      );
    });
  }

  /** Devolve a PENDING o claim de uma réplica que morreu ou travou. */
  private async reapOrphanClaims(): Promise<void> {
    try {
      const reaped = await this.prisma.$executeRawUnsafe(
        `UPDATE ${this.table}
            SET status = 'PENDING', "claimedBy" = NULL, "claimedAt" = NULL
          WHERE status = 'CLAIMED'
            AND "claimedAt" < (now() AT TIME ZONE 'UTC')
                - make_interval(secs => $1::double precision / 1000)`,
        this.claimTimeoutMs,
      );
      if (reaped > 0) {
        this.logger.warn(
          `Outbox reaper returned ${reaped} orphan claim(s) to PENDING`,
        );
      }
    } catch (err: unknown) {
      this.logger.error(
        'Outbox reaper failed',
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  private async dispatchGroup(
    group: ClaimedRow[],
    claimedAt: number,
  ): Promise<void> {
    for (let i = 0; i < group.length; i++) {
      // Passada metade do timeout, o reaper de outra réplica pode devolver
      // estas linhas: soltar o resto evita publicar o fluxo fora de ordem.
      const expiring = performance.now() - claimedAt > this.claimTimeoutMs / 2;
      if (this.stopping || expiring) {
        await this.release(group.slice(i));
        return;
      }
      const published = await this.dispatchOne(group[i]);
      if (!published) {
        // O resto do fluxo espera a linha que falhou: mantém a ordem.
        await this.release(group.slice(i + 1));
        return;
      }
    }
  }

  private async dispatchOne(row: ClaimedRow): Promise<boolean> {
    try {
      await this.rabbitmq.publish(row.routingKey, parseEnvelope(row.envelope));
    } catch (err: unknown) {
      await this.recordPublishFailure(row, err);
      return false;
    }

    await this.markPublishedWithRetry(row);
    return true;
  }

  private async markPublishedWithRetry(row: ClaimedRow): Promise<void> {
    const publishedAt = new Date();
    const totalAttempts = this.postPublishBackoffMs.length + 1;
    let lastErr: unknown;
    for (let attempt = 0; attempt < totalAttempts; attempt++) {
      try {
        // Incondicional: a mensagem saiu, mesmo que o claim tenha sido devolvido.
        await this.prisma.messageOutbox.update({
          where: { id: row.id },
          data: {
            status: OutboxStatusValues.PUBLISHED,
            publishedAt,
            lastError: null,
            claimedBy: null,
            claimedAt: null,
          },
        });
        if (attempt > 0) {
          this.logger.warn(
            `Outbox ${row.id} marked PUBLISHED after ${attempt} retries`,
          );
        }
        return;
      } catch (err: unknown) {
        lastErr = err;
        const isLast = attempt === totalAttempts - 1;
        if (isLast || this.stopping) break;
        await delay(this.postPublishBackoffMs[attempt]);
      }
    }
    this.logger.error(
      `Outbox ${row.id} published to broker but DB update failed after ` +
        `${totalAttempts} attempts. The claim expires and the reaper returns ` +
        `the row to PENDING; consumer must dedupe by eventId.`,
      lastErr instanceof Error ? lastErr.stack : String(lastErr),
    );
  }

  private async recordPublishFailure(
    row: ClaimedRow,
    err: unknown,
  ): Promise<void> {
    const message = err instanceof Error ? err.message : String(err);
    const attempts = row.attempts + 1;
    const failed = attempts >= this.maxAttempts;
    try {
      // Só o dono do claim grava: se o reaper devolveu a linha e outra réplica
      // a pegou, esta falha não sobrescreve o estado dela.
      await this.prisma.messageOutbox.updateMany({
        where: {
          id: row.id,
          claimedBy: this.instanceId,
          status: OutboxStatusValues.CLAIMED,
        },
        data: {
          attempts,
          lastError: message,
          status: failed
            ? OutboxStatusValues.FAILED
            : OutboxStatusValues.PENDING,
          claimedBy: null,
          claimedAt: null,
        },
      });
    } catch (dbErr: unknown) {
      this.logger.error(
        `Outbox ${row.id} publish failed AND could not record failure in DB. ` +
          `Publish error: ${message}`,
        dbErr instanceof Error ? dbErr.stack : String(dbErr),
      );
      return;
    }
    if (failed) {
      this.logger.warn(
        `Outbox ${row.id} marked FAILED after ${attempts} attempts: ${message}`,
      );
    } else {
      this.logger.debug(
        `Outbox ${row.id} publish failed (attempt ${attempts}/${this.maxAttempts}): ${message}`,
      );
    }
  }

  /** Devolve a PENDING, sem contar tentativa, linhas reservadas e não publicadas. */
  private async release(rows: ClaimedRow[]): Promise<void> {
    if (rows.length === 0) return;
    try {
      await this.prisma.messageOutbox.updateMany({
        where: {
          id: { in: rows.map((row) => row.id) },
          claimedBy: this.instanceId,
          status: OutboxStatusValues.CLAIMED,
        },
        data: {
          status: OutboxStatusValues.PENDING,
          claimedBy: null,
          claimedAt: null,
        },
      });
    } catch (err: unknown) {
      this.logger.error(
        `Outbox could not release ${rows.length} claim(s); the reaper will`,
        err instanceof Error ? err.stack : String(err),
      );
    }
  }

  private async releaseOwnClaims(): Promise<void> {
    try {
      await this.prisma.messageOutbox.updateMany({
        where: {
          claimedBy: this.instanceId,
          status: OutboxStatusValues.CLAIMED,
        },
        data: {
          status: OutboxStatusValues.PENDING,
          claimedBy: null,
          claimedAt: null,
        },
      });
    } catch (err: unknown) {
      this.logger.warn(
        `Outbox could not release own claims on shutdown; the reaper will: ${
          err instanceof Error ? err.message : String(err)
        }`,
      );
    }
  }
}

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  work: (item: T) => Promise<void>,
): Promise<void> {
  let next = 0;
  const workers = Array.from(
    { length: Math.min(limit, items.length) },
    async () => {
      while (next < items.length) {
        const item = items[next++];
        await work(item);
      }
    },
  );
  await Promise.all(workers);
}

/** O driver pode devolver o jsonb como texto; lança se ele for ilegível. */
function parseEnvelope(raw: unknown): Record<string, unknown> {
  return (typeof raw === 'string' ? JSON.parse(raw) : raw) as Record<
    string,
    unknown
  >;
}

function tryParseEnvelope(raw: unknown): unknown {
  try {
    return parseEnvelope(raw);
  } catch {
    return raw;
  }
}

/** O nome do schema entra no SQL cru: só identificador simples. */
function assertSchemaName(schema: string): string {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(schema)) {
    throw new Error(`Invalid Postgres schema name for outbox: ${schema}`);
  }
  return schema;
}

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : fallback;
}

const DEFAULT_POST_PUBLISH_BACKOFF_MS = [100, 500, 2000] as const;

function parsePostPublishBackoff(raw: string | undefined): number[] {
  if (raw === undefined || raw === '') {
    return [...DEFAULT_POST_PUBLISH_BACKOFF_MS];
  }
  const parsed = raw
    .split(',')
    .map((part) => Number(part.trim()))
    .filter((n) => Number.isFinite(n) && n >= 0)
    .map((n) => Math.floor(n));
  return parsed.length > 0 ? parsed : [...DEFAULT_POST_PUBLISH_BACKOFF_MS];
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
