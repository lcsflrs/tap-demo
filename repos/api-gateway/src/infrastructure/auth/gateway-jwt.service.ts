import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable, UnauthorizedException } from '@nestjs/common';
import { resolveJwtSecret } from './jwt-secret';

function base64Url(input: Buffer | string): string {
  const buf = typeof input === 'string' ? Buffer.from(input) : input;
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

export type GatewayJwtPayload = {
  customerId: number;
  email: string;
  name: string;
  /** Operador do balcão (ADR-016): só `operator === true` no token vale. */
  operator: boolean;
};

@Injectable()
export class GatewayJwtService {
  // Lido no construtor: sem segredo válido o gateway não sobe (ADR-012).
  private readonly secret = resolveJwtSecret();

  verify(token: string): GatewayJwtPayload {
    const parts = token.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Invalid token');
    }
    const [header, payload, signature] = parts;
    // Só HS256: `none` ou outro alg não passa nem antes da assinatura.
    let alg: unknown;
    try {
      alg = (
        JSON.parse(Buffer.from(header, 'base64url').toString('utf8')) as {
          alg?: unknown;
        }
      ).alg;
    } catch {
      throw new UnauthorizedException('Invalid token');
    }
    if (alg !== 'HS256') {
      throw new UnauthorizedException('Invalid token');
    }
    const data = `${header}.${payload}`;
    const expected = base64Url(
      createHmac('sha256', this.secret).update(data).digest(),
    );
    const sigBuf = Buffer.from(signature);
    const expectedBuf = Buffer.from(expected);
    if (
      sigBuf.length !== expectedBuf.length ||
      !timingSafeEqual(sigBuf, expectedBuf)
    ) {
      throw new UnauthorizedException('Invalid token');
    }

    let parsed: {
      sub?: string;
      iss?: string;
      exp?: number;
      email?: string;
      name?: string;
      operator?: unknown;
    };
    try {
      parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    } catch {
      throw new UnauthorizedException('Invalid token');
    }

    if (parsed.iss !== 'tap-auth') {
      throw new UnauthorizedException('Invalid token');
    }
    const now = Math.floor(Date.now() / 1000);
    if (typeof parsed.exp !== 'number' || parsed.exp < now) {
      throw new UnauthorizedException('Token expired');
    }
    const customerId = Number(parsed.sub);
    // customer_id é int32 no proto: acima disso daria a volta no fio.
    if (
      !Number.isInteger(customerId) ||
      customerId <= 0 ||
      customerId > 2147483647
    ) {
      throw new UnauthorizedException('Invalid token');
    }
    return {
      customerId,
      email: typeof parsed.email === 'string' ? parsed.email : '',
      name: typeof parsed.name === 'string' ? parsed.name : '',
      operator: parsed.operator === true,
    };
  }
}
