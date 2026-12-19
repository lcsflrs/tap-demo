import { Cents } from '@tap/kernel/domain';

export type GatewayDecision =
  { status: 'APPROVED' } | { status: 'DECLINED'; reason: string };

export type GatewayStatus = GatewayDecision | { status: 'UNKNOWN' };

export type AuthorizeInput = {
  idempotencyKey: string;
  amount: Cents;
  installments: number;
  /** Token do cartão da wallet (ADR-017). Nunca vai para log. */
  cardToken?: string;
};

/** Falhou antes de a requisição chegar ao gateway: seguro tentar de novo. */
export class GatewayUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayUnavailableError';
  }
}

/** A requisição saiu e a resposta não chegou: a cobrança pode ter acontecido. */
export class GatewayTimeoutError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GatewayTimeoutError';
  }
}

/**
 * Autorizador de pagamento. As duas operações são idempotentes pela chave: a
 * mesma chave devolve sempre a mesma decisão, e `getStatus` diz se o gateway
 * já decidiu, para o handler não autorizar de novo depois de um crash.
 */
export abstract class PaymentGateway {
  /** Lança `GatewayTimeoutError` (incerto) ou `GatewayUnavailableError`. */
  abstract authorize(input: AuthorizeInput): Promise<GatewayDecision>;
  /** Só leitura: falha vira `GatewayUnavailableError`, nunca incerto. */
  abstract getStatus(idempotencyKey: string): Promise<GatewayStatus>;
}
