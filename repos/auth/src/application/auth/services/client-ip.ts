import { isIP } from "node:net";

/** Expande um IPv6 (com `::`) em 8 grupos hexadecimais. */
function expandIpv6(ip: string): string[] | null {
  const [head, tail, extra] = ip.split("::");
  if (extra !== undefined) return null;
  const left = head ? head.split(":") : [];
  const right = tail !== undefined && tail ? tail.split(":") : [];
  const missing = 8 - left.length - right.length;
  if (tail === undefined && missing !== 0) return null;
  if (missing < 0) return null;
  return [...left, ...Array<string>(missing).fill("0"), ...right].map((g) =>
    g.toLowerCase().padStart(4, "0"),
  );
}

/**
 * IP normalizado para o limite por IP (ADR-012): IPv4 mapeado vira IPv4 e
 * IPv6 vira o prefixo /64 (quem tem um /64 roda IPs dentro dele à vontade).
 * Valor que não é IP → null (só o limite por e-mail vale).
 */
export function normalizeClientIp(
  raw: string | null | undefined,
): string | null {
  const value = raw?.trim();
  if (!value) return null;
  const mapped = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(value);
  if (mapped && isIP(mapped[1]) === 4) return mapped[1];
  const kind = isIP(value);
  if (kind === 4) return value;
  if (kind !== 6) return null;
  const groups = expandIpv6(value.split("%")[0]);
  return groups ? `${groups.slice(0, 4).join(":")}::/64` : null;
}
