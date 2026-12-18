import { describe, expect, it } from "bun:test";
import { issueOtpCode } from "./otp.service";

describe("issueOtpCode (AC2)", () => {
  it("usa o código fixo só quando a configuração o resolveu", () => {
    expect(issueOtpCode("123456")).toBe("123456");
  });

  it("sem código fixo emite 6 dígitos aleatórios", () => {
    const codes = new Set(Array.from({ length: 20 }, () => issueOtpCode(null)));
    for (const code of codes) expect(code).toMatch(/^\d{6}$/);
    expect(codes.size).toBeGreaterThan(1);
  });
});
