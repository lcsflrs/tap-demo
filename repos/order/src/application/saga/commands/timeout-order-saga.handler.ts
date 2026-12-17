import { Transactional } from '@nestjs-cls/transactional';
import { NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { DomainEventPublisher } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { SagaStepResult } from '../saga-step-result';

const PRODUCER = 'order-service';

/**
 * Disparado pelo `SagaWatchdogService`, não pelo broker: não passa pelo
 * `ProcessedInboundEvent`. A idempotência vem do agregado, que ignora o pedido
 * cujo passo mudou depois de `expiredBefore` (o corte usado na varredura), e da
 * versão otimista no `update`.
 */
export class TimeoutOrderSagaCommand implements ICommand {
  constructor(
    public readonly orderId: string,
    public readonly correlationId: string | null,
    public readonly expiredBefore: Date,
    public readonly maxReemits: number,
  ) {}
}

@CommandHandler(TimeoutOrderSagaCommand)
export class TimeoutOrderSagaHandler implements ICommandHandler<
  TimeoutOrderSagaCommand,
  SagaStepResult
> {
  constructor(
    private readonly orderRepository: OrderRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
  ) {}

  @Transactional()
  async execute(command: TimeoutOrderSagaCommand): Promise<SagaStepResult> {
    const correlationId = command.correlationId ?? command.orderId;

    const order = await this.orderRepository.findById(new Id(command.orderId));
    if (!order) {
      throw new NotFoundException(`Order ${command.orderId} not found`);
    }

    order.onSagaTimeout(command.expiredBefore, command.maxReemits);
    if (order.getUncommittedEvents().length === 0) {
      return { orderId: command.orderId, correlationId, publishedCount: 0 };
    }

    await this.orderRepository.update(order);
    const { publishedCount } = await this.domainEventPublisher.publishFrom(
      order,
      { producer: PRODUCER, correlationId },
    );

    return { orderId: command.orderId, correlationId, publishedCount };
  }
}
