/**
 * Argumentos e guardas do `wallet:credit` (ADR-017): só em desenvolvimento,
 * com ALLOW_DEV_CREDIT=1 e NODE_ENV diferente de production.
 */
export type CreditArgs = { customerId: number; amountInCents: number };

export function parseCreditArgs(
  argv: string[],
  env: Record<string, string | undefined>,
): CreditArgs {
  if (env.ALLOW_DEV_CREDIT !== '1' || env.NODE_ENV === 'production') {
    throw new Error(
      'wallet:credit é só de desenvolvimento: exige ALLOW_DEV_CREDIT=1 e NODE_ENV diferente de production',
    );
  }
  const [rawCustomer, rawAmount] = argv;
  const customerId = Number(rawCustomer);
  const amountInCents = Number(rawAmount);
  if (
    !/^\d+$/.test(rawCustomer ?? '') ||
    !Number.isSafeInteger(customerId) ||
    customerId <= 0
  ) {
    throw new Error('uso: wallet:credit <customerId> <centavos>');
  }
  if (
    !/^\d+$/.test(rawAmount ?? '') ||
    !Number.isSafeInteger(amountInCents) ||
    amountInCents <= 0
  ) {
    throw new Error('uso: wallet:credit <customerId> <centavos>');
  }
  return { customerId, amountInCents };
}
