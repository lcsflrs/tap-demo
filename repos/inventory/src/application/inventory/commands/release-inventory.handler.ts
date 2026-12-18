import { Transactional } from '@nestjs-cls/transactional';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { ORDER_INVENTORY_RELEASE_REQUESTED_ROUTING_KEY } from 'src/domain/events/routing-keys';
import { ProcessedInboundEventRepository } from '@tap/kernel/domain';
import { InventoryReservationStatus } from 'src/domain/model/inventory-reservation-status.enum';
import { InventoryReservationRepository } from 'src/domain/repositories/inventory-reservation.repository';
import { DomainEventPublisher } from '@tap/kernel/application';
import { StockMovements } from '../stock-movements';

const PRODUCER = 'inventory-service';

export interface ReleaseInventoryResult {
  reservationId: string;
  correlationId: string;
}

export class ReleaseInventoryCommand implements ICommand {
  constructor(
    public readonly orderId: string,
    public readonly correlationId: string,
    public readonly causationId?: string,
    public readonly inboundEventId?: string,
  ) {}
}

@CommandHandler(ReleaseInventoryCommand)
export class ReleaseInventoryHandler implements ICommandHandler<
  ReleaseInventoryCommand,
  ReleaseInventoryResult
> {
  constructor(
    private readonly reservationRepository: InventoryReservationRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
    private readonly processedInbound: ProcessedInboundEventRepository,
    private readonly stockMovements: StockMovements,
  ) {}

  @Transactional()
  async execute(
    command: ReleaseInventoryCommand,
  ): Promise<ReleaseInventoryResult> {
    if (command.inboundEventId) {
      const isNew = await this.processedInbound.tryMarkProcessed(
        command.inboundEventId,
        ORDER_INVENTORY_RELEASE_REQUESTED_ROUTING_KEY,
      );
      if (!isNew) {
        const existing = await this.reservationRepository.findByOrderId(
          new Id(command.orderId),
        );
        return {
          reservationId: existing?.id.toJSON() ?? '',
          correlationId: command.correlationId,
        };
      }
    }

    const reservation = await this.reservationRepository.findByOrderId(
      new Id(command.orderId),
    );
    if (!reservation) {
      throw new NotFoundException(
        `Reservation not found for order ${command.orderId}`,
      );
    }

    // Só quem faz a transição no banco move o saldo (ADR-014): repetição,
    // reemissão do watchdog e release concorrente não movem de novo.
    if (reservation.release('Payment failed — inventory released')) {
      const won = await this.reservationRepository.transition(
        reservation,
        InventoryReservationStatus.RESERVED,
      );
      if (!won) {
        // Outra transação mudou o status: a mensagem volta e relê o estado.
        throw new ConflictException(
          `Reservation for order ${command.orderId} changed concurrently`,
        );
      }
      await this.stockMovements.release(reservation);
    }

    const { correlationId } = await this.domainEventPublisher.publishFrom(
      reservation,
      {
        producer: PRODUCER,
        correlationId: command.correlationId,
        causationId: command.causationId,
      },
    );

    return { reservationId: reservation.id.toJSON(), correlationId };
  }
}
