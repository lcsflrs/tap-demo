import { Id } from '@tap/kernel/domain';
import { Ficha } from '../model/ficha.aggregate';

/** Ficha encontrada pela chave de idempotência, com o hash do pedido. */
export type IdempotentFichaLookup = {
  ficha: Ficha;
  requestHash: string;
};

/**
 * Outra leitura marcou a ficha entre a leitura e o update. Desfaz a
 * transação da perdedora; o handler relê e devolve o pedido vencedor. Não é
 * `OrderConcurrencyError`, que os consumers da saga tratam como transitório.
 */
export class FichaRedeemRaceError extends Error {
  constructor(fichaId: string) {
    super(`Ficha ${fichaId} was redeemed concurrently`);
    this.name = 'FichaRedeemRaceError';
  }
}

export abstract class FichaRepository {
  abstract save(
    ficha: Ficha,
    meta: { idempotencyKey: string; requestHash: string },
  ): Promise<void>;
  abstract findById(id: Id): Promise<Ficha | null>;
  abstract findByCode(code: string): Promise<Ficha | null>;
  abstract findByIdempotencyKey(
    customerId: string,
    idempotencyKey: string,
  ): Promise<IdempotentFichaLookup | null>;
  /**
   * Grava a leitura só se a ficha ainda não foi lida (`redeemedAt IS NULL`).
   * `false`: outra leitura venceu.
   */
  abstract markRedeemed(ficha: Ficha): Promise<boolean>;
}
