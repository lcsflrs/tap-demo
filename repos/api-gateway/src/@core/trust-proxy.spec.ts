import { describe, expect, it } from 'bun:test';
import { resolveTrustProxy } from './trust-proxy';

describe('resolveTrustProxy (ADR-012)', () => {
  it('em dev, ausente = não confia em proxy', () => {
    expect(resolveTrustProxy({ NODE_ENV: 'development' })).toBe(false);
  });

  it.each([['production'], ['staging'], [undefined]])(
    'NODE_ENV=%s: ausente falha o boot',
    (NODE_ENV) => {
      expect(() => resolveTrustProxy({ NODE_ENV })).toThrow('TRUST_PROXY');
    },
  );

  it('recusa true (X-Forwarded-For forjável)', () => {
    expect(() =>
      resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY: 'true' }),
    ).toThrow('TRUST_PROXY=true');
  });

  it.each([
    ['false', false],
    ['1', 1],
    ['10.0.0.0/8, 172.16.0.0/12', '10.0.0.0/8, 172.16.0.0/12'],
  ])('TRUST_PROXY=%s → %p', (raw, expected) => {
    expect(
      resolveTrustProxy({ NODE_ENV: 'production', TRUST_PROXY: raw }),
    ).toBe(expected);
  });
});
