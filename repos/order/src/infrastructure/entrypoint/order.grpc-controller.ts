import { Controller, UseFilters } from '@nestjs/common';
import { CommandBus, QueryBus } from '@nestjs/cqrs';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  CreateFichaRequest,
  CreateOrderRequest,
  CreatedOrderResponse,
  GetEventTimelineRequest,
  GetCounterFichaRequest,
  GetEventTimelineResponse,
  FichaResponse,
  GetFichaRequest,
  GetOrderByIdRequest,
  OrderResponse,
  RedeemFichaRequest,
  RedeemFichaResponse,
} from '@tap/contracts/order/v1';
import { CreateFichaCommand } from 'src/application/ficha/commands/create-ficha.handler';
import { RedeemFichaCommand } from 'src/application/ficha/commands/redeem-ficha.handler';
import { CounterFichaQuery } from 'src/application/ficha/queries/counter-ficha.handler';
import { FichaByIdQuery } from 'src/application/ficha/queries/ficha-by-id.handler';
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
import {
  mapFichaViewToProto,
  mapProtoToCreateFichaInput,
  mapRedeemedFichaToProto,
} from './ficha.grpc.mapper';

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

  /** Ficha do checkout (ADR-016); o dono vem do JWT, pelo gateway. */
  @GrpcMethod('OrderService', 'CreateFicha')
  async createFicha(request: CreateFichaRequest): Promise<FichaResponse> {
    const view = await this.commandBus.execute(
      new CreateFichaCommand(mapProtoToCreateFichaInput(request)),
    );
    return mapFichaViewToProto(view);
  }

  @GrpcMethod('OrderService', 'GetFicha')
  async getFicha(request: GetFichaRequest): Promise<FichaResponse> {
    const view = await this.queryBus.execute(
      new FichaByIdQuery(request.id, request.customerId),
    );
    return mapFichaViewToProto(view);
  }

  /** Só o gateway chama, e só para quem tem o claim `operator`. */
  @GrpcMethod('OrderService', 'RedeemFicha')
  async redeemFicha(request: RedeemFichaRequest): Promise<RedeemFichaResponse> {
    const result = await this.commandBus.execute(
      new RedeemFichaCommand(
        request.code,
        request.shopId,
        request.operatorSubject,
      ),
    );
    return mapRedeemedFichaToProto(result);
  }

  /** Consulta do balcão, só leitura; o gateway só chama com o claim `operator`. */
  @GrpcMethod('OrderService', 'GetCounterFicha')
  async getCounterFicha(
    request: GetCounterFichaRequest,
  ): Promise<RedeemFichaResponse> {
    const view = await this.queryBus.execute(
      new CounterFichaQuery(request.code, request.shopId),
    );
    return mapRedeemedFichaToProto(view);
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
