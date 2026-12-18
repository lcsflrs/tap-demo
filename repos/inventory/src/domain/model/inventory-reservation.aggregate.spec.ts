import { describe, it, expect } from 'bun:test';
import { Id } from '@tap/kernel/domain';
import type { InventoryFailedEvent } from '../events/inventory-failed.event';
import { INVENTORY_CONFIRMED_ROUTING_KEY } from '../events/routing-keys';
import { InventoryReservationItem } from './inventory-reservation-item.entity';
import { InventoryReservationStatus } from './inventory-reservation-status.enum';
import { InventoryReservation } from './inventory-reservation.aggregate';

const ORDER_ID = 'order-1';
const RESERVATION_ID = Id.generate();

function makeItems(): InventoryReservationItem[] {
  return [
    InventoryReservationItem.create(
      RESERVATION_ID,
      new Id('product-1'),
      'Produto',
      2,
    ),
  ];
}

function reserved(): InventoryReservation {
  const r = InventoryReservation.reserve(
    RESERVATION_ID,
    new Id(ORDER_ID),
    makeItems(),
  );
  r.pullDomainEvents();
  return r;
}

describe('InventoryReservation aggregate — two-phase', () => {
  it('confirm em RESERVED emite inventory.confirmed', () => {
    const reservation = reserved();
    reservation.confirm();
    const events = reservation.pullDomainEvents();

    expect(reservation.status).toBe(InventoryReservationStatus.CONFIRMED);
    expect(events.map((e) => e.eventType)).toEqual([
      INVENTORY_CONFIRMED_ROUTING_KEY,
    ]);
  });

  it('confirm é idempotente quando já CONFIRMED', () => {
    const reservation = reserved();
    reservation.confirm();
    reservation.pullDomainEvents();
    reservation.confirm();

    expect(reservation.pullDomainEvents()).toHaveLength(0);
  });

  it('release em RESERVED emite inventory.released', () => {
    const reservation = reserved();
    reservation.release('compensation');
    const events = reservation.pullDomainEvents();

    expect(reservation.status).toBe(InventoryReservationStatus.RELEASED);
    expect(events[0].eventType).toBe('inventory.released');
  });

  it('release é idempotente quando já RELEASED', () => {
    const reservation = reserved();
    reservation.release();
    reservation.pullDomainEvents();
    reservation.release();

    expect(reservation.pullDomainEvents()).toHaveLength(0);
  });

  it('confirm em FAILED lança erro', () => {
    const failed = InventoryReservation.fail(
      RESERVATION_ID,
      new Id(ORDER_ID),
      makeItems(),
      'no stock',
    );
    failed.pullDomainEvents();

    expect(() => failed.confirm()).toThrow(/Cannot confirm/);
  });
});

describe('InventoryReservation — estoque real (US-29)', () => {
  it('confirm e release dizem se houve transição', () => {
    const a = reserved();
    expect(a.confirm()).toBe(true);
    expect(a.confirm()).toBe(false);
    const b = reserved();
    expect(b.release('x')).toBe(true);
    expect(b.release('x')).toBe(false);
  });

  it('soma a quantidade por produto e guarda a loja', () => {
    const id = Id.generate();
    const items = [
      InventoryReservationItem.create(id, new Id('p-2'), 'B', 1),
      InventoryReservationItem.create(id, new Id('p-1'), 'A', 2),
      InventoryReservationItem.create(id, new Id('p-2'), 'B', 3),
    ];
    const r = InventoryReservation.reserve(
      id,
      new Id('o-9'),
      items,
      new Id('7'),
    );
    expect(r.shopId?.toJSON()).toBe('7');
    expect(r.toJSON().shopId).toBe(7);
    expect([...r.quantitiesByProduct()]).toEqual([
      ['p-2', 4],
      ['p-1', 2],
    ]);
    expect(InventoryReservation.fromJSON(r.toJSON()).shopId?.toJSON()).toBe(
      '7',
    );
  });

  it('reserva antiga sem shopId volta como null', () => {
    const json = { ...reserved().toJSON(), shopId: undefined };
    expect(InventoryReservation.fromJSON(json as never).shopId).toBeNull();
  });

  it('falha leva o motivo estruturado em inventory.failed', () => {
    const r = InventoryReservation.fail(
      RESERVATION_ID,
      new Id(ORDER_ID),
      makeItems(),
      'Out of stock: Produto',
      {
        code: 'OUT_OF_STOCK',
        productId: 'product-1',
        requested: 2,
        available: 1,
      },
      new Id('1'),
    );
    const [event] = r.pullDomainEvents() as InventoryFailedEvent[];
    expect(event.toPayload()).toMatchObject({
      reason: 'Out of stock: Produto',
      code: 'OUT_OF_STOCK',
      productId: 'product-1',
      requested: 2,
      available: 1,
    });
  });

  it('falha sem detalhes mantém o payload antigo', () => {
    const r = InventoryReservation.fail(
      RESERVATION_ID,
      new Id(ORDER_ID),
      makeItems(),
      'motivo',
    );
    const [event] = r.pullDomainEvents() as InventoryFailedEvent[];
    expect(Object.keys(event.toPayload()).sort()).toEqual([
      'failedAt',
      'orderId',
      'reason',
      'reservationId',
    ]);
  });
});
