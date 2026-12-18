import { afterAll, beforeAll, describe, expect, it, jest } from 'bun:test';
import { createHmac } from 'node:crypto';
import { Logger, UnauthorizedException } from '@nestjs/common';
import { GatewayJwtService } from './gateway-jwt.service';
import { EXAMPLE_JWT_SECRET, resolveJwtSecret } from './jwt-secret';

describe('resolveJwtSecret (AC1, ADR-012)', () => {
  it('em dev/test, ausente usa o valor de dev', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    expect(resolveJwtSecret({ NODE_ENV: 'test' })).toBe(EXAMPLE_JWT_SECRET);
    warn.mockRestore();
  });

  it.each([['production'], ['staging'], [undefined]])(
    'NODE_ENV=%s: ausente, de exemplo ou curto falha',
    (NODE_ENV) => {
      expect(() => resolveJwtSecret({ NODE_ENV })).toThrow('AUTH_JWT_SECRET');
      expect(() =>
        resolveJwtSecret({ NODE_ENV, AUTH_JWT_SECRET: EXAMPLE_JWT_SECRET }),
      ).toThrow('AUTH_JWT_SECRET');
      expect(() =>
        resolveJwtSecret({ NODE_ENV, AUTH_JWT_SECRET: 'curto' }),
      ).toThrow('32');
    },
  );

  it('fora de dev aceita segredo forte', () => {
    const strong = 'x'.repeat(40);
    expect(
      resolveJwtSecret({ NODE_ENV: 'production', AUTH_JWT_SECRET: strong }),
    ).toBe(strong);
  });
});

describe('GatewayJwtService — alg (ADR-012)', () => {
  const SECRET = 'alg-spec-secret';
  const previous = process.env.AUTH_JWT_SECRET;
  beforeAll(() => {
    process.env.AUTH_JWT_SECRET = SECRET;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.AUTH_JWT_SECRET;
    else process.env.AUTH_JWT_SECRET = previous;
  });

  function token(alg: string): string {
    const enc = (v: object) =>
      Buffer.from(JSON.stringify(v)).toString('base64url');
    const data = `${enc({ alg, typ: 'JWT' })}.${enc({
      iss: 'tap-auth',
      sub: '7',
      exp: Math.floor(Date.now() / 1000) + 60,
    })}`;
    return `${data}.${createHmac('sha256', SECRET).update(data).digest('base64url')}`;
  }

  it('aceita HS256', () => {
    expect(new GatewayJwtService().verify(token('HS256')).customerId).toBe(7);
  });

  it.each(['none', 'HS512', 'RS256'])(
    'recusa alg %s mesmo com HMAC válido',
    (alg) => {
      expect(() => new GatewayJwtService().verify(token(alg))).toThrow(
        UnauthorizedException,
      );
    },
  );
});
