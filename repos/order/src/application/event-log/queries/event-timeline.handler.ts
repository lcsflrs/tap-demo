import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { EventLogEntry } from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import { OutboxEventTimeline } from '@tap/kernel/infrastructure';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { OrderReadScope } from '../../@shared/order-read-scope';

export class EventTimelineQuery implements IQuery {
  constructor(
    public readonly correlationId: string,
    public readonly scope: OrderReadScope,
  ) {}
}

@QueryHandler(EventTimelineQuery)
export class EventTimelineHandler implements IQueryHandler<
  EventTimelineQuery,
  EventLogEntry[]
> {
  constructor(
    private readonly timeline: OutboxEventTimeline,
    private readonly orderRepository: OrderRepository,
  ) {}

  /**
   * Com escopo de cliente, devolve o fluxo só se todos os pedidos citados nas
   * entradas forem dele; senão `[]`, igual a um correlationId inexistente.
   */
  async execute(query: EventTimelineQuery): Promise<EventLogEntry[]> {
    const entries = await this.timeline.byCorrelationId(query.correlationId);
    if (query.scope.kind === 'any') return entries;

    const orderIds = [
      ...new Set(
        entries.map((e) => e.orderId).filter((id): id is string => !!id),
      ),
    ];
    if (orderIds.length === 0) return [];
    const owners = await this.orderRepository.findCustomerIds(
      orderIds.map((id) => new Id(id)),
    );
    const customerId = String(query.scope.customerId);
    const allOwned = orderIds.every((id) => owners.get(id) === customerId);
    return allOwned ? entries : [];
  }
}
