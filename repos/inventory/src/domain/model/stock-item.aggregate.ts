import { AggregateRoot, DomainEvent, Id } from '@tap/kernel/domain';
import { StockAdjustedEvent } from '../events/stock-adjusted.event';

/** Maior valor de `onHand` que a coluna INTEGER aceita. */
export const MAX_ON_HAND = 2_147_483_647;
/** Maior delta aceito num único ajuste de estoque. */
export const MAX_ADJUST_DELTA = 1_000_000;

/** Violação de regra do estoque (quantidade inválida ou saldo insuficiente). */
export class StockRuleViolation extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StockRuleViolation';
  }
}

function assertQuantity(quantity: number): void {
  if (!Number.isInteger(quantity) || quantity <= 0) {
    throw new StockRuleViolation(
      `Quantity must be a positive integer (got ${quantity})`,
    );
  }
}

/**
 * Saldo de um produto numa loja (US-29, ADR-014).
 *
 * Invariante: `0 <= reserved <= onHand`. `available = onHand - reserved`.
 * `version` é o controle otimista da linha; o repositório o incrementa a
 * cada gravação. Só o ajuste emite evento: reservar, confirmar e liberar
 * ficam registrados nos eventos da reserva.
 */
export class StockItem extends AggregateRoot {
  constructor(
    readonly shopId: Id,
    readonly productId: Id,
    private _onHand: number,
    private _reserved: number,
    private readonly _version: number,
  ) {
    super(new Id(StockItem.aggregateIdOf(shopId, productId)));
  }

  static aggregateIdOf(shopId: Id, productId: Id): string {
    return `${shopId.toJSON()}:${productId.toJSON()}`;
  }

  static empty(shopId: Id, productId: Id): StockItem {
    return new StockItem(shopId, productId, 0, 0, 0);
  }

  get onHand(): number {
    return this._onHand;
  }

  get reserved(): number {
    return this._reserved;
  }

  get available(): number {
    return this._onHand - this._reserved;
  }

  /** Versão lida do banco; a gravação exige que ela ainda seja a atual. */
  get version(): number {
    return this._version;
  }

  canReserve(quantity: number): boolean {
    assertQuantity(quantity);
    return this.available >= quantity;
  }

  reserve(quantity: number): void {
    if (!this.canReserve(quantity)) {
      throw new StockRuleViolation(
        `Insufficient stock for ${this.productId.toJSON()}: requested ${quantity}, available ${this.available}`,
      );
    }
    this._reserved += quantity;
  }

  /** Baixa definitiva do que estava reservado. */
  confirm(quantity: number): void {
    this.assertReservedCovers(quantity);
    this._reserved -= quantity;
    this._onHand -= quantity;
  }

  /** Devolve ao disponível o que estava reservado. */
  release(quantity: number): void {
    this.assertReservedCovers(quantity);
    this._reserved -= quantity;
  }

  adjust(delta: number, reason: string, adjustedBy: string): void {
    if (!Number.isInteger(delta) || delta === 0) {
      throw new StockRuleViolation('Delta must be a non-zero integer');
    }
    if (Math.abs(delta) > MAX_ADJUST_DELTA) {
      throw new StockRuleViolation(
        `Delta must be at most ${MAX_ADJUST_DELTA} in absolute value`,
      );
    }
    const next = this._onHand + delta;
    if (next < this._reserved) {
      throw new StockRuleViolation(
        `On hand would become ${next}, below reserved (${this._reserved})`,
      );
    }
    if (next > MAX_ON_HAND) {
      throw new StockRuleViolation(`On hand cannot exceed ${MAX_ON_HAND}`);
    }
    this._onHand = next;
    this.apply(
      new StockAdjustedEvent(
        this.shopId,
        this.productId,
        delta,
        this._onHand,
        this._reserved,
        reason,
        adjustedBy,
      ),
    );
  }

  pullDomainEvents(): DomainEvent[] {
    const events = [...this.getUncommittedEvents()] as DomainEvent[];
    this.commit();
    return events;
  }

  private assertReservedCovers(quantity: number): void {
    assertQuantity(quantity);
    if (quantity > this._reserved) {
      throw new StockRuleViolation(
        `Reserved stock for ${this.productId.toJSON()} (${this._reserved}) is below ${quantity}`,
      );
    }
  }
}
