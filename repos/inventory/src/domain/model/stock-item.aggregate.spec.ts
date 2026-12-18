import { describe, expect, it } from 'bun:test';
import { Id } from '@tap/kernel/domain';
import type { StockAdjustedEvent } from '../events/stock-adjusted.event';
import { INVENTORY_STOCK_ADJUSTED_ROUTING_KEY } from '../events/routing-keys';
import {
  MAX_ADJUST_DELTA,
  MAX_ON_HAND,
  StockItem,
  StockRuleViolation,
} from './stock-item.aggregate';

function stock(onHand: number, reserved = 0): StockItem {
  return new StockItem(new Id('1'), new Id('p-1'), onHand, reserved, 3);
}

describe('StockItem', () => {
  it('available = onHand - reserved e id "<loja>:<produto>"', () => {
    const item = stock(10, 4);
    expect(item.available).toBe(6);
    expect(item.id.toJSON()).toBe('1:p-1');
    expect(item.version).toBe(3);
  });

  it('reserva dentro do disponível e recusa acima dele', () => {
    const item = stock(5, 3);
    expect(item.canReserve(2)).toBe(true);
    expect(item.canReserve(3)).toBe(false);
    item.reserve(2);
    expect(item.reserved).toBe(5);
    expect(item.available).toBe(0);
    expect(() => item.reserve(1)).toThrow(StockRuleViolation);
  });

  it('quantidade não inteira ou não positiva é recusada', () => {
    const item = stock(5);
    for (const q of [0, -1, 1.5, Number.NaN]) {
      expect(() => item.canReserve(q)).toThrow(StockRuleViolation);
    }
  });

  it('confirm baixa onHand e reserved; release devolve só reserved', () => {
    const item = stock(10, 4);
    item.confirm(3);
    expect([item.onHand, item.reserved]).toEqual([7, 1]);
    item.release(1);
    expect([item.onHand, item.reserved, item.available]).toEqual([7, 0, 7]);
  });

  it('confirm ou release acima do reservado é violação', () => {
    const item = stock(10, 2);
    expect(() => item.confirm(3)).toThrow(StockRuleViolation);
    expect(() => item.release(3)).toThrow(StockRuleViolation);
    expect([item.onHand, item.reserved]).toEqual([10, 2]);
  });

  it('adjust soma ao onHand e emite inventory.stock-adjusted', () => {
    const item = StockItem.empty(new Id('2'), new Id('p-9'));
    item.adjust(50, 'entrada', 'admin-token');
    const events = item.getUncommittedEvents() as StockAdjustedEvent[];
    expect(item.onHand).toBe(50);
    expect(events).toHaveLength(1);
    expect(events[0].eventType).toBe(INVENTORY_STOCK_ADJUSTED_ROUTING_KEY);
    expect(events[0].aggregateType).toBe('StockItem');
    expect(events[0].aggregateId).toBe('2:p-9');
    expect(events[0].toPayload()).toMatchObject({
      shopId: 2,
      productId: 'p-9',
      delta: 50,
      onHand: 50,
      reserved: 0,
      reason: 'entrada',
      adjustedBy: 'admin-token',
    });
  });

  it('adjust recusa delta zero, fracionário ou acima do teto', () => {
    const item = stock(10);
    for (const d of [0, 1.5, MAX_ADJUST_DELTA + 1, -(MAX_ADJUST_DELTA + 1)]) {
      expect(() => item.adjust(d, 'x', 'a')).toThrow(StockRuleViolation);
    }
    expect(item.getUncommittedEvents()).toHaveLength(0);
  });

  it('adjust não deixa onHand abaixo do reservado nem acima do INTEGER', () => {
    const item = stock(10, 6);
    expect(() => item.adjust(-5, 'x', 'a')).toThrow(StockRuleViolation);
    item.adjust(-4, 'quebra', 'a');
    expect(item.onHand).toBe(6);
    const full = stock(MAX_ON_HAND - 1);
    expect(() => full.adjust(2, 'x', 'a')).toThrow(StockRuleViolation);
  });
});
