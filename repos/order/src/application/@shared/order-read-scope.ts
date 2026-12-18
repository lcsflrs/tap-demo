/**
 * Quem pode ler o pedido (US-21). `customer` só vê os próprios pedidos;
 * `any` é o GraphQL de debug, sem dono, protegido pelo bind interno.
 */
export type OrderReadScope =
  { kind: 'any' } | { kind: 'customer'; customerId: number };

export const ANY_READER: OrderReadScope = Object.freeze({ kind: 'any' });

/** O pedido gravado com `customerId` pertence ao escopo? */
export function canRead(scope: OrderReadScope, customerId: string): boolean {
  return scope.kind === 'any' || customerId === String(scope.customerId);
}
