import { createHmac } from 'node:crypto';

export const TEST_SECRET = 'dev-auth-jwt-secret-change-me';

/** Assina como o `AuthJwtService` do auth (HS256, iss tap-auth). */
export function signTestToken(
  claims: Record<string, unknown>,
  options: { secret?: string; alg?: string } = {},
): string {
  const enc = (v: unknown) =>
    Buffer.from(JSON.stringify(v)).toString('base64url');
  const header = enc({ alg: options.alg ?? 'HS256', typ: 'JWT' });
  const payload = enc({ iss: 'tap-auth', ...claims });
  const signature = createHmac('sha256', options.secret ?? TEST_SECRET)
    .update(`${header}.${payload}`)
    .digest('base64url');
  return `${header}.${payload}.${signature}`;
}

export function tokenFor(customerId: number, expSeconds?: number): string {
  return signTestToken({
    sub: String(customerId),
    email: `c${customerId}@example.com`,
    name: `Cliente ${customerId}`,
    exp: expSeconds ?? Math.floor(Date.now() / 1000) + 3600,
  });
}
