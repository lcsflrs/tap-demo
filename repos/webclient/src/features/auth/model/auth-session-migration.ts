/**
 * Versão 1 do estado salvo da sessão: a 0 guardava o CPF do cliente, que
 * agora fica só no auth (ADR-018). Remove o campo de sessões já salvas.
 */
export const AUTH_SESSION_STORE_VERSION = 1;

export function migrateStoredSession(persisted: unknown): {
  session: Record<string, unknown> | null;
} {
  const session = (persisted as { session?: unknown } | undefined)?.session;
  if (!session || typeof session !== "object") return { session: null };
  const { document: _document, ...rest } = session as Record<string, unknown>;
  void _document;
  return { session: rest };
}
