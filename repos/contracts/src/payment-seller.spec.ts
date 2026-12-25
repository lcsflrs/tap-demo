import { describe, expect, test } from 'bun:test';
import { PaymentServiceService } from './payment/v1';

describe('tap.payment.v1 ResolveSeller', () => {
  test('transporta somente o sellerId interno nas duas direções', () => {
    const rpc = PaymentServiceService.resolveSeller;
    const internal = { sellerId: 'ae9c58e1-1437-4f80-b214-18782ffaf527' };
    const extra = {
      ...internal,
      providerSellerId: 'external',
      taxpayerId: 'document',
      providerScope: 'environment',
      status: 'active',
    };
    expect(rpc.path).toBe('/tap.payment.v1.PaymentService/ResolveSeller');
    expect(rpc.requestDeserialize(rpc.requestSerialize(extra))).toEqual(internal);
    expect(rpc.responseDeserialize(rpc.responseSerialize(extra))).toEqual(internal);
  });
});
