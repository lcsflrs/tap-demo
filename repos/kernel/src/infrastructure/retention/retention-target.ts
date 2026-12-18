import { Logger } from '@nestjs/common';

const DAY_MS = 86_400_000;

/**
 * Uma tabela purgada pelo `RetentionService`. Os identificadores são fixos no
 * código (nunca vêm de entrada); `condition` recebe a expressão SQL do corte.
 */
export type RetentionTarget = {
  name: string;
  /** Nome da tabela, sem schema: o serviço qualifica com o schema do Prisma. */
  table: string;
  /** Chave primária, usada para apagar exatamente as linhas travadas. */
  key: string;
  /** Linhas elegíveis, dado o corte (`timestamp` UTC). */
  condition: (cutoff: string) => string;
  retentionMs: number;
  /** Loga a contagem de `FAILED` (outbox) depois da purga. */
  reportFailed?: boolean;
};

export type RetentionTargetFactory = () => RetentionTarget;

/**
 * Outbox `PUBLISHED` por `publishedAt`. O corte também em `createdAt` (sempre
 * anterior) só existe para o filtro usar o índice `(status, createdAt)`.
 */
export const outboxPublishedRetention: RetentionTargetFactory = () => ({
  name: 'outbox-published',
  table: 'MessageOutbox',
  key: 'id',
  condition: (cutoff) =>
    `status = 'PUBLISHED' AND "createdAt" < ${cutoff} ` +
    `AND COALESCE("publishedAt", "createdAt") < ${cutoff}`,
  retentionMs: retentionDays('RETENTION_OUTBOX_PUBLISHED_DAYS', 30) * DAY_MS,
  reportFailed: true,
});

/**
 * Dedupe por `eventId` (ADR-005). A janela precisa cobrir retry automático e
 * replay manual da DLQ: depois dela, uma reentrega é processada de novo.
 */
export const processedInboundRetention: RetentionTargetFactory = () => ({
  name: 'processed-inbound',
  table: 'ProcessedInboundEvent',
  key: 'eventId',
  condition: (cutoff) => `"processedAt" < ${cutoff}`,
  retentionMs: retentionDays('RETENTION_PROCESSED_INBOUND_DAYS', 14) * DAY_MS,
});

/** Lê uma janela em dias inteiros positivos; inválida cai no default. */
export function retentionDays(envName: string, fallback: number): number {
  const raw = process.env[envName];
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (Number.isInteger(n) && n > 0) return n;
  new Logger('Retention').warn(
    `${envName}=${raw} is not a positive whole number of days; using ${fallback}`,
  );
  return fallback;
}
