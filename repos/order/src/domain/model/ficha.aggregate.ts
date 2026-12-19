import { AggregateRoot, Cents, Id } from '@tap/kernel/domain';
import { FichaStatus } from './ficha-status.enum';
import { PaymentChoice } from './payment-choice';

const INT32_MAX = 2_147_483_647;

export class FichaExpiredError extends Error {
  constructor() {
    super('FICHA_EXPIRED');
    this.name = 'FichaExpiredError';
  }
}

export class FichaWrongShopError extends Error {
  constructor() {
    super('FICHA_WRONG_SHOP');
    this.name = 'FichaWrongShopError';
  }
}

export class FichaAlreadyRedeemedError extends Error {
  constructor() {
    super('FICHA_ALREADY_REDEEMED');
    this.name = 'FichaAlreadyRedeemedError';
  }
}

/** Linha congelada no checkout: nome e preço do catálogo naquele momento. */
export type FichaLine = {
  productId: Id;
  productName: string;
  quantity: number;
  unitPrice: Cents;
};

export type FichaJSON = {
  id: string;
  code: string;
  customerId: string;
  shopId: number;
  installments: number;
  totalInCents: number;
  items: {
    productId: string;
    productName: string;
    quantity: number;
    unitPriceInCents: number;
  }[];
  createdAt: Date;
  expiresAt: Date;
  redeemedAt: Date | null;
  redeemedBy: string | null;
  orderId: string | null;
  /** Método escolhido (ADR-017); nulos = ficha sem escolha. */
  paymentMethod?: string | null;
  cardId?: string | null;
};

/**
 * Ficha do checkout (ADR-016): congela itens e preço e vale até `expiresAt`.
 * A leitura no balcão a liga ao `Order` que ela cria. Não emite eventos de
 * domínio: quem publica é o `Order` (`order.created`). `code` e `now` vêm do
 * handler, para o domínio ficar determinístico.
 */
export class Ficha extends AggregateRoot {
  private constructor(
    id: Id,
    private readonly _code: string,
    private readonly _customerId: Id,
    private readonly _shopId: Id,
    private readonly _installments: number,
    private readonly _items: FichaLine[],
    private readonly _total: Cents,
    private readonly _createdAt: Date,
    private readonly _expiresAt: Date,
    private _redeemedAt: Date | null,
    private _redeemedBy: string | null,
    private _orderId: Id | null,
    private readonly _payment: PaymentChoice | null = null,
  ) {
    super(id);
  }

  static create(input: {
    id: Id;
    code: string;
    customerId: Id;
    shopId: Id;
    installments: number;
    items: FichaLine[];
    now: Date;
    ttlMs: number;
    payment?: PaymentChoice | null;
  }): Ficha {
    if (input.items.length === 0) {
      throw new Error('Ficha must have at least one item');
    }
    let total = 0;
    for (const item of input.items) {
      if (!Number.isInteger(item.quantity) || item.quantity <= 0) {
        throw new Error('Ficha item quantity must be a positive integer');
      }
      if (
        !Number.isInteger(item.unitPrice.value) ||
        item.unitPrice.value <= 0
      ) {
        throw new Error('Ficha item price must be a positive integer');
      }
      total += item.unitPrice.value * item.quantity;
    }
    if (total > INT32_MAX) {
      throw new Error('Ficha total is too large');
    }
    return new Ficha(
      input.id,
      input.code,
      input.customerId,
      input.shopId,
      input.installments,
      [...input.items],
      Cents.create(total),
      input.now,
      new Date(input.now.getTime() + input.ttlMs),
      null,
      null,
      null,
      input.payment ?? null,
    );
  }

  static fromJSON(json: FichaJSON): Ficha {
    return new Ficha(
      new Id(json.id),
      json.code,
      new Id(json.customerId),
      new Id(String(json.shopId)),
      json.installments,
      json.items.map((item) => ({
        productId: new Id(item.productId),
        productName: item.productName,
        quantity: item.quantity,
        unitPrice: Cents.create(item.unitPriceInCents),
      })),
      Cents.create(json.totalInCents),
      json.createdAt,
      json.expiresAt,
      json.redeemedAt,
      json.redeemedBy,
      json.orderId === null ? null : new Id(json.orderId),
      PaymentChoice.fromColumns(json.paymentMethod, json.cardId),
    );
  }

  get code(): string {
    return this._code;
  }

  get customerId(): Id {
    return this._customerId;
  }

  get shopId(): Id {
    return this._shopId;
  }

  get installments(): number {
    return this._installments;
  }

  get items(): readonly FichaLine[] {
    return this._items;
  }

  get orderId(): Id | null {
    return this._orderId;
  }

  get payment(): PaymentChoice | null {
    return this._payment;
  }

  get isRedeemed(): boolean {
    return this._redeemedAt !== null;
  }

  statusAt(now: Date): FichaStatus {
    if (this._redeemedAt !== null) return FichaStatus.REDEEMED;
    if (now.getTime() >= this._expiresAt.getTime()) return FichaStatus.EXPIRED;
    return FichaStatus.AWAITING_REDEEM;
  }

  /**
   * Liga a ficha ao pedido criado na leitura. A loja vem do balcão: ficha de
   * outra loja é erro de balcão, não controle de acesso (ADR-016).
   */
  redeem(input: {
    now: Date;
    shopId: Id;
    operator: string;
    orderId: Id;
  }): void {
    if (this._redeemedAt !== null) throw new FichaAlreadyRedeemedError();
    if (!input.shopId.equals(this._shopId)) throw new FichaWrongShopError();
    if (this.statusAt(input.now) === FichaStatus.EXPIRED) {
      throw new FichaExpiredError();
    }
    this._redeemedAt = input.now;
    this._redeemedBy = input.operator;
    this._orderId = input.orderId;
  }

  toJSON(): FichaJSON {
    return {
      id: this.id.toJSON(),
      code: this._code,
      customerId: this._customerId.toJSON(),
      shopId: Number(this._shopId.toJSON()),
      installments: this._installments,
      totalInCents: this._total.value,
      items: this._items.map((item) => ({
        productId: item.productId.toJSON(),
        productName: item.productName,
        quantity: item.quantity,
        unitPriceInCents: item.unitPrice.value,
      })),
      createdAt: this._createdAt,
      expiresAt: this._expiresAt,
      redeemedAt: this._redeemedAt,
      redeemedBy: this._redeemedBy,
      orderId: this._orderId === null ? null : this._orderId.toJSON(),
      paymentMethod: (this._payment?.method ?? null) as string | null,
      cardId: this._payment?.cardId ?? null,
    };
  }
}
