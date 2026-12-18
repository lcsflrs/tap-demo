import { Injectable } from '@nestjs/common';
import { Id } from '@tap/kernel/domain';
import { StockItem } from 'src/domain/model/stock-item.aggregate';
import { InventoryReservation } from 'src/domain/model/inventory-reservation.aggregate';
import { StockRepository } from 'src/domain/repositories/stock.repository';

/** Quantidade por produto, em ordem de `productId` (a mesma da trava). */
export function sortedQuantities(
  totals: Map<string, number>,
): [string, number][] {
  return [...totals.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * Move o saldo de uma reserva que acabou de mudar de status (ADR-014).
 * Reserva sem loja (anterior à US-29) não tem saldo a mover.
 */
@Injectable()
export class StockMovements {
  constructor(private readonly stockRepository: StockRepository) {}

  confirm(reservation: InventoryReservation): Promise<void> {
    return this.move(reservation, (stock, quantity) => stock.confirm(quantity));
  }

  release(reservation: InventoryReservation): Promise<void> {
    return this.move(reservation, (stock, quantity) => stock.release(quantity));
  }

  private async move(
    reservation: InventoryReservation,
    apply: (stock: StockItem, quantity: number) => void,
  ): Promise<void> {
    const shopId = reservation.shopId;
    if (shopId === null) return;
    const quantities = sortedQuantities(reservation.quantitiesByProduct());
    const stocks = await this.stockRepository.lockForUpdate(
      shopId,
      quantities.map(([productId]) => new Id(productId)),
    );
    const byProduct = new Map(stocks.map((s) => [s.productId.toJSON(), s]));
    for (const [productId, quantity] of quantities) {
      const stock = byProduct.get(productId);
      if (!stock) {
        throw new Error(
          `Stock row missing for reserved product ${shopId.toJSON()}:${productId}`,
        );
      }
      apply(stock, quantity);
      await this.stockRepository.save(stock);
    }
  }
}
