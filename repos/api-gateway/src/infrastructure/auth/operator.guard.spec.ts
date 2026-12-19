import { describe, expect, it } from 'bun:test';
import { ExecutionContext, ForbiddenException } from '@nestjs/common';
import { OperatorGuard } from './operator.guard';

/** Contexto GraphQL mínimo: o GqlExecutionContext lê o 3º argumento. */
function contextWith(user: unknown): ExecutionContext {
  return {
    getArgs: () => [{}, {}, { req: { user } }, {}],
    getClass: () => Object,
    getHandler: () => () => undefined,
    getType: () => 'graphql',
  } as unknown as ExecutionContext;
}

describe('OperatorGuard (US-30b, ADR-016)', () => {
  it('deixa passar só quem tem operator: true', () => {
    expect(
      new OperatorGuard().canActivate(
        contextWith({ customerId: 7, operator: true }),
      ),
    ).toBe(true);
  });

  it('cliente comum ou sem usuário recebe FORBIDDEN', () => {
    expect(() =>
      new OperatorGuard().canActivate(
        contextWith({ customerId: 7, operator: false }),
      ),
    ).toThrow(ForbiddenException);
    expect(() =>
      new OperatorGuard().canActivate(contextWith(undefined)),
    ).toThrow(ForbiddenException);
  });
});
