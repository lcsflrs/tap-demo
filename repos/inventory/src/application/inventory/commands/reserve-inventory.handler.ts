import { Transactional } from '@nestjs-cls/transactional';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { ORDER_INVENTORY_RESERVATION_REQUESTED_ROUTING_KEY } from 'src/domain/events/routing-keys';
import { ProcessedInboundEventRepository } from '@tap/kernel/domain';
import { InventoryReservationItem } from 'src/domain/model/inventory-reservation-item.entity';
import { InventoryReservation } from 'src/domain/model/inventory-reservation.aggregate';
import { InventoryReservationRepository } from 'src/domain/repositories/inventory-reservation.repository';
import { StockRepository } from 'src/domain/repositories/stock.repository';
import { DomainEventPublisher } from '@tap/kernel/application';
import { ReservationFailureSimulator } from '../reservation-failure-simulator';
import { sortedQuantities } from '../stock-movements';

const PRODUCER = 'inventory-service';

export type ReserveInventoryItem = {
  productId: string;
  productName: string;
  quantity: number;
};

export interface ReserveInventoryResult {
  reservationId: string;
  status: string;
  correlationId: string;
}

/**
 * Comando emitido pelo consumer de `order.inventory-reservation-requested`.
 * Reserva os itens contra o saldo da loja, tudo ou nada (ADR-014), e emite
 * `inventory.reserved` ou `inventory.failed` via outbox.
 */
export class ReserveInventoryCommand implements ICommand {
  constructor(
    public readonly orderId: string,
    public readonly shopId: number,
    public readonly items: ReserveInventoryItem[],
    public readonly correlationId: string,
    public readonly causationId?: string,
    public readonly inboundEventId?: string,
  ) {}
}

@CommandHandler(ReserveInventoryCommand)
export class ReserveInventoryHandler implements ICommandHandler<
  ReserveInventoryCommand,
  ReserveInventoryResult
> {
  constructor(
    private readonly reservationRepository: InventoryReservationRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
    private readonly processedInbound: ProcessedInboundEventRepository,
    private readonly stockRepository: StockRepository,
    private readonly failureSimulator: ReservationFailureSimulator,
  ) {}

  @Transactional()
  async execute(
    command: ReserveInventoryCommand,
  ): Promise<ReserveInventoryResult> {
    if (command.inboundEventId) {
      const isNew = await this.processedInbound.tryMarkProcessed(
        command.inboundEventId,
        ORDER_INVENTORY_RESERVATION_REQUESTED_ROUTING_KEY,
      );
      if (!isNew) {
        const existing = await this.reservationRepository.findByOrderId(
          new Id(command.orderId),
        );
        return {
          reservationId: existing?.id.toJSON() ?? '',
          status: existing?.status ?? 'RESERVED',
          correlationId: command.correlationId,
        };
      }
    }

    const orderId = new Id(command.orderId);
    const existing = await this.reservationRepository.findByOrderId(orderId);
    if (existing) {
      return {
        reservationId: existing.id.toJSON(),
        status: existing.status,
        correlationId: command.correlationId,
      };
    }

    const reservationId = Id.generate();
    const items = command.items.map((row) =>
      InventoryReservationItem.create(
        reservationId,
        new Id(row.productId),
        row.productName,
        row.quantity,
      ),
    );

    const reservation = await this.reserveAgainstStock(
      reservationId,
      orderId,
      new Id(String(command.shopId)),
      command.items,
      items,
    );

    await this.reservationRepository.save(reservation);

    const { correlationId } = await this.domainEventPublisher.publishFrom(
      reservation,
      {
        producer: PRODUCER,
        correlationId: command.correlationId,
        causationId: command.causationId,
      },
    );

    return {
      reservationId: reservationId.toJSON(),
      status: reservation.status,
      correlationId,
    };
  }

  /**
   * Trava as linhas de estoque em ordem de `productId` e reserva tudo, ou
   * nada se algum produto não tem saldo (produto sem linha conta como zero).
   */
  private async reserveAgainstStock(
    reservationId: Id,
    orderId: Id,
    shopId: Id,
    rows: ReserveInventoryItem[],
    items: InventoryReservationItem[],
  ): Promise<InventoryReservation> {
    if (this.failureSimulator.shouldFail()) {
      return InventoryReservation.fail(
        reservationId,
        orderId,
        items,
        'Inventory unavailable (simulated)',
        { code: 'SIMULATED' },
        shopId,
      );
    }

    const totals = new Map<string, number>();
    for (const row of rows) {
      totals.set(
        row.productId,
        (totals.get(row.productId) ?? 0) + row.quantity,
      );
    }
    const quantities = sortedQuantities(totals);
    const stocks = await this.stockRepository.lockForUpdate(
      shopId,
      quantities.map(([productId]) => new Id(productId)),
    );
    const byProduct = new Map(stocks.map((s) => [s.productId.toJSON(), s]));

    for (const [productId, requested] of quantities) {
      const stock = byProduct.get(productId);
      if (!stock || !stock.canReserve(requested)) {
        const name =
          rows.find((r) => r.productId === productId)?.productName ?? productId;
        // O saldo vai só nos campos estruturados: o `reason` chega ao cliente.
        return InventoryReservation.fail(
          reservationId,
          orderId,
          items,
          `Out of stock: ${name}`,
          {
            code: 'OUT_OF_STOCK',
            productId,
            requested,
            available: stock?.available ?? 0,
          },
          shopId,
        );
      }
    }

    for (const [productId, requested] of quantities) {
      const stock = byProduct.get(productId)!;
      stock.reserve(requested);
      await this.stockRepository.save(stock);
    }
    return InventoryReservation.reserve(reservationId, orderId, items, shopId);
  }
}
