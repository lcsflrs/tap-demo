import { Injectable } from '@nestjs/common';

function positiveInt(raw: string | undefined, fallback: number): number {
  const value = Number(raw);
  return raw !== undefined && Number.isInteger(value) && value > 0
    ? value
    : fallback;
}

/**
 * Tetos de subscriptions por conexão e por usuário (ADR-013). Cada conexão
 * guarda o próprio conjunto de ids: liberar duas vezes o mesmo id (onComplete
 * e depois onClose) não decrementa duas vezes. Tudo síncrono.
 */
@Injectable()
export class SubscriptionLimiter {
  private readonly perUser = new Map<number, number>();
  readonly maxPerConnection: number;
  readonly maxPerUser: number;

  constructor(maxPerConnection?: number, maxPerUser?: number) {
    this.maxPerConnection =
      maxPerConnection ??
      positiveInt(process.env.REALTIME_MAX_SUBSCRIPTIONS_PER_CONNECTION, 10);
    this.maxPerUser =
      maxPerUser ??
      positiveInt(process.env.REALTIME_MAX_SUBSCRIPTIONS_PER_USER, 30);
  }

  tryAcquire(customerId: number, ids: Set<string>, id: string): boolean {
    // Id ainda ocupado: o graphql-ws já esqueceu a anterior (`complete`), mas
    // o onComplete dela ainda não rodou. Aceitar aqui abriria uma vaga não
    // contada quando esse onComplete liberar o id.
    if (ids.has(id)) return false;
    if (ids.size >= this.maxPerConnection) return false;
    const current = this.perUser.get(customerId) ?? 0;
    if (current >= this.maxPerUser) return false;
    ids.add(id);
    this.perUser.set(customerId, current + 1);
    return true;
  }

  release(customerId: number, ids: Set<string>, id: string): void {
    if (!ids.delete(id)) return;
    const next = (this.perUser.get(customerId) ?? 1) - 1;
    if (next <= 0) this.perUser.delete(customerId);
    else this.perUser.set(customerId, next);
  }

  releaseAll(customerId: number, ids: Set<string>): void {
    for (const id of [...ids]) this.release(customerId, ids, id);
  }

  activeFor(customerId: number): number {
    return this.perUser.get(customerId) ?? 0;
  }
}
