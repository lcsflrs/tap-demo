export type PollStage = "awaiting" | "processing" | "terminal";
export type PollError = "auth" | "not-found" | "transient" | null;

export type PollInput = {
  stage: PollStage;
  role: "customer" | "counter";
  now: number;
  /** Validade da ficha (ms epoch); a espera termina logo depois dela. */
  expiresAt: number | null;
  /** Quando o pedido entrou em PROCESSING (ms epoch). */
  processingSince: number | null;
  hidden: boolean;
  error: PollError;
  consecutiveFailures: number;
};

export type PollDecision =
  | { kind: "stop"; reason: "terminal" | "auth" | "not-found" }
  | { kind: "wait"; ms: number; slow: boolean };

/** Espera da leitura: rede de segurança; o evento order.created acelera. */
export const AWAITING_MS = 15_000;
export const PAST_EXPIRY_MS = 5_000;
export const PROCESSING_MS = { customer: 5_000, counter: 2_000 } as const;
export const SLOW_AFTER_MS = 120_000;
export const SLOW_MS = 15_000;
export const HIDDEN_MS = 30_000;
export const MAX_BACKOFF_MS = 30_000;

/**
 * Próximo passo do acompanhamento (US-30b). Puro, para testar sem DOM:
 * parar em estado final ou sessão vencida, recuar em falha transitória,
 * espaçar com a aba escondida e marcar "lento" depois de 2 min processando.
 */
export function nextPoll(input: PollInput): PollDecision {
  if (input.error === "auth") return { kind: "stop", reason: "auth" };
  if (input.error === "not-found") return { kind: "stop", reason: "not-found" };
  if (input.stage === "terminal") return { kind: "stop", reason: "terminal" };

  const slow =
    input.stage === "processing" &&
    input.processingSince != null &&
    input.now - input.processingSince >= SLOW_AFTER_MS;

  let ms: number;
  if (input.stage === "awaiting") {
    ms = AWAITING_MS;
    if (input.expiresAt != null) {
      // Consulta logo depois de expirar, para mostrar a ficha expirada.
      const left = input.expiresAt - input.now;
      // Já passou do prazo local e o servidor ainda não expirou: relógio
      // adiantado; consulta devagar em vez de a cada segundo.
      ms = left < 0 ? PAST_EXPIRY_MS : Math.min(ms, Math.max(1_000, left + 500));
    }
  } else {
    ms = slow ? SLOW_MS : PROCESSING_MS[input.role];
  }

  if (input.error === "transient") {
    const backoff = ms * 2 ** Math.min(input.consecutiveFailures, 5);
    ms = Math.min(MAX_BACKOFF_MS, Math.max(ms, backoff));
  }
  if (input.hidden) ms = Math.max(ms, HIDDEN_MS);
  return { kind: "wait", ms, slow };
}
