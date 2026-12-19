type GqlErrorLike = {
  errors?: ReadonlyArray<{
    message?: string;
    extensions?: {
      code?: unknown;
      status?: unknown;
      originalError?: { statusCode?: unknown };
    };
  }>;
  networkError?: unknown;
  statusCode?: unknown;
  message?: string;
};

export type FichaErrorKind =
  | "FICHA_NOT_FOUND"
  | "FICHA_EXPIRED"
  | "FICHA_WRONG_SHOP"
  | "FICHA_NOT_REDEEMED"
  | "FORBIDDEN"
  | "UNAUTHENTICATED"
  | "BAD_REQUEST"
  | "CONFLICT"
  | "UNAVAILABLE"
  | "UNKNOWN";

const KNOWN: ReadonlySet<string> = new Set([
  "FICHA_NOT_FOUND",
  "FICHA_EXPIRED",
  "FICHA_WRONG_SHOP",
  "FICHA_NOT_REDEEMED",
  "FORBIDDEN",
  "UNAUTHENTICATED",
  "BAD_REQUEST",
  "CONFLICT",
]);

function statusOf(err: GqlErrorLike): number | null {
  const ext = err.errors?.[0]?.extensions;
  for (const value of [ext?.status, ext?.originalError?.statusCode, err.statusCode]) {
    if (typeof value === "number") return value;
  }
  return null;
}

/** Classifica um erro do Apollo pelo `extensions.code` (ADR-016) e pelo status. */
export function fichaErrorKind(error: unknown): FichaErrorKind {
  if (!error) return "UNKNOWN";
  const err = error as GqlErrorLike;
  const code = err.errors?.[0]?.extensions?.code;
  if (typeof code === "string" && KNOWN.has(code)) return code as FichaErrorKind;
  const status = statusOf(err);
  if (status === 409) return "CONFLICT";
  if (status === 400) return "BAD_REQUEST";
  if (status === 401) return "UNAUTHENTICATED";
  if (status === 403) return "FORBIDDEN";
  if (status === 404) return "FICHA_NOT_FOUND";
  if (status != null && status >= 500) return "UNAVAILABLE";
  if (!err.errors?.length) return "UNAVAILABLE"; // rede ou transporte
  return "UNKNOWN";
}

/** Falhas que passam sozinhas: o acompanhamento recua e tenta de novo. */
export function isTransient(kind: FichaErrorKind): boolean {
  return kind === "UNAVAILABLE" || kind === "UNKNOWN";
}

export function createFichaErrorMessage(kind: FichaErrorKind): string {
  switch (kind) {
    case "BAD_REQUEST":
      return "Um dos produtos não está mais disponível nesta loja. Revise o carrinho.";
    case "CONFLICT":
      return "O carrinho mudou durante a tentativa. Tente gerar a ficha de novo.";
    case "UNAUTHENTICATED":
      return "Sessão expirada. Entre de novo.";
    case "UNAVAILABLE":
      return "Serviço indisponível no momento. Tente de novo em instantes.";
    default:
      return "Não foi possível gerar a ficha. Tente de novo.";
  }
}

export function counterErrorMessage(kind: FichaErrorKind): string {
  switch (kind) {
    case "FICHA_NOT_FOUND":
      return "Ficha não encontrada. Confira o código.";
    case "FICHA_EXPIRED":
      return "Ficha expirada. Não entregue; o cliente precisa gerar outra.";
    case "FICHA_WRONG_SHOP":
      return "Ficha de outra loja. Não entregue.";
    case "FICHA_NOT_REDEEMED":
      return "Ficha ainda não lida.";
    case "FORBIDDEN":
      return "Acesso só para operador do balcão.";
    case "UNAUTHENTICATED":
      return "Sessão expirada. Entre de novo.";
    case "BAD_REQUEST":
      return "Código inválido. Confira os 8 caracteres.";
    case "UNAVAILABLE":
      return "Serviço indisponível. Tente de novo em instantes.";
    default:
      return "Não foi possível ler a ficha. Tente de novo.";
  }
}
