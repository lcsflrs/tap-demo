import { Id } from '@tap/kernel/domain';
import { StockItem } from '../model/stock-item.aggregate';

/** Conflito de gravação: a linha mudou desde a leitura (version). */
export class StockConcurrencyError extends Error {
  constructor(shopId: Id, productId: Id) {
    super(
      `Stock ${shopId.toJSON()}:${productId.toJSON()} changed concurrently`,
    );
    this.name = 'StockConcurrencyError';
  }
}

/**
 * Porta do saldo por (loja, produto). Toda leitura daqui trava as linhas até
 * o fim da transação; com vários produtos, a trava segue a ordem de
 * `productId`, para que reservas multi-item nunca se travem em ciclo.
 */
export abstract class StockRepository {
  /** Trava e devolve as linhas que existem, em ordem de `productId`. */
  abstract lockForUpdate(shopId: Id, productIds: Id[]): Promise<StockItem[]>;

  /**
   * Trava a linha do produto, criando-a com saldo zero se a oferta existe e
   * ainda não tem estoque. Devolve `null` se a oferta não existe.
   */
  abstract lockOrCreate(shopId: Id, productId: Id): Promise<StockItem | null>;

  /** Grava o saldo se a versão lida ainda é a atual; senão lança StockConcurrencyError. */
  abstract save(item: StockItem): Promise<void>;
}
