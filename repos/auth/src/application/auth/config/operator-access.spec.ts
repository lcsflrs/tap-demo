import { describe, expect, it, spyOn } from "bun:test";
import { Logger } from "@nestjs/common";
import { isOperatorEmail, operatorJwtTtlSeconds } from "./operator-access";

describe("isOperatorEmail (US-30b, ADR-016)", () => {
  const env = { OPERATOR_EMAILS: " Ana@Tap.dev , bar@tap.dev,," };

  it("e-mail da lista é operador, sem diferenciar caixa nem espaços", () => {
    expect(isOperatorEmail("ana@tap.dev", env)).toBe(true);
    expect(isOperatorEmail("  BAR@TAP.DEV ", env)).toBe(true);
  });

  it("e-mail fora da lista não é operador", () => {
    expect(isOperatorEmail("cliente@tap.dev", env)).toBe(false);
  });

  it("lista ausente ou vazia: ninguém é operador", () => {
    expect(isOperatorEmail("ana@tap.dev", {})).toBe(false);
    expect(isOperatorEmail("ana@tap.dev", { OPERATOR_EMAILS: " , " })).toBe(
      false,
    );
    expect(isOperatorEmail("", { OPERATOR_EMAILS: "," })).toBe(false);
  });
});

describe("operatorJwtTtlSeconds", () => {
  it("padrão de 12 h", () => {
    expect(operatorJwtTtlSeconds({})).toBe(43200);
  });

  it("valor inválido cai no padrão com aviso", () => {
    const warn = spyOn(Logger.prototype, "warn").mockImplementation(() => {});
    try {
      expect(operatorJwtTtlSeconds({ OPERATOR_JWT_TTL_SECONDS: "12h" })).toBe(
        43200,
      );
      expect(warn).toHaveBeenCalledTimes(1);
      expect(operatorJwtTtlSeconds({ OPERATOR_JWT_TTL_SECONDS: "" })).toBe(
        43200,
      );
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });

  it("aceita inteiro positivo e ignora valor inválido", () => {
    expect(operatorJwtTtlSeconds({ OPERATOR_JWT_TTL_SECONDS: "3600" })).toBe(
      3600,
    );
    expect(operatorJwtTtlSeconds({ OPERATOR_JWT_TTL_SECONDS: "0" })).toBe(
      43200,
    );
    expect(operatorJwtTtlSeconds({ OPERATOR_JWT_TTL_SECONDS: "abc" })).toBe(
      43200,
    );
  });
});
