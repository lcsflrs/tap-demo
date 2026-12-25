import { describe, expect, it } from "bun:test";
import {
  isValidCpf,
  isValidPhone,
  normalizeDigits,
  pendentFields,
  statusOf,
} from "./pendent-data";
import { AuthUserStatus } from "./auth-user-status.enum";

describe("dados pendentes do cadastro (US-33a)", () => {
  it("normaliza para só dígitos", () => {
    expect(normalizeDigits("529.982.247-25")).toBe("52998224725");
    expect(normalizeDigits("(11) 98765-4321")).toBe("11987654321");
  });

  it("recusa letras e entrada longa demais", () => {
    expect(normalizeDigits("abc52998224725")).toBe("");
    expect(normalizeDigits("5".repeat(33))).toBe("");
  });

  it.each([
    ["52998224725", true],
    ["11144477735", true],
    ["52998224724", false],
    ["11111111111", false],
    ["5299822472", false],
    ["529982247250", false],
    ["5299822472a", false],
  ])("CPF %s → %s", (cpf, expected) => {
    expect(isValidCpf(cpf)).toBe(expected);
  });

  it.each([
    ["11987654321", true],
    ["1198765432", false],
    ["119876543210", false],
    ["1198765432a", false],
  ])("telefone %s → %s", (phone, expected) => {
    expect(isValidPhone(phone)).toBe(expected);
  });

  it("lista só o que falta", () => {
    expect(pendentFields({ document: null, phone: null })).toEqual([
      "document",
      "phone",
    ]);
    expect(pendentFields({ document: "52998224725", phone: null })).toEqual([
      "phone",
    ]);
    expect(
      pendentFields({ document: "52998224725", phone: "11987654321" }),
    ).toEqual([]);
  });

  it("status vem dos dados", () => {
    expect(statusOf({ document: null, phone: "11987654321" })).toBe(
      AuthUserStatus.PENDENT,
    );
    expect(statusOf({ document: "52998224725", phone: "11987654321" })).toBe(
      AuthUserStatus.READY,
    );
  });
});
