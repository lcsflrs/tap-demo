import { describe, expect, it } from "bun:test";
import { migrateStoredSession } from "./auth-session-migration";

describe("migrateStoredSession (US-33a, ADR-018)", () => {
  it("tira o CPF que a versão anterior guardava no navegador", () => {
    const migrated = migrateStoredSession({
      session: { token: "t", status: "ready", document: "52998224725" },
    });
    expect(migrated).toEqual({ session: { token: "t", status: "ready" } });
  });

  it("sem sessão ou com estado inválido, devolve sem sessão", () => {
    expect(migrateStoredSession({ session: null })).toEqual({ session: null });
    expect(migrateStoredSession(undefined)).toEqual({ session: null });
  });
});
