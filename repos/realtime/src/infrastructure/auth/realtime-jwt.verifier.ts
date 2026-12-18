import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { resolveJwtSecret } from './jwt-secret';

export type RealtimeUser = {
  customerId: number;
  /** `exp` do token, em segundos. */
  exp: number;
};

const INT32_MAX = 2_147_483_647;

function decodeJson(part: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(
      Buffer.from(part, 'base64url').toString('utf8'),
    );
    return value && typeof value === 'object'
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/**
 * Verifica o JWT do auth (HS256, `iss=tap-auth`, `exp`, `sub` = customerId),
 * com a mesma semântica do gateway: válido enquanto `exp >= agora`.
 * Devolve `null` para qualquer token inválido (ADR-013).
 */
@Injectable()
export class RealtimeJwtVerifier {
  // Lido no construtor: sem segredo válido o realtime não sobe (ADR-012).
  private readonly secret: string;

  constructor(secret?: string) {
    this.secret = secret ?? resolveJwtSecret();
  }

  verify(token: string, nowMs = Date.now()): RealtimeUser | null {
    const parts = token.split('.');
    if (parts.length !== 3) return null;
    const [header, payload, signature] = parts;
    if (decodeJson(header)?.alg !== 'HS256') return null;

    const expected = createHmac('sha256', this.secret)
      .update(`${header}.${payload}`)
      .digest('base64url');
    const sigBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expected);
    if (
      sigBuf.length !== expectedBuf.length ||
      !timingSafeEqual(sigBuf, expectedBuf)
    ) {
      return null;
    }

    const claims = decodeJson(payload);
    if (!claims || claims.iss !== 'tap-auth') return null;
    const exp = claims.exp;
    if (typeof exp !== 'number' || exp < Math.floor(nowMs / 1000)) {
      return null;
    }
    const sub = claims.sub;
    const customerId =
      typeof sub === 'string' && /^\d+$/.test(sub) ? Number(sub) : NaN;
    if (!Number.isInteger(customerId) || customerId < 1) return null;
    if (customerId > INT32_MAX) return null;
    return { customerId, exp };
  }
}

/**
 * Token do `connectionParams` (WS) ou do header (HTTP): `Bearer <jwt>`, com
 * caixa e espaços tolerados. Valor que não é string é ignorado.
 */
export function extractBearer(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = /^\s*bearer\s+(\S+)\s*$/i.exec(value);
  return match ? match[1] : null;
}
