import { Transactional } from '@nestjs-cls/transactional';
import { NotFoundException } from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { ORDER_CREATED_ROUTING_KEY } from 'src/domain/events/routing-keys';
import { ProcessedInboundEventRepository } from '@tap/kernel/domain';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { DomainEventPublisher } from '@tap/kernel/application';
import { skipDuplicateInbound } from '../inbound-dedupe';
import { SagaStepResult } from '../saga-step-result';
import { SagaTransitionMonitor } from '../saga-transition-monitor';

const PRODUCER = 'order-service';

export class StartOrderSagaCommand implements ICommand {
  constructor(
    public readonly orderId: string,
    public readonly correlationId: string,
    public readonly causationId?: string,
    public readonly inboundEventId?: string,
  ) {}
}

@CommandHandler(StartOrderSagaCommand)
export class StartOrderSagaHandler implements ICommandHandler<
  StartOrderSagaCommand,
  SagaStepResult
> {
  constructor(
    private readonly orderRepository: OrderRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
    private readonly processedInbound: ProcessedInboundEventRepository,
    private readonly transitions: SagaTransitionMonitor,
  ) {}

  @Transactional()
  async execute(command: StartOrderSagaCommand): Promise<SagaStepResult> {
    const duplicate = await skipDuplicateInbound(
      this.processedInbound,
      command.orderId,
      command.correlationId,
      command.inboundEventId,
      ORDER_CREATED_ROUTING_KEY,
    );
    if (duplicate) return duplicate;

    const order = await this.orderRepository.findById(new Id(command.orderId));
    if (!order) {
      throw new NotFoundException(`Order ${command.orderId} not found`);
    }

    const transition = order.requestInventoryReservation();
    if (!transition.applied) {
      this.transitions.ignored(transition, {
        eventType: ORDER_CREATED_ROUTING_KEY,
        orderId: command.orderId,
        correlationId: command.correlationId,
        eventId: command.inboundEventId,
      });
      return {
        orderId: command.orderId,
        correlationId: command.correlationId,
        publishedCount: 0,
      };
    }
    await this.orderRepository.update(order);

    const { correlationId, publishedCount } =
      await this.domainEventPublisher.publishFrom(order, {
        producer: PRODUCER,
        correlationId: command.correlationId,
        causationId: command.causationId,
      });

    return { orderId: command.orderId, correlationId, publishedCount };
  }
}
