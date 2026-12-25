import { createHmac } from "node:crypto";
import { Injectable } from "@nestjs/common";
import {
  isOperatorEmail,
  operatorJwtTtlSeconds,
} from "../config/operator-access";
import { resolveSecret } from "../config/runtime-env";
import { statusOf } from "src/domain/model/pendent-data";
import type { UserRecord } from "src/domain/repositories/user.repository";

const DEFAULT_TTL_SECONDS = 60 * 60 * 24 * 7;

function base64Url(input: Buffer | string): string {
  const buf = typeof input === "string" ? Buffer.from(input) : input;
  return buf
    .toString("base64")
    .replace(/=/g, "")
    .replace(/\+/g, "-")
    .replace(/\//g, "_");
}

export const EXAMPLE_JWT_SECRET = "dev-auth-jwt-secret-change-me";

@Injectable()
export class AuthJwtService {
  // Lido no construtor: sem segredo válido o Nest não sobe (ADR-012).
  private readonly secret = resolveSecret(
    "AUTH_JWT_SECRET",
    EXAMPLE_JWT_SECRET,
  );

  private get ttlSeconds(): number {
    return Number(process.env.AUTH_JWT_TTL_SECONDS ?? DEFAULT_TTL_SECONDS);
  }

  async sign(user: UserRecord): Promise<string> {
    const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
    const now = Math.floor(Date.now() / 1000);
    // Operador (ADR-016): claim só quando verdadeiro e token de um turno, para
    // que tirar o e-mail da lista valha em horas, não em dias.
    const operator = isOperatorEmail(user.email);
    const ttl = operator
      ? Math.min(this.ttlSeconds, operatorJwtTtlSeconds())
      : this.ttlSeconds;
    const payload = base64Url(
      JSON.stringify({
        sub: String(user.id),
        email: user.email,
        name: user.name,
        status: statusOf(user),
        ...(operator ? { operator: true } : {}),
        iss: "tap-auth",
        iat: now,
        exp: now + ttl,
      }),
    );
    const data = `${header}.${payload}`;
    const signature = base64Url(
      createHmac("sha256", this.secret).update(data).digest(),
    );
    return `${data}.${signature}`;
  }
}
