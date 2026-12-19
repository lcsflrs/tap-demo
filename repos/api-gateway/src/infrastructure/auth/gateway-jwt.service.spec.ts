import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { createHmac } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import { GatewayJwtService } from './gateway-jwt.service';

const SECRET = 'jwt-spec-secret';

function tokenWithSub(sub: string, extra: object = {}): string {
  const enc = (v: object) =>
    Buffer.from(JSON.stringify(v)).toString('base64url');
  const data = `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc({
    iss: 'tap-auth',
    sub,
    exp: Math.floor(Date.now() / 1000) + 60,
    ...extra,
  })}`;
  const sig = createHmac('sha256', SECRET).update(data).digest('base64url');
  return `${data}.${sig}`;
}

describe('GatewayJwtService — sub como id de cliente', () => {
  const previous = process.env.AUTH_JWT_SECRET;
  beforeAll(() => {
    process.env.AUTH_JWT_SECRET = SECRET;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.AUTH_JWT_SECRET;
    else process.env.AUTH_JWT_SECRET = previous;
  });

  it('aceita o maior int32', () => {
    const jwt = new GatewayJwtService();
    expect(jwt.verify(tokenWithSub('2147483647')).customerId).toBe(2147483647);
  });

  // O customer_id é int32 no proto: acima disso o valor daria a volta no fio
  // e cairia em outro cliente (2^32 + 1001 → 1001).
  it.each(['2147483648', '4294968297', '0', '-1', '1.5'])(
    'recusa sub %s',
    (sub) => {
      const jwt = new GatewayJwtService();
      expect(() => jwt.verify(tokenWithSub(sub))).toThrow(
        UnauthorizedException,
      );
    },
  );
});

describe('GatewayJwtService — claim operator (US-30b, ADR-016)', () => {
  it('só operator === true vale', () => {
    const previous = process.env.AUTH_JWT_SECRET;
    process.env.AUTH_JWT_SECRET = SECRET;
    try {
      const jwt = new GatewayJwtService();
      const operator = (extra: object) =>
        jwt.verify(tokenWithSub('7', extra)).operator;
      expect(operator({ operator: true })).toBe(true);
      expect(operator({})).toBe(false);
      expect(operator({ operator: 'true' })).toBe(false);
      expect(operator({ operator: 1 })).toBe(false);
    } finally {
      if (previous === undefined) delete process.env.AUTH_JWT_SECRET;
      else process.env.AUTH_JWT_SECRET = previous;
    }
  });
});
