import { describe, expect, it, jest } from 'bun:test';
import type { ClientGrpc } from '@nestjs/microservices';
import { of } from 'rxjs';
import { AuthClient } from '../clients/auth.client';
import { AuthResolver } from './auth.resolver';

describe('AuthResolver.requestEmailOtp — IP do cliente (US-23)', () => {
  function setup() {
    const service = {
      requestEmailOtp: jest.fn((req: unknown) => {
        void req;
        return of({ ok: true, expiresInSeconds: 600 });
      }),
    };
    const client = new AuthClient({
      getService: () => service,
    } as unknown as ClientGrpc);
    client.onModuleInit();
    return { resolver: new AuthResolver(client), service };
  }

  it('repassa req.ip ao auth como clientIp', async () => {
    const { resolver, service } = setup();
    await resolver.requestEmailOtp(
      { email: 'ana@example.com', fullName: 'Ana' },
      { ip: '203.0.113.9' },
    );
    expect(service.requestEmailOtp).toHaveBeenCalledWith({
      email: 'ana@example.com',
      fullName: 'Ana',
      clientIp: '203.0.113.9',
    });
  });

  it('sem IP manda vazio (o auth aplica só o limite por e-mail)', async () => {
    const { resolver, service } = setup();
    await resolver.requestEmailOtp(
      { email: 'ana@example.com', fullName: 'Ana' },
      {},
    );
    expect(service.requestEmailOtp.mock.calls[0][0]).toMatchObject({
      clientIp: '',
    });
  });
});
