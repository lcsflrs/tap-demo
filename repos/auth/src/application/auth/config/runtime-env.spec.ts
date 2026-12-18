import { describe, expect, it, jest } from "bun:test";
import { Logger } from "@nestjs/common";
import { isDevEnv, resolveFixedOtpCode, resolveSecret } from "./runtime-env";

const EXAMPLE = "dev-auth-jwt-secret-change-me";
const STRONG = "s".repeat(32);

describe("resolveSecret (AC1, ADR-012)", () => {
  it.each(["development", "test"])(
    "%s: ausente ou de exemplo usa o default de dev com aviso",
    (NODE_ENV) => {
      const warn = jest
        .spyOn(Logger.prototype, "warn")
        .mockImplementation(() => undefined);
      expect(resolveSecret("AUTH_JWT_SECRET", EXAMPLE, { NODE_ENV })).toBe(
        EXAMPLE,
      );
      expect(
        resolveSecret("AUTH_JWT_SECRET", EXAMPLE, {
          NODE_ENV,
          AUTH_JWT_SECRET: EXAMPLE,
        }),
      ).toBe(EXAMPLE);
      expect(warn).toHaveBeenCalledTimes(2);
      warn.mockRestore();
    },
  );

  it.each([["production"], ["staging"], [undefined]])(
    "NODE_ENV=%s: ausente ou de exemplo falha nomeando a variável",
    (NODE_ENV) => {
      expect(() =>
        resolveSecret("AUTH_JWT_SECRET", EXAMPLE, { NODE_ENV }),
      ).toThrow("AUTH_JWT_SECRET");
      expect(() =>
        resolveSecret("AUTH_JWT_SECRET", EXAMPLE, {
          NODE_ENV,
          AUTH_JWT_SECRET: EXAMPLE,
        }),
      ).toThrow("AUTH_JWT_SECRET");
    },
  );

  it("fora de dev exige pelo menos 32 caracteres", () => {
    expect(() =>
      resolveSecret("AUTH_JWT_SECRET", EXAMPLE, {
        NODE_ENV: "production",
        AUTH_JWT_SECRET: "curto",
      }),
    ).toThrow("32");
    expect(
      resolveSecret("AUTH_JWT_SECRET", EXAMPLE, {
        NODE_ENV: "production",
        AUTH_JWT_SECRET: STRONG,
      }),
    ).toBe(STRONG);
  });
});

describe("resolveFixedOtpCode (AC2)", () => {
  it("sem a flag não há código fixo, nem em dev", () => {
    expect(resolveFixedOtpCode({ NODE_ENV: "development" })).toBeNull();
  });

  it("com a flag em dev/test devolve o código", () => {
    expect(
      resolveFixedOtpCode({ NODE_ENV: "test", AUTH_OTP_FIXED_CODE: "123456" }),
    ).toBe("123456");
  });

  it.each([["production"], ["staging"], [undefined]])(
    "NODE_ENV=%s com a flag falha o boot (nunca aceita 123456)",
    (NODE_ENV) => {
      expect(() =>
        resolveFixedOtpCode({ NODE_ENV, AUTH_OTP_FIXED_CODE: "123456" }),
      ).toThrow("AUTH_OTP_FIXED_CODE");
    },
  );

  it("formato inválido falha", () => {
    expect(() =>
      resolveFixedOtpCode({ NODE_ENV: "test", AUTH_OTP_FIXED_CODE: "12ab" }),
    ).toThrow("6 dígitos");
  });

  it("isDevEnv só para development e test", () => {
    expect(isDevEnv({ NODE_ENV: "development" })).toBe(true);
    expect(isDevEnv({ NODE_ENV: "staging" })).toBe(false);
    expect(isDevEnv({})).toBe(false);
  });
});
