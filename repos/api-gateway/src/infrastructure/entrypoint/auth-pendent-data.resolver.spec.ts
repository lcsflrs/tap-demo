import { describe, expect, it, jest } from 'bun:test';
import { status } from '@grpc/grpc-js';
import type { ClientGrpc } from '@nestjs/microservices';
import { AuthUserStatus } from '@tap/contracts/auth/v1';
import { GraphQLError } from 'graphql';
import { of, throwError } from 'rxjs';
import { AuthClient } from '../clients/auth.client';
import { AuthResolver } from './auth.resolver';

const SIGN_IN = {
  token: 'novo-jwt',
  user: { id: 7, name: 'Cliente', email: 'c@tap.test', operator: false },
  status: AuthUserStatus.READY,
  pendent: [],
  hasCreditCard: false,
};

function setup(response: unknown) {
  const service = {
    submitPendentData: jest.fn(() =>
      response instanceof Error || (response as { code?: number }).code
        ? throwError(() => response)
        : of(response),
    ),
  };
  const client = new AuthClient({
    getService: () => service,
  } as unknown as ClientGrpc);
  client.onModuleInit();
  return { resolver: new AuthResolver(client), service };
}

const me = { customerId: 7, email: 'c@tap.test', name: 'C', operator: false };

describe('AuthResolver.submitPendentData (US-33a, ADR-018)', () => {
  it('usa o id do token, não um campo do input', async () => {
    const { resolver, service } = setup(SIGN_IN);
    const result = await resolver.submitPendentData(
      { document: '52998224725', phone: '11987654321' },
      me,
    );
    expect(service.submitPendentData).toHaveBeenCalledWith({
      userId: 7,
      document: '52998224725',
      phone: '11987654321',
    });
    expect(result.token).toBe('novo-jwt');
  });

  it.each([
    [status.ALREADY_EXISTS, 'DOCUMENT_TAKEN'],
    [status.FAILED_PRECONDITION, 'ALREADY_COMPLETED'],
    [status.INVALID_ARGUMENT, 'INVALID_PENDENT_DATA'],
    // Token válido de usuário que não existe mais: sessão inválida.
    [status.NOT_FOUND, 'UNAUTHENTICATED'],
  ])('gRPC %s vira GraphQLError %s', async (code, expected) => {
    const { resolver } = setup({ code, details: 'x' });
    const error = await resolver
      .submitPendentData({ document: '1', phone: '2' }, me)
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(GraphQLError);
    expect((error as GraphQLError).extensions.code).toBe(expected);
  });
});
