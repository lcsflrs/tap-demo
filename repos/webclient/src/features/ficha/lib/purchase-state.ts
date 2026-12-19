import type {
  FailurePhase,
  FichaStatus,
  OrderStatus,
} from "../model/types";

export type PurchaseKind =
  | "awaiting-redeem"
  | "expired"
  | "processing"
  | "slow"
  | "completed"
  | "failed";

export type PurchaseState = {
  kind: PurchaseKind;
  /** Mensagem principal, em pt-BR; nunca o texto cru do backend. */
  message: string;
  /** Motivo do backend, só como detalhe. */
  detail: string | null;
  terminal: boolean;
};

export type PurchaseInput = {
  fichaStatus: FichaStatus;
  order: {
    status: OrderStatus;
    failurePhase: FailurePhase | null;
    failureReason: string | null;
  } | null;
  /** Processando há tempo demais (ver `nextPoll`). */
  slow?: boolean;
};

const TIMEOUT_PREFIX = /^saga timeout/i;

/** O watchdog da saga também preenche a fase: o prefixo diz que foi timeout. */
export function isSagaTimeout(reason: string | null): boolean {
  return reason != null && TIMEOUT_PREFIX.test(reason.trim());
}

function failed(message: string, detail: string | null): PurchaseState {
  return { kind: "failed", message, detail, terminal: true };
}

/** Estado da compra que a tela mostra (critério 3 da US-30b). */
export function purchaseStateOf(input: PurchaseInput): PurchaseState {
  const { fichaStatus, order } = input;
  if (fichaStatus === "AWAITING_REDEEM") {
    return {
      kind: "awaiting-redeem",
      message: "Mostre o QR no balcão.",
      detail: null,
      terminal: false,
    };
  }
  if (fichaStatus === "EXPIRED") {
    return {
      kind: "expired",
      message: "Ficha expirada. Gere outra no catálogo.",
      detail: null,
      terminal: true,
    };
  }
  if (!order || order.status === "PROCESSING") {
    return input.slow
      ? {
          kind: "slow",
          message: "Está demorando mais que o normal. Aguarde no balcão.",
          detail: null,
          terminal: false,
        }
      : {
          kind: "processing",
          message: "Ficha lida. Reservando os itens e cobrando…",
          detail: null,
          terminal: false,
        };
  }
  if (order.status === "COMPLETED") {
    return {
      kind: "completed",
      message: "Compra concluída. Retire os itens no balcão.",
      detail: null,
      terminal: true,
    };
  }
  const detail = order.failureReason;
  if (isSagaTimeout(detail) || !order.failurePhase) {
    return failed("Não foi possível concluir a compra. Procure o balcão.", detail);
  }
  if (order.failurePhase === "INVENTORY") {
    return failed("Sem estoque para um dos itens. Nada foi cobrado.", detail);
  }
  return failed(`${paymentRefusal(detail)} Os itens voltaram ao estoque.`, detail);
}

/** Motivos do `payment` (ADR-017) em palavras do cliente. */
const PAYMENT_REFUSALS: Record<string, string> = {
  "Insufficient balance": "Saldo insuficiente.",
  "Card not found": "Cartão não encontrado na sua carteira.",
  "Card blocked": "Cartão bloqueado.",
  "Card not authenticated": "Cartão não autenticado.",
  "Invalid payment method": "Forma de pagamento inválida.",
  "Stale payment request": "O pagamento demorou demais e não foi feito.",
};

function paymentRefusal(reason: string | null): string {
  return reason && Object.hasOwn(PAYMENT_REFUSALS, reason)
    ? PAYMENT_REFUSALS[reason]
    : "Pagamento recusado.";
}
