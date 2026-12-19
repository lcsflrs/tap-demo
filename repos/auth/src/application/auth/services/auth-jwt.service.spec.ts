import { afterEach, beforeEach, describe, expect, it } from "bun:test";
import { AuthUserStatus } from "src/domain/model/auth-user-status.enum";
import type { UserRecord } from "src/domain/repositories/user.repository";
import { buildSignInResult } from "../sign-in-result";
import { AuthJwtService } from "./auth-jwt.service";

const user = (email: string): UserRecord =>
  ({
    id: 7,
    email,
    name: "Ana",
    image: null,
    status: AuthUserStatus.READY,
  }) as UserRecord;

function claims(token: string): Record<string, unknown> {
  const [, payload] = token.split(".");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

describe("AuthJwtService.sign: claim operator (US-30b, ADR-016)", () => {
  const saved = { ...process.env };

  beforeEach(() => {
    process.env.NODE_ENV = "test";
    process.env.OPERATOR_EMAILS = "op@tap.dev";
    process.env.AUTH_JWT_TTL_SECONDS = "604800";
    process.env.OPERATOR_JWT_TTL_SECONDS = "3600";
  });

  afterEach(() => {
    process.env = { ...saved };
  });

  it("operador recebe operator: true e token curto", async () => {
    const token = await new AuthJwtService().sign(user("OP@tap.dev"));
    const c = claims(token);
    expect(c.operator).toBe(true);
    expect((c.exp as number) - (c.iat as number)).toBe(3600);
  });

  it("cliente comum não recebe o claim e mantém o TTL normal", async () => {
    const token = await new AuthJwtService().sign(user("cliente@tap.dev"));
    const c = claims(token);
    expect("operator" in c).toBe(false);
    expect((c.exp as number) - (c.iat as number)).toBe(604800);
  });

  it("TTL de operador nunca passa do TTL geral", async () => {
    process.env.AUTH_JWT_TTL_SECONDS = "600";
    const c = claims(await new AuthJwtService().sign(user("op@tap.dev")));
    expect((c.exp as number) - (c.iat as number)).toBe(600);
  });

  it("o resultado do login informa se é operador", () => {
    expect(buildSignInResult(user("op@tap.dev"), "t").user.operator).toBe(true);
    expect(buildSignInResult(user("cliente@tap.dev"), "t").user.operator).toBe(
      false,
    );
  });
});
