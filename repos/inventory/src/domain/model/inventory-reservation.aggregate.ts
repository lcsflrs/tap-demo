import { AggregateRoot } from '@tap/kernel/domain';
import { Id } from '@tap/kernel/domain';
import { ToJSON } from '@tap/kernel/domain';
import { DomainEvent } from '@tap/kernel/domain';
import { InventoryConfirmedEvent } from '../events/inventory-confirmed.event';
import { InventoryFailedEvent } from '../events/inventory-failed.event';
import { InventoryReleasedEvent } from '../events/inventory-released.event';
import { InventoryReservedEvent } from '../events/inventory-reserved.event';
import { InventoryReservationItem } from './inventory-reservation-item.entity';
import { InventoryReservationStatus } from './inventory-reservation-status.enum';
import type { ReservationFailure } from './reservation-failure';

export class InventoryReservation extends AggregateRoot {
  constructor(
    id: Id,
    private readonly _orderId: Id,
    private readonly _items: InventoryReservationItem[],
    private _status: InventoryReservationStatus,
    private _failureReason: string | null,
    /** Nulo nas reservas anteriores à US-29: não movem saldo. */
    private readonly _shopId: Id | null = null,
  ) {
    super(id);
  }

  static reserve(
    id: Id,
    orderId: Id,
    items: InventoryReservationItem[],
    shopId: Id | null = null,
  ): InventoryReservation {
    if (items.length === 0) {
      throw new Error('Reservation items cannot be empty');
    }
    const reservation = new InventoryReservation(
      id,
      orderId,
      items,
      InventoryReservationStatus.RESERVED,
      null,
      shopId,
    );
    reservation.apply(new InventoryReservedEvent(id, orderId, items));
    return reservation;
  }

  static fail(
    id: Id,
    orderId: Id,
    items: InventoryReservationItem[],
    reason: string,
    failure?: ReservationFailure,
    shopId: Id | null = null,
  ): InventoryReservation {
    const reservation = new InventoryReservation(
      id,
      orderId,
      items,
      InventoryReservationStatus.FAILED,
      reason,
      shopId,
    );
    reservation.apply(new InventoryFailedEvent(id, orderId, reason, failure));
    return reservation;
  }

  static fromJSON(json: ToJSON<InventoryReservation>): InventoryReservation {
    return new InventoryReservation(
      new Id(json.id),
      new Id(json.orderId),
      json.items.map((i) => InventoryReservationItem.fromJSON(i)),
      InventoryReservationStatus[
        json.status as keyof typeof InventoryReservationStatus
      ],
      json.failureReason,
      json.shopId === null || json.shopId === undefined
        ? null
        : new Id(String(json.shopId)),
    );
  }

  /** Devolve `true` se houve transição (e evento); `false` se já estava confirmada. */
  confirm(): boolean {
    if (this._status === InventoryReservationStatus.CONFIRMED) return false;
    if (this._status !== InventoryReservationStatus.RESERVED) {
      throw new Error(`Cannot confirm reservation with status ${this._status}`);
    }
    this._status = InventoryReservationStatus.CONFIRMED;
    this.apply(new InventoryConfirmedEvent(this.id, this._orderId));
    return true;
  }

  /** Devolve `true` se houve transição (e evento); `false` se já estava liberada. */
  release(reason?: string): boolean {
    if (this._status === InventoryReservationStatus.RELEASED) return false;
    if (this._status !== InventoryReservationStatus.RESERVED) {
      throw new Error(`Cannot release reservation with status ${this._status}`);
    }
    this._status = InventoryReservationStatus.RELEASED;
    this.apply(new InventoryReleasedEvent(this.id, this._orderId, reason));
    return true;
  }

  pullDomainEvents(): DomainEvent[] {
    const events = [...this.getUncommittedEvents()] as DomainEvent[];
    this.commit();
    return events;
  }

  get status(): InventoryReservationStatus {
    return this._status;
  }

  get orderId(): Id {
    return this._orderId;
  }

  get shopId(): Id | null {
    return this._shopId;
  }

  /** Quantidade por produto (o mesmo produto pode vir em mais de uma linha). */
  quantitiesByProduct(): Map<string, number> {
    const totals = new Map<string, number>();
    for (const item of this._items) {
      const json = item.toJSON();
      totals.set(
        json.productId,
        (totals.get(json.productId) ?? 0) + json.quantity,
      );
    }
    return totals;
  }

  toJSON() {
    return {
      id: this.id.toJSON(),
      orderId: this._orderId.toJSON(),
      items: this._items.map((i) => i.toJSON()),
      status: this._status,
      failureReason: this._failureReason,
      // Número na fronteira: a coluna é INTEGER.
      shopId: this._shopId === null ? null : Number(this._shopId.toJSON()),
    };
  }
}
