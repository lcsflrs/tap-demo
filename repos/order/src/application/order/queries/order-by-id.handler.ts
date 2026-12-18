import { NotFoundException } from '@nestjs/common';
import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { OrderModel } from '../dto/order.model';
import { canRead, OrderReadScope } from '../../@shared/order-read-scope';

export class OrderByIdQuery implements IQuery {
  constructor(
    public readonly id: string,
    public readonly scope: OrderReadScope,
  ) {}
}

@QueryHandler(OrderByIdQuery)
export class OrderByIdHandler implements IQueryHandler<
  OrderByIdQuery,
  OrderModel
> {
  constructor(private readonly orderRepository: OrderRepository) {}

  async execute(query: OrderByIdQuery): Promise<OrderModel> {
    const order = await this.orderRepository.findById(new Id(query.id));
    const json = order?.toJSON();
    // Pedido alheio responde igual ao inexistente: não dá para enumerar ids.
    if (!json || !canRead(query.scope, json.customerId)) {
      throw new NotFoundException(`Order ${query.id} not found`);
    }
    return {
      id: json.id,
      status: json.status,
      totalInCents: json.totalInCents,
      installments: json.installments,
      failureReason: json.failureReason,
      failurePhase: json.failurePhase,
    };
  }
}
