import { beforeEach, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import { Cents } from '@tap/kernel/domain';
import {
  GatewayTimeoutError,
  GatewayUnavailableError,
} from 'src/domain/repositories/payment.gateway';
import {
  FakeGatewayConfig,
  FakePaymentGateway,
  fakeGatewayConfigFromEnv,
} from './fake-payment.gateway';

const base: FakeGatewayConfig = {
  approvalRate: 0.8,
  latencyMs: 0,
  failure: 'none',
  failureRate: 1,
};

function input(key: string) {
  return { idempotencyKey: key, amount: Cents.create(1000), installments: 1 };
}

describe('FakePaymentGateway', () => {
  beforeEach(() => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });

  it('decide igual para a mesma chave, mesmo em outra instância', async () => {
    for (let i = 0; i < 50; i++) {
      const key = `order-payment:o-${i}`;
      const first = await new FakePaymentGateway(base).authorize(input(key));
      const second = await new FakePaymentGateway(base).authorize(input(key));
      expect(second).toEqual(first);
    }
  });

  it('aprova perto da taxa configurada', async () => {
    const gateway = new FakePaymentGateway(base);
    let approved = 0;
    for (let i = 0; i < 2000; i++) {
      const d = await gateway.authorize(input(`order-payment:o-${i}`));
      if (d.status === 'APPROVED') approved += 1;
    }
    expect(approved / 2000).toBeGreaterThan(0.75);
    expect(approved / 2000).toBeLessThan(0.85);
  });

  it('getStatus é UNKNOWN antes e a decisão depois do authorize', async () => {
    const gateway = new FakePaymentGateway(base);
    expect(await gateway.getStatus('k')).toEqual({ status: 'UNKNOWN' });
    const decision = await gateway.authorize(input('k'));
    expect(await gateway.getStatus('k')).toEqual(decision);
  });

  it('timeout-after-send registra a decisão e lança GatewayTimeoutError', async () => {
    const gateway = new FakePaymentGateway({
      ...base,
      failure: 'timeout-after-send',
    });

    await expect(gateway.authorize(input('k'))).rejects.toBeInstanceOf(
      GatewayTimeoutError,
    );
    const status = await gateway.getStatus('k');
    expect(status.status).not.toBe('UNKNOWN');
  });

  it('unavailable lança sem registrar nada e passa no retry', async () => {
    const gateway = new FakePaymentGateway({ ...base, failure: 'unavailable' });

    await expect(gateway.authorize(input('k'))).rejects.toBeInstanceOf(
      GatewayUnavailableError,
    );
    expect(await gateway.getStatus('k')).toEqual({ status: 'UNKNOWN' });
    const retried = await gateway.authorize(input('k'));
    expect(retried.status).not.toBe('UNKNOWN');
  });

  it('lê a configuração do env e recusa valores inválidos', () => {
    expect(fakeGatewayConfigFromEnv({})).toEqual(base);
    expect(
      fakeGatewayConfigFromEnv({
        FAKE_GATEWAY_FAILURE: 'timeout-after-send',
        FAKE_GATEWAY_FAILURE_RATE: '0.5',
        FAKE_GATEWAY_APPROVAL_RATE: '1',
        FAKE_GATEWAY_LATENCY_MS: '20',
      }),
    ).toEqual({
      approvalRate: 1,
      latencyMs: 20,
      failure: 'timeout-after-send',
      failureRate: 0.5,
    });
    expect(() =>
      fakeGatewayConfigFromEnv({ FAKE_GATEWAY_FAILURE: 'boom' }),
    ).toThrow(/FAKE_GATEWAY_FAILURE/);
    expect(() =>
      fakeGatewayConfigFromEnv({ FAKE_GATEWAY_APPROVAL_RATE: '2' }),
    ).toThrow(/Taxa inválida/);
  });
});
