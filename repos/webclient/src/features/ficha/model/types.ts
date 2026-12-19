export type FichaStatus = "AWAITING_REDEEM" | "REDEEMED" | "EXPIRED";
/** Método congelado na ficha (ADR-017). */
export type PaymentMethod = "BALANCE" | "CARD";
export type OrderStatus = "PROCESSING" | "COMPLETED" | "FAILED";
export type FailurePhase = "INVENTORY" | "PAYMENT";

export type FichaItem = {
  productId: string;
  productName: string;
  quantity: number;
  unitPriceInCents: number;
};

/** Ficha como o gateway devolve (`createFicha` / `ficha`). */
export type Ficha = {
  id: string;
  code: string;
  shopId: number;
  status: FichaStatus;
  totalInCents: number;
  installments: number;
  expiresAt: string;
  orderId: string | null;
  correlationId: string | null;
  paymentMethod: PaymentMethod | null;
  cardId: string | null;
  items: FichaItem[];
};

export type OrderState = {
  id: string;
  status: OrderStatus;
  failurePhase: FailurePhase | null;
  failureReason: string | null;
};

/** O que o balcão vê (`redeemFicha` / `counterFicha`). */
export type CounterFicha = {
  fichaId: string;
  orderId: string;
  correlationId: string;
  totalInCents: number;
  alreadyRedeemed: boolean;
  orderStatus: OrderStatus;
  failurePhase: FailurePhase | null;
  failureReason: string | null;
  items: FichaItem[];
};

export type CartLineInput = { productId: string; quantity: number };

export type FichaCart = {
  shopId: number;
  installments: number;
  lines: CartLineInput[];
  /** Saldo ou cartão escolhido; o cartão leva o id da wallet. */
  paymentMethod?: PaymentMethod;
  cardId?: string;
};
