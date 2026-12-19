const CARD_ID_PATTERN = /^[A-Za-z0-9-]{1,64}$/;

/** Mesmos valores do `DefaultPaymentMethod` da wallet no `payment`. */
export enum PaymentMethod {
  BALANCE = 'BALANCE',
  CARD = 'CARD',
}

export class InvalidPaymentChoiceError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidPaymentChoiceError';
  }
}

/**
 * Método de pagamento escolhido na ficha e congelado nela (ADR-017). O
 * `order` não sabe se o saldo cobre nem se o cartão é cobrável: quem decide
 * é o `payment`, na saga.
 */
export class PaymentChoice {
  private constructor(
    readonly method: PaymentMethod,
    readonly cardId: string | null,
  ) {}

  static create(method: PaymentMethod, cardId: string | null): PaymentChoice {
    if (method === PaymentMethod.CARD) {
      if (cardId === null || !CARD_ID_PATTERN.test(cardId)) {
        throw new InvalidPaymentChoiceError(
          'cardId must be 1-64 letters, digits or "-" when paying by card',
        );
      }
      return new PaymentChoice(method, cardId);
    }
    if (method === PaymentMethod.BALANCE) {
      if (cardId !== null) {
        throw new InvalidPaymentChoiceError(
          'cardId is not allowed when paying with balance',
        );
      }
      return new PaymentChoice(method, null);
    }
    throw new InvalidPaymentChoiceError('unknown payment method');
  }

  /** Colunas do banco: método nulo é pedido sem escolha (caminho do gateway). */
  static fromColumns(
    method: string | null | undefined,
    cardId: string | null | undefined,
  ): PaymentChoice | null {
    if (method == null) return null;
    return PaymentChoice.create(method as PaymentMethod, cardId ?? null);
  }

  toJSON(): { paymentMethod: PaymentMethod; cardId: string | null } {
    return { paymentMethod: this.method, cardId: this.cardId };
  }
}
