/**
 * Falha sorteada de reserva, só para demo (`INVENTORY_SIMULATE_FAILURE_RATE`,
 * ADR-014). Com taxa 0, nenhuma reserva falha sem causa de estoque.
 */
export abstract class ReservationFailureSimulator {
  abstract shouldFail(): boolean;
}
