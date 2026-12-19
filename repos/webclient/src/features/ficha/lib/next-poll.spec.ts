import { describe, expect, it } from "bun:test";
import { nextPoll, type PollInput } from "./next-poll";

const NOW = 1_000_000;
const base: PollInput = {
  stage: "processing",
  role: "customer",
  now: NOW,
  expiresAt: null,
  processingSince: NOW,
  hidden: false,
  error: null,
  consecutiveFailures: 0,
};

describe("nextPoll (US-30b)", () => {
  it("para em estado final, sessão vencida ou ficha que sumiu", () => {
    expect(nextPoll({ ...base, stage: "terminal" })).toEqual({
      kind: "stop",
      reason: "terminal",
    });
    expect(nextPoll({ ...base, error: "auth" })).toEqual({
      kind: "stop",
      reason: "auth",
    });
    expect(nextPoll({ ...base, error: "not-found" })).toEqual({
      kind: "stop",
      reason: "not-found",
    });
  });

  it("processando: 5 s no cliente, 2 s no balcão; depois de 2 min fica lento e espaça", () => {
    expect(nextPoll(base)).toEqual({ kind: "wait", ms: 5_000, slow: false });
    expect(nextPoll({ ...base, role: "counter" })).toEqual({
      kind: "wait",
      ms: 2_000,
      slow: false,
    });
    expect(nextPoll({ ...base, processingSince: NOW - 120_000 })).toEqual({
      kind: "wait",
      ms: 15_000,
      slow: true,
    });
  });

  it("aguardando leitura: 15 s, mas consulta logo depois de expirar", () => {
    const awaiting = { ...base, stage: "awaiting" as const, processingSince: null };
    expect(nextPoll(awaiting)).toEqual({ kind: "wait", ms: 15_000, slow: false });
    expect(nextPoll({ ...awaiting, expiresAt: NOW + 4_000 })).toEqual({
      kind: "wait",
      ms: 4_500,
      slow: false,
    });
    expect(nextPoll({ ...awaiting, expiresAt: NOW - 60_000 }).kind).toBe("wait");
    // Relógio local adiantado: o servidor ainda diz AWAITING; sem martelar.
    expect((nextPoll({ ...awaiting, expiresAt: NOW - 60_000 }) as { ms: number }).ms).toBe(
      5_000,
    );
    expect((nextPoll({ ...awaiting, expiresAt: NOW + 100 }) as { ms: number }).ms).toBe(
      1_000,
    );
  });

  it("falha transitória recua até 30 s; aba escondida espera pelo menos 30 s", () => {
    const fail = (n: number) =>
      (nextPoll({ ...base, error: "transient", consecutiveFailures: n }) as { ms: number }).ms;
    expect(fail(1)).toBe(10_000);
    expect(fail(2)).toBe(20_000);
    expect(fail(9)).toBe(30_000);
    expect((nextPoll({ ...base, hidden: true }) as { ms: number }).ms).toBe(30_000);
  });
});
