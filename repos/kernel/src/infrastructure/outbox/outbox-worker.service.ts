import { randomUUID } from 'node:crypto';
import {
  Inject,
  Injectable,
  Logger,
  OnApplicationBootstrap,
  Optional,
} from '@nestjs/common';
import type { KernelPrismaClient } from '../prisma/prisma-delegates';
import { OutboxStatusValues } from '../prisma/prisma-delegates';
import {
  KERNEL_PRISMA_CLIENT,
  PRISMA_MODULE_OPTIONS,
} from '../prisma/prisma.tokens';
import { RabbitmqService } from '../rabbitmq/rabbitmq.service';
import { ShutdownCoordinator } from '../shutdown/shutdown-coordinator';
import { UnroutableMessageError } from '../rabbitmq/unroutable-message.error';
import { groupForPublication } from './outbox-groups';

export type ClaimedRow = {
  id: string;
  routingKey: string;
  envelope: unknown;
  attempts: number;
  correlationId: string;
  createdAt: Date | string;
  /** Calculado no claim: a linha passou de OUTBOX_UNROUTABLE_MAX_AGE_MS. */
  unroutableExpired?: boolean;
  /** A linha voltava de uma devolução (estava em backoff) quando foi pega. */
  wasUnroutable?: boolean;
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
export class OutboxWorkerService implements OnApplicationBootstrap {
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
  /**
   * Routing keys que podem ficar sem fila (fatos lidos só pelo `realtime`):
   * saem sem `mandatory`. As demais falham se nenhuma fila as receber.
   */
  private readonly optionalRoutingKeys = parseRoutingKeyPatterns(
    process.env.OUTBOX_OPTIONAL_ROUTING_KEYS,
  );
  /**
   * Uma linha devolvida (sem fila) só volta ao claim depois deste intervalo,
   * para não ocupar todo lote enquanto o consumidor não sobe.
   */
  private readonly unroutableBackoffMs = parsePositiveInt(
    process.env.OUTBOX_UNROUTABLE_BACKOFF_MS,
    5000,
  );
  /**
   * Idade a partir da qual uma devolução leva a linha a FAILED: o watchdog da
   * saga só age sobre comandos que saíram da outbox.
   */
  private readonly unroutableMaxAgeMs = parsePositiveInt(
    process.env.OUTBOX_UNROUTABLE_MAX_AGE_MS,
    600_000,
  );
  /** Identifica esta instância nas linhas que ela reservou. */
  private readonly instanceId = randomUUID();
  private readonly table: string;
  private readonly lockKey: string;
  private interval: ReturnType<typeof setInterval> | undefined;
  private processing = false;
  private stopping = false;
  private draining?: Promise<void>;

  constructor(
    @Inject(KERNEL_PRISMA_CLIENT)
    private readonly prisma: KernelPrismaClient,
    private readonly rabbitmq: RabbitmqService,
    @Inject(PRISMA_MODULE_OPTIONS)
    prismaOptions: { schema: string },
    @Optional() private readonly shutdown?: ShutdownCoordinator,
  ) {
    const schema = assertSchemaName(prismaOptions.schema);
    this.table = `"${schema}"."MessageOutbox"`;
    this.lockKey = `tap-outbox-claim:${schema}`;
  }

  onApplicationBootstrap() {
    if (this.shutdown) {
      this.shutdown.register('outbox', (deadline) => this.drain(deadline));
    } else {
      this.logger.warn(
        'No ShutdownCoordinator: the outbox will not drain on shutdown',
      );
    }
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

  /**
   * Para o loop, espera a iteração em curso (até OUTBOX_SHUTDOWN_DRAIN_MS ou
   * `deadline`, o que vier antes) e devolve os claims desta instância.
   * Chamado pelo ShutdownCoordinator depois de o consumo parar.
   */
  drain(deadline?: number): Promise<void> {
    this.draining ??= this.drainOnce(deadline);
    return this.draining;
  }

  private async drainOnce(deadline?: number): Promise<void> {
    this.stopping = true;
    if (this.interval) {
      clearInterval(this.interval);
      this.interval = undefined;
    }
    const started = Date.now();
    const until = Math.min(
      started + this.shutdownDrainMs,
      deadline ?? Number.POSITIVE_INFINITY,
    );
    while (this.processing && Date.now() < until) {
      await delay(50);
    }
    if (this.processing) {
      this.logger.warn(
        `Outbox drain timeout (${Math.max(0, until - started)}ms of ` +
          `OUTBOX_SHUTDOWN_DRAIN_MS=${this.shutdownDrainMs}); forcing shutdown`,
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
              -- Numa linha PENDING, claimedAt só existe após uma devolução
              -- (sem fila): é o início do backoff dela.
              AND (c."claimedAt" IS NULL
                   OR c."claimedAt" <= (clock_timestamp() AT TIME ZONE 'UTC')
                                       - ($3::int * interval '1 millisecond'))
              -- O fluxo espera quem está em mão de outra réplica e também uma
              -- linha anterior dele ainda em backoff: a ordem por fluxo vale.
              AND NOT EXISTS (
                SELECT 1 FROM ${this.table} h
                 WHERE h."correlationId" = c."correlationId"
                   AND (h.status = 'CLAIMED'
                        OR (h.status = 'PENDING' AND h."claimedAt" >
                              (clock_timestamp() AT TIME ZONE 'UTC')
                              - ($3::int * interval '1 millisecond')
                            AND (h."createdAt", h.id) < (c."createdAt", c.id))))
            ORDER BY c."createdAt", c.id
            LIMIT $2::int
            FOR UPDATE SKIP LOCKED)
         , previous AS (
           SELECT c.id, c."claimedAt" IS NOT NULL AS "wasUnroutable"
             FROM ${this.table} c
            WHERE c.id IN (SELECT id FROM picked))
         -- clock_timestamp(), não now(): now() é o início da transação, antes
         -- da espera pelo advisory lock, e envelheceria o claim.
         UPDATE ${this.table} o
            SET status = 'CLAIMED',
                "claimedBy" = $1::text,
                "claimedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
           FROM previous p
          WHERE o.id = p.id
         RETURNING o.id, o."routingKey", o.envelope, o.attempts,
                   o."correlationId", o."createdAt", p."wasUnroutable",
                   o."createdAt" < (clock_timestamp() AT TIME ZONE 'UTC')
                                   - ($4::int * interval '1 millisecond')
                     AS "unroutableExpired"`,
        this.instanceId,
        this.batchSize,
        this.unroutableBackoffMs,
        this.unroutableMaxAgeMs,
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
      await this.rabbitmq.publish(row.routingKey, parseEnvelope(row.envelope), {
        mandatory: !this.optionalRoutingKeys(row.routingKey),
      });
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
    // Sem fila ligada a mensagem nunca saiu: espera a fila existir (consumidor
    // subindo), com backoff, até a idade máxima; o limite de tentativas não
    // vale para ela.
    const unroutable = err instanceof UnroutableMessageError;
    const failed = unroutable
      ? row.unroutableExpired === true
      : attempts >= this.maxAttempts;
    try {
      // Só o dono do claim grava: se o reaper devolveu a linha e outra réplica
      // a pegou, esta falha não sobrescreve o estado dela.
      if (unroutable && !failed) {
        // Início do backoff pelo relógio do banco, o mesmo que o claim compara.
        await this.prisma.$executeRawUnsafe(
          `UPDATE ${this.table}
              SET status = 'PENDING', attempts = $3::int, "lastError" = $4::text,
                  "claimedBy" = NULL,
                  "claimedAt" = (clock_timestamp() AT TIME ZONE 'UTC')
            WHERE id = $1::text AND "claimedBy" = $2::text AND status = 'CLAIMED'`,
          row.id,
          this.instanceId,
          attempts,
          message,
        );
      } else {
        await this.recordFailureState(row, attempts, message, failed);
      }
    } catch (dbErr: unknown) {
      this.logger.error(
        `Outbox ${row.id} publish failed AND could not record failure in DB. ` +
          `Publish error: ${message}`,
        dbErr instanceof Error ? dbErr.stack : String(dbErr),
      );
      return;
    }
    this.logFailure(row, attempts, message, failed, unroutable);
  }

  private async recordFailureState(
    row: ClaimedRow,
    attempts: number,
    message: string,
    failed: boolean,
  ): Promise<void> {
    await this.prisma.messageOutbox.updateMany({
      where: {
        id: row.id,
        claimedBy: this.instanceId,
        status: OutboxStatusValues.CLAIMED,
      },
      data: {
        attempts,
        lastError: message,
        status: failed ? OutboxStatusValues.FAILED : OutboxStatusValues.PENDING,
        claimedBy: null,
        claimedAt: null,
      },
    });
  }

  private logFailure(
    row: ClaimedRow,
    attempts: number,
    message: string,
    failed: boolean,
    unroutable: boolean,
  ): void {
    if (failed) {
      this.logger.warn(
        `Outbox ${row.id} marked FAILED after ${attempts} attempts: ${message}`,
      );
    } else if (unroutable && row.wasUnroutable !== true) {
      this.logger.warn(
        `Outbox ${row.id} [${row.routingKey}] eventId=${eventIdOf(row)} not routable yet, ` +
          `retrying every ${this.unroutableBackoffMs}ms: ${message}`,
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

/**
 * CSV de routing keys; um item terminado em `.*` ou `.#` vale como prefixo
 * (`operation.*` casa `operation.seller-selected`).
 */
function parseRoutingKeyPatterns(
  raw: string | undefined,
): (routingKey: string) => boolean {
  const items = (raw ?? '')
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
  const exact = new Set(
    items.filter((item) => !item.endsWith('.*') && !item.endsWith('.#')),
  );
  const prefixes = items
    .filter((item) => item.endsWith('.*') || item.endsWith('.#'))
    .map((item) => item.slice(0, -1));
  return (routingKey) =>
    exact.has(routingKey) ||
    prefixes.some((prefix) => routingKey.startsWith(prefix));
}

function eventIdOf(row: ClaimedRow): string {
  const envelope = tryParseEnvelope(row.envelope) as { eventId?: unknown };
  return typeof envelope?.eventId === 'string' ? envelope.eventId : '?';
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
