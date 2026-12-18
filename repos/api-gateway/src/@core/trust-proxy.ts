import { isDevEnv } from '../infrastructure/auth/jwt-secret';

/**
 * Valor do `trust proxy` do Express, que decide de onde vem `req.ip` (limite
 * por IP do OTP, ADR-012). Fora de dev é obrigatório: sem ele, atrás de um
 * proxy, todo usuário teria o IP do proxy e o limite travaria o login de
 * todos. `true` (confiar em qualquer X-Forwarded-For) é forjável e recusado.
 */
export function resolveTrustProxy(
  env: NodeJS.ProcessEnv = process.env,
): boolean | number | string {
  const raw = env.TRUST_PROXY?.trim();
  if (!raw) {
    if (isDevEnv(env)) return false;
    throw new Error(
      'TRUST_PROXY é obrigatório fora de development/test: "false" sem proxy, número de hops ou lista de IP/CIDR dos proxies',
    );
  }
  if (raw === 'true') {
    throw new Error(
      'TRUST_PROXY=true confia em qualquer X-Forwarded-For; use o número de hops ou a lista de IP/CIDR dos proxies',
    );
  }
  if (raw === 'false') return false;
  if (/^\d+$/.test(raw)) return Number(raw);
  return raw;
}
