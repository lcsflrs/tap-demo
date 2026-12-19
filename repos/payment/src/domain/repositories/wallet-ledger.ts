import { Cents } from '@tap/kernel/domain';

/** Teto do saldo: cabe no `Int` do Postgres. */
export const MAX_WALLET_BALANCE_IN_CENTS = 2_147_483_647;

export type DebitOutcome = 'DEBITED' | 'INSUFFICIENT';

export class InvalidCreditError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidCreditError';
  }
}

/**
 * Saldo da wallet e o seu extrato (ADR-017). O saldo só muda por aqui, cada
 * mudança com uma linha no extrato, na transação de quem chama.
 */
export abstract class WalletLedger {
  /**
   * Debita o pedido uma vez só: um segundo débito do mesmo pedido devolve
   * `DEBITED` sem mexer no saldo. Sem wallet ou sem saldo: `INSUFFICIENT`.
   */
  abstract debitForOrder(input: {
    customerId: number;
    orderId: string;
    amount: Cents;
  }): Promise<DebitOutcome>;

  /** Cria a wallet se faltar. Lança `InvalidCreditError` fora dos limites. */
  abstract credit(input: {
    customerId: number;
    amount: Cents;
    reason: string;
  }): Promise<{ balanceInCents: number }>;

  /** Zero quando o cliente não tem wallet. */
  abstract balanceOf(customerId: number): Promise<number>;
}
