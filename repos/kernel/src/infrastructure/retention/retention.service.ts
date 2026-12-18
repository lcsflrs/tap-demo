import {
  Inject,
  Injectable,
  Logger,
  BeforeApplicationShutdown,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Optional,
} from '@nestjs/common';
import type { KernelRawClient } from '../prisma/prisma-delegates';
import {
  KERNEL_PRISMA_CLIENT,
  PRISMA_MODULE_OPTIONS,
} from '../prisma/prisma.tokens';
import { ShutdownCoordinator } from '../shutdown/shutdown-coordinator';
import type { RetentionTarget } from './retention-target';

export const RETENTION_TARGETS = Symbol('RETENTION_TARGETS');

/** Corte em UTC, como o Prisma grava `DateTime`; `$1` em ms (cabe 30+ dias). */
const CUTOFF =
  "((clock_timestamp() AT TIME ZONE 'UTC') - " +
  'make_interval(secs => $1::double precision / 1000))';

/**
 * Purga em lotes das tabelas de infraestrutura (ADR-010).
 *
 * Cada lote é um `DELETE` em autocommit sobre no máximo `RETENTION_BATCH_SIZE`
 * linhas escolhidas com `FOR UPDATE SKIP LOCKED`: réplicas não apagam o mesmo
 * lote e o job nunca espera uma linha que outra transação segura.
 */
@Injectable()
export class RetentionService
  implements OnApplicationBootstrap, OnModuleDestroy, BeforeApplicationShutdown
{
  private readonly logger = new Logger(RetentionService.name);
  private readonly enabled =
    (process.env.RETENTION_ENABLED ?? 'true').toLowerCase() !== 'false';
  private readonly pollMs = positiveInt('RETENTION_POLL_MS', 3_600_000);
  private readonly initialDelayMs = positiveInt(
    'RETENTION_INITIAL_DELAY_MS',
    60_000,
  );
  private readonly catchupDelayMs = positiveInt(
    'RETENTION_CATCHUP_DELAY_MS',
    60_000,
  );
  private readonly batchSize = positiveInt('RETENTION_BATCH_SIZE', 1000);
  private readonly maxBatches = positiveInt(
    'RETENTION_MAX_BATCHES_PER_RUN',
    100,
  );
  private readonly pauseMs = positiveInt('RETENTION_BATCH_PAUSE_MS', 200);
  private readonly schema: string;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private running: Promise<unknown> | undefined;
  private stopping = false;

  constructor(
    @Inject(KERNEL_PRISMA_CLIENT)
    private readonly prisma: KernelRawClient,
    @Inject(PRISMA_MODULE_OPTIONS)
    prismaOptions: { schema: string },
    @Inject(RETENTION_TARGETS)
    private readonly targets: RetentionTarget[],
    @Optional() private readonly shutdown?: ShutdownCoordinator,
  ) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(prismaOptions.schema)) {
      throw new Error(
        `Invalid Postgres schema name for retention: ${prismaOptions.schema}`,
      );
    }
    this.schema = prismaOptions.schema;
  }

  onApplicationBootstrap() {
    this.shutdown?.register('retention', (deadline) => this.drain(deadline));
    if (!this.enabled) {
      this.logger.log('Retention disabled (RETENTION_ENABLED=false)');
      return;
    }
    this.schedule(this.initialDelayMs);
  }

  onModuleDestroy() {
    this.stopping = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = undefined;
  }

  /**
   * Sem coordenador (auth), espera aqui o lote em curso: o Prisma só fecha
   * depois, no `onApplicationShutdown`.
   */
  async beforeApplicationShutdown(): Promise<void> {
    if (!this.shutdown) await this.drain(Date.now() + 5000);
  }

  /** Para de agendar e espera o lote em curso até o prazo. */
  async drain(deadline: number): Promise<void> {
    this.onModuleDestroy();
    if (!this.running) return;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([
      this.running.catch(() => undefined),
      new Promise((resolve) => {
        timeout = setTimeout(resolve, Math.max(0, deadline - Date.now()));
      }),
    ]);
    clearTimeout(timeout);
  }

  private schedule(delayMs: number) {
    if (this.stopping) return;
    this.timer = setTimeout(() => void this.tick(), delayMs);
    this.timer.unref?.();
  }

  private async tick() {
    if (this.stopping) return;
    const run = this.runOnce();
    this.running = run;
    let capped = false;
    try {
      ({ capped } = await run);
    } catch (err) {
      this.logger.error(
        'Retention run crashed',
        err instanceof Error ? err.stack : String(err),
      );
    } finally {
      this.running = undefined;
    }
    this.schedule(capped ? this.catchupDelayMs : this.pollMs);
  }

  private async runOnce(): Promise<{ capped: boolean }> {
    let capped = false;
    for (const target of this.targets) {
      if (this.stopping) break;
      if (await this.purge(target)) capped = true;
      if (target.reportFailed) await this.reportFailed(target);
    }
    return { capped };
  }

  /** Devolve `true` se parou no teto de lotes com linhas ainda elegíveis. */
  private async purge(target: RetentionTarget): Promise<boolean> {
    let deleted = 0;
    let batches = 0;
    let capped = false;
    try {
      const table = this.table(target);
      const sql =
        `DELETE FROM ${table} WHERE "${target.key}" IN (` +
        `SELECT "${target.key}" FROM ${table} WHERE ${target.condition(CUTOFF)} ` +
        `LIMIT $2 FOR UPDATE SKIP LOCKED)`;
      while (!this.stopping) {
        const n = await this.prisma.$executeRawUnsafe(
          sql,
          target.retentionMs,
          this.batchSize,
        );
        batches++;
        deleted += n;
        if (n < this.batchSize) break;
        if (batches >= this.maxBatches) {
          capped = true;
          break;
        }
        await delay(this.pauseMs);
      }
    } catch (err) {
      this.logger.error(
        `Retention ${target.name} failed after ${deleted} row(s)`,
        err instanceof Error ? err.stack : String(err),
      );
    }
    if (deleted > 0) {
      this.logger.log(
        `Retention ${target.name}: ${deleted} row(s) deleted in ${batches} batch(es)` +
          (capped ? '; more left, next run sooner' : ''),
      );
    }
    return capped;
  }

  private async reportFailed(target: RetentionTarget) {
    try {
      const [row] = await this.prisma.$queryRawUnsafe<{ n: number }[]>(
        `SELECT count(*)::int AS n FROM ${this.table(target)} WHERE status = 'FAILED'`,
      );
      const failed = Number(row?.n ?? 0);
      if (failed > 0) {
        this.logger.warn(
          `${failed} FAILED outbox row(s) kept (never purged); ` +
            'replay them per docs/recipes/replay-outbox-failed.md',
        );
      }
    } catch (err) {
      this.logger.warn(
        `Could not count FAILED outbox rows: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  private table(target: RetentionTarget): string {
    return `"${this.schema}"."${target.table}"`;
  }
}

/** Acima disso o setTimeout dispara em ~1 ms: viraria um laço de DELETE. */
const MAX_TIMER_MS = 2_147_483_647;

function positiveInt(envName: string, fallback: number): number {
  const n = Number(process.env[envName]);
  return Number.isInteger(n) && n > 0 && n <= MAX_TIMER_MS ? n : fallback;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
