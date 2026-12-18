import { describe, expect, it } from 'bun:test';
import { signTestToken, TEST_SECRET } from '../../test-support/jwt';
import { extractBearer, RealtimeJwtVerifier } from './realtime-jwt.verifier';

// Vetor fixo no formato exato do AuthJwtService (sub "42", exp em 2100):
// se o auth mudar o formato, este teste e o do gateway quebram juntos.
const AUTH_VECTOR =
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiI0MiIsImVtYWlsIjoiYW5hQGV4YW1wbGUuY29tIiwibmFtZSI6IkFuYSIsInN0YXR1cyI6IlJFQURZIiwiaXNzIjoidGFwLWF1dGgiLCJpYXQiOjE3OTcwMDAwMDAsImV4cCI6NDEwMjQ0NDgwMH0.2-HSdg6oF3tnLpWkmfoAzEA6QVzVVhsuXQ5BZ_MFq5w';

const verifier = new RealtimeJwtVerifier(TEST_SECRET);
const now = Date.UTC(2026, 11, 18);
const future = Math.floor(now / 1000) + 600;

describe('RealtimeJwtVerifier (ADR-013)', () => {
  it('aceita o token emitido pelo auth', () => {
    expect(verifier.verify(AUTH_VECTOR, now)).toEqual({
      customerId: 42,
      exp: 4102444800,
    });
  });

  it.each([
    ['alg none', signTestToken({ sub: '1', exp: future }, { alg: 'none' })],
    ['alg HS512', signTestToken({ sub: '1', exp: future }, { alg: 'HS512' })],
    [
      'outro segredo',
      signTestToken({ sub: '1', exp: future }, { secret: 'x'.repeat(40) }),
    ],
    ['iss errado', signTestToken({ sub: '1', exp: future, iss: 'evil' })],
    ['sem exp', signTestToken({ sub: '1' })],
    ['sub não numérico', signTestToken({ sub: 'abc', exp: future })],
    ['sub zero', signTestToken({ sub: '0', exp: future })],
    ['sub acima de int32', signTestToken({ sub: '2147483648', exp: future })],
    ['malformado', 'a.b'],
  ])('recusa %s', (_label, token) => {
    expect(verifier.verify(token, now)).toBeNull();
  });

  it('expira como o gateway: vale com exp == agora, não depois', () => {
    const exp = Math.floor(now / 1000);
    const token = signTestToken({ sub: '7', exp });
    expect(verifier.verify(token, now)).not.toBeNull();
    expect(verifier.verify(token, now + 1000)).toBeNull();
  });

  it('assinatura adulterada no payload é recusada', () => {
    const [h, , s] = AUTH_VECTOR.split('.');
    const forged = Buffer.from(
      JSON.stringify({ sub: '1', iss: 'tap-auth', exp: 4102444800 }),
    ).toString('base64url');
    expect(verifier.verify(`${h}.${forged}.${s}`, now)).toBeNull();
  });
});

describe('extractBearer', () => {
  it.each([
    ['Bearer abc', 'abc'],
    ['bearer abc', 'abc'],
    ['  BEARER   abc  ', 'abc'],
  ])('%p', (input, expected) => {
    expect(extractBearer(input)).toBe(expected);
  });

  it.each([
    [undefined],
    [123],
    [['Bearer abc']],
    [{ a: 1 }],
    ['abc'],
    ['Bearer'],
  ])('ignora %p', (input) => {
    expect(extractBearer(input)).toBeNull();
  });
});
