import { afterEach, describe, expect, it, jest } from 'bun:test';
import { Logger } from '@nestjs/common';
import { orderLimits } from './order-lines';

describe('orderLimits (US-22)', () => {
  afterEach(() => jest.restoreAllMocks());

  it('usa os defaults sem env', () => {
    expect(orderLimits({})).toEqual({ maxItems: 50, maxItemQuantity: 99 });
  });

  it('lê valores válidos da env', () => {
    expect(
      orderLimits({ ORDER_MAX_ITEMS: '10', ORDER_MAX_ITEM_QUANTITY: '5' }),
    ).toEqual({ maxItems: 10, maxItemQuantity: 5 });
  });

  it('ORDER_MAX_ITEMS acima do teto do catálogo (200) é limitado a 200 com aviso', () => {
    const warn = jest
      .spyOn(Logger.prototype, 'warn')
      .mockImplementation(() => undefined);
    expect(orderLimits({ ORDER_MAX_ITEMS: '300' }).maxItems).toBe(200);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it.each(['abc', '0', '-2', '1.5'])(
    'valor inválido (%s) avisa e cai no default em vez de sumir com o teto',
    (raw) => {
      const warn = jest
        .spyOn(Logger.prototype, 'warn')
        .mockImplementation(() => undefined);
      expect(
        orderLimits({ ORDER_MAX_ITEM_QUANTITY: raw }).maxItemQuantity,
      ).toBe(99);
      expect(warn).toHaveBeenCalledTimes(1);
    },
  );
});
