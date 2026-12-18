import { Id } from '@tap/kernel/domain';
import { InventoryReservationStatus } from '../model/inventory-reservation-status.enum';
import { InventoryReservation } from '../model/inventory-reservation.aggregate';

export abstract class InventoryReservationRepository {
  abstract save(
    reservation: InventoryReservation,
  ): Promise<{ createdAt: Date }>;
  /**
   * Grava o novo status só se a reserva ainda está em `from` no banco.
   * Devolve `false` quando outra transação já mudou o status: quem perde
   * não move saldo (ADR-014).
   */
  abstract transition(
    reservation: InventoryReservation,
    from: InventoryReservationStatus,
  ): Promise<boolean>;
  abstract findByOrderId(orderId: Id): Promise<InventoryReservation | null>;
}
