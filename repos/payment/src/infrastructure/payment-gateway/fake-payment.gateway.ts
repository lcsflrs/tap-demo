import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import {
  AuthorizeInput,
  GatewayDecision,
  GatewayStatus,
  GatewayTimeoutError,
  GatewayUnavailableError,
  PaymentGateway,
} from 'src/domain/repositories/payment.gateway';

export type FakeGatewayFailure = 'none' | 'unavailable' | 'timeout-after-send';

export type FakeGatewayConfig = {
  approvalRate: number;
  latencyMs: number;
  failure: FakeGatewayFailure;
  failureRate: number;
};

export const FAKE_GATEWAY_CONFIG = Symbol('FAKE_GATEWAY_CONFIG');

export function fakeGatewayConfigFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): FakeGatewayConfig {
  const failure = (env.FAKE_GATEWAY_FAILURE ?? 'none') as FakeGatewayFailure;
  if (!['none', 'unavailable', 'timeout-after-send'].includes(failure)) {
    throw new Error(
      `FAKE_GATEWAY_FAILURE inválido: "${failure}" (none | unavailable | timeout-after-send)`,
    );
  }
  return {
    approvalRate: rate(env.FAKE_GATEWAY_APPROVAL_RATE, 0.8),
    latencyMs: Math.max(0, Number(env.FAKE_GATEWAY_LATENCY_MS ?? 0) || 0),
    failure,
    failureRate: rate(env.FAKE_GATEWAY_FAILURE_RATE, 1),
  };
}

/**
 * Simulador do gateway. A decisão sai do hash da chave, então é a mesma em
 * qualquer réplica e depois de um restart (com o mesmo
 * FAKE_GATEWAY_APPROVAL_RATE). O mapa em memória faz o papel do registro do
 * PSP para `getStatus`. Falhas injetadas valem só para `authorize`.
 *
 * O registro vive só enquanto o processo vive (um PSP real guarda): depois de
 * um restart, `getStatus` volta a UNKNOWN e a chave é autorizada de novo, com
 * a mesma decisão. O mapa cresce uma entrada por pedido; é um simulador.
 *
 * A chamada acontece dentro da transação do handler: latência alta segura
 * conexões do pool (prefetch de 10 mensagens = até 10 conexões).
 */
@Injectable()
export class FakePaymentGateway extends PaymentGateway {
  private readonly logger = new Logger(FakePaymentGateway.name);
  private readonly decisions = new Map<string, GatewayDecision>();
  /** Chaves que já levaram a falha `unavailable`: ela é transitória. */
  private readonly failedOnce = new Set<string>();

  constructor(private readonly config: FakeGatewayConfig) {
    super();
  }

  async authorize(input: AuthorizeInput): Promise<GatewayDecision> {
    await this.latency();
    const inject = this.shouldFail(input.idempotencyKey);
    if (inject && this.config.failure === 'unavailable') {
      this.failedOnce.add(input.idempotencyKey);
      throw new GatewayUnavailableError('Fake gateway unavailable (injected)');
    }
    const decision =
      this.decisions.get(input.idempotencyKey) ??
      this.decide(input.idempotencyKey);
    this.decisions.set(input.idempotencyKey, decision);
    if (inject && this.config.failure === 'timeout-after-send') {
      this.logger.warn(
        `Fake gateway recorded ${decision.status} for ${input.idempotencyKey} and timed out (injected)`,
      );
      throw new GatewayTimeoutError(
        'Fake gateway timed out after send (injected)',
      );
    }
    return decision;
  }

  async getStatus(idempotencyKey: string): Promise<GatewayStatus> {
    await this.latency();
    return this.decisions.get(idempotencyKey) ?? { status: 'UNKNOWN' };
  }

  private decide(idempotencyKey: string): GatewayDecision {
    return bucket(idempotencyKey, 'decision') < this.config.approvalRate
      ? { status: 'APPROVED' }
      : {
          status: 'DECLINED',
          reason: 'Payment declined by the gateway (simulated)',
        };
  }

  /**
   * No máximo uma falha injetada por chave, decidida pelo hash: o retry de
   * `unavailable` passa, e o replay de `timeout-after-send` converge pelo
   * `getStatus`.
   */
  private shouldFail(idempotencyKey: string): boolean {
    if (this.config.failure === 'none') return false;
    if (this.decisions.has(idempotencyKey)) return false;
    if (this.failedOnce.has(idempotencyKey)) return false;
    return bucket(idempotencyKey, 'failure') < this.config.failureRate;
  }

  private async latency(): Promise<void> {
    if (this.config.latencyMs > 0) {
      await new Promise((r) => setTimeout(r, this.config.latencyMs));
    }
  }
}

/** Número estável em [0, 1) a partir da chave. */
function bucket(key: string, salt: string): number {
  const digest = createHash('sha256').update(`${salt}:${key}`).digest();
  return digest.readUInt32BE(0) / 0x1_0000_0000;
}

function rate(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw.trim() === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`Taxa inválida: "${raw}" (esperado número entre 0 e 1)`);
  }
  return value;
}
