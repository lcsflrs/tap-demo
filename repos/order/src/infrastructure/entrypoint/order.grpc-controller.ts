import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  CreateOrderRequest,
  CreatedOrderResponse,
  GetEventTimelineRequest,
  GetEventTimelineResponse,
  GetOrderByIdRequest,
  OrderResponse,
} from '@tap/contracts/order/v1';
import { EventTimelineQuery } from 'src/application/event-log/queries/event-timeline.handler';
import { CreateOrderCommand } from 'src/application/order/commands/create-order.handler';
import { OrderByIdQuery } from 'src/application/order/queries/order-by-id.handler';
import { NotFoundException } from '@nestjs/common';
import type { OrderReadScope } from 'src/application/@shared/order-read-scope';
import { GrpcExceptionFilter } from '../filters/grpc-exception.filter';
import {
  mapCreatedOrderToProto,
  mapEventTimelineToProto,
  mapOrderModelToProto,
  mapProtoToCreateOrderInput,
} from './order.grpc.mapper';

@Controller()
@UseFilters(GrpcExceptionFilter)
export class OrderGrpcController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @GrpcMethod('OrderService', 'CreateOrder')
  async createOrder(
    request: CreateOrderRequest,
  ): Promise<CreatedOrderResponse> {
    const input = mapProtoToCreateOrderInput(request);
    const result = await this.commandBus.execute(new CreateOrderCommand(input));
    return mapCreatedOrderToProto(result);
  }

  @GrpcMethod('OrderService', 'GetOrderById')
  async getOrderById(request: GetOrderByIdRequest): Promise<OrderResponse> {
    const scope = customerScope(request.customerId);
    if (!scope) throw new NotFoundException(`Order ${request.id} not found`);
    const order = await this.queryBus.execute(
      new OrderByIdQuery(request.id, scope),
    );
    return mapOrderModelToProto(order);
  }

  @GrpcMethod('OrderService', 'GetEventTimeline')
  async getEventTimeline(
    request: GetEventTimelineRequest,
  ): Promise<GetEventTimelineResponse> {
    const scope = customerScope(request.customerId);
    if (!scope) return mapEventTimelineToProto([]);
    const entries = await this.queryBus.execute(
      new EventTimelineQuery(request.correlationId, scope),
    );
    return mapEventTimelineToProto(entries);
  }
}

/**
 * O gRPC só lê com dono: `customer_id` ausente (caller antigo, grpcurl), zero
 * ou negativo nega, em vez de cair na leitura sem dono do GraphQL de debug.
 */
function customerScope(customerId: number | undefined): OrderReadScope | null {
  return Number.isInteger(customerId) && customerId > 0
    ? { kind: 'customer', customerId }
    : null;
}
