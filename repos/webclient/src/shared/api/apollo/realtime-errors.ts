/**
 * Mensagens para os erros do realtime (ADR-013). Pelo WebSocket, o handshake
 * recusado fecha com 4403 (sem token, token inválido ou vencido) e os erros
 * de subscription trazem `extensions.code`.
 */
const AUTH_CLOSE_CODES: ReadonlySet<number> = new Set([4401, 4403]);

type MaybeGraphQLErrors = {
  errors?: ReadonlyArray<{ message?: string; extensions?: { code?: unknown } }>;
  message?: string;
  code?: unknown;
};

export function isRealtimeAuthClose(event: unknown): boolean {
  const code = (event as { code?: unknown } | null)?.code;
  return typeof code === "number" && AUTH_CLOSE_CODES.has(code);
}

function errorCode(err: MaybeGraphQLErrors): string | null {
  const code = err.errors?.[0]?.extensions?.code;
  return typeof code === "string" ? code : null;
}

/** Recusa de autenticação: handshake 4401/4403 ou UNAUTHENTICATED. */
export function isRealtimeAuthError(error: unknown): boolean {
  if (!error) return false;
  const err = error as MaybeGraphQLErrors;
  if (errorCode(err) === "UNAUTHENTICATED") return true;
  return isRealtimeAuthClose(err) || /\b440[13]\b/.test(err.message ?? "");
}

export function realtimeErrorMessage(error: unknown): string {
  if (!error) return "";
  const err = error as MaybeGraphQLErrors;
  switch (errorCode(err)) {
    case "MONITOR_DISABLED":
      return "Monitor desligado neste ambiente (REALTIME_MONITOR_ENABLED).";
    case "UNAUTHENTICATED":
      return "Sessão expirada ou inválida. Entre de novo.";
    case "TOO_MANY_SUBSCRIPTIONS":
      return "Muitas assinaturas abertas. Feche outras abas do monitor.";
  }
  if (isRealtimeAuthError(err)) {
    return "Sessão expirada ou inválida. Entre de novo.";
  }
  return err.message ?? String(error);
}
