import { status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import type { OrderServiceClient } from '@tap/contracts/order/v1';
import { GraphQLError } from 'graphql';
import { firstValueFrom, timeout } from 'rxjs';
import { EventLogEntry } from '../../application/event-log/dto/event-log-entry.model';
import {
  CreateFichaInput,
  FichaModel,
  RedeemFichaInput,
  RedeemedFichaModel,
} from '../../application/ficha/dto/ficha.models';
import { CreateOrderInput } from '../../application/order/dto/create-order.input';
import { CreatedOrder } from '../../application/order/dto/created-order.model';
import { OrderModel } from '../../application/order/dto/order.model';
import {
  mapCreateOrderInputToProto,
  mapCreatedOrderFromProto,
  mapEventLogEntryFromProto,
  mapOrderFromProto,
} from './order.grpc.mapper';
import {
  mapFichaFromProto,
  mapRedeemedFichaFromProto,
} from './ficha.grpc.mapper';

const RPC_TIMEOUT_MS = 5_000;

/** Motivos de recusa da ficha que o order manda na mensagem (ADR-016). */
const FICHA_REASONS: Record<string, string> = {
  FICHA_NOT_FOUND: 'Ficha não encontrada',
  FICHA_EXPIRED: 'Ficha expirada',
  FICHA_WRONG_SHOP: 'Ficha de outra loja',
  FICHA_NOT_REDEEMED: 'Ficha ainda não lida',
};
const FICHA_OPS = new Set([
  'createFicha',
  'ficha',
  'redeemFicha',
  'counterFicha',
]);
/** Operações do balcão: os motivos FICHA_* chegam como FAILED_PRECONDITION. */
const COUNTER_OPS = new Set(['redeemFicha', 'counterFicha']);

function fichaError(reason: string): GraphQLError {
  return new GraphQLError(FICHA_REASONS[reason], {
    extensions: { code: reason },
  });
}

@Injectable()
export class OrderClient implements OnModuleInit {
  private readonly logger = new Logger(OrderClient.name);
  private orderService!: OrderServiceClient;

  constructor(@Inject('ORDER_GRPC') private readonly client: ClientGrpc) {}

  onModuleInit(): void {
    this.orderService =
      this.client.getService<OrderServiceClient>('OrderService');
  }

  async createOrder(
    customerId: number,
    input: CreateOrderInput,
  ): Promise<CreatedOrder> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .createOrder(mapCreateOrderInputToProto(customerId, input))
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return mapCreatedOrderFromProto(response);
    } catch (err) {
      throw this.translate(err, 'createOrder');
    }
  }

  async orderById(customerId: number, id: string): Promise<OrderModel> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .getOrderById({ id, customerId })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return mapOrderFromProto(response);
    } catch (err) {
      throw this.translate(err, 'orderById');
    }
  }

  async eventTimeline(
    customerId: number,
    correlationId: string,
  ): Promise<EventLogEntry[]> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .getEventTimeline({ correlationId, customerId })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return (response.entries ?? []).map(mapEventLogEntryFromProto);
    } catch (err) {
      throw this.translate(err, 'eventTimeline');
    }
  }

  /** Ficha do checkout (ADR-016): o dono é o do token. */
  async createFicha(
    customerId: number,
    input: CreateFichaInput,
  ): Promise<FichaModel> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .createFicha({
            customerId,
            shopId: input.shopId,
            installments: input.installments,
            idempotencyKey: input.idempotencyKey,
            items: input.items.map((item) => ({
              productId: item.productId,
              quantity: item.quantity,
            })),
          })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return mapFichaFromProto(response);
    } catch (err) {
      throw this.translate(err, 'createFicha');
    }
  }

  async ficha(customerId: number, id: string): Promise<FichaModel> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .getFicha({ id, customerId })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return mapFichaFromProto(response);
    } catch (err) {
      throw this.translate(err, 'ficha');
    }
  }

  /** Leitura no balcão: só para quem tem o claim `operator` (resolver). */
  async redeemFicha(
    operatorSubject: string,
    input: RedeemFichaInput,
  ): Promise<RedeemedFichaModel> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .redeemFicha({
            code: input.code,
            shopId: input.shopId,
            operatorSubject,
          })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return mapRedeemedFichaFromProto(response);
    } catch (err) {
      throw this.translate(err, 'redeemFicha');
    }
  }

  /** Consulta do balcão, só leitura: só para quem tem o claim `operator`. */
  async counterFicha(input: RedeemFichaInput): Promise<RedeemedFichaModel> {
    try {
      const response = await firstValueFrom(
        this.orderService
          .getCounterFicha({ code: input.code, shopId: input.shopId })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return mapRedeemedFichaFromProto(response);
    } catch (err) {
      throw this.translate(err, 'counterFicha');
    }
  }

  /**
   * Recusas da ficha com `extensions.code` estável, que o webclient usa em
   * vez do texto. `null`: segue a tradução geral.
   */
  private translateFicha(
    code: status,
    message: string,
    op: string,
  ): Error | null {
    if (!FICHA_OPS.has(op)) return null;
    if (code === status.INVALID_ARGUMENT && op !== 'ficha') {
      return new BadRequestException(message);
    }
    // Igual para "não existe" e "não é sua": não ecoa id (como o orderById).
    if (code === status.NOT_FOUND) return fichaError('FICHA_NOT_FOUND');
    if (
      code === status.FAILED_PRECONDITION &&
      COUNTER_OPS.has(op) &&
      Object.prototype.hasOwnProperty.call(FICHA_REASONS, message)
    ) {
      return fichaError(message);
    }
    if (
      code === status.INVALID_ARGUMENT ||
      code === status.FAILED_PRECONDITION
    ) {
      // Não ecoa texto que não é motivo conhecido.
      return new BadGatewayException(`order.${op} rejected the request`);
    }
    return null;
  }

  private translate(err: unknown, op: string): Error {
    const grpcError = this.asGrpcError(err);
    if (grpcError) {
      const { code, message } = grpcError;
      this.logger.warn(
        `order.${op} → upstream gRPC error [${code}]: ${message}`,
      );

      if (code === status.UNAVAILABLE) {
        // Order fora ou dependência dele fora (catálogo, US-22).
        return new ServiceUnavailableException('service unavailable');
      }
      if (code === status.INVALID_ARGUMENT && op === 'createOrder') {
        // Pedido recusado pelo order (produto fora do catálogo etc.): 4xx (US-22).
        return new BadRequestException(message);
      }
      if (code === status.DEADLINE_EXCEEDED) {
        return new GatewayTimeoutException('order service timed out');
      }
      const fichaError = this.translateFicha(code, message, op);
      if (fichaError) return fichaError;
      if (code === status.NOT_FOUND && op === 'orderById') {
        // Igual para "não existe" e "não é seu": não ecoa id nem detalhe (US-21).
        return new NotFoundException('Order not found');
      }
      if (code === status.ALREADY_EXISTS) {
        return new ConflictException(message);
      }
      if (
        code === status.INVALID_ARGUMENT ||
        code === status.NOT_FOUND ||
        code === status.FAILED_PRECONDITION
      ) {
        return new BadGatewayException(message);
      }
      return new InternalServerErrorException(
        `order.${op} failed unexpectedly`,
      );
    }

    if (err instanceof Error) {
      this.logger.error(
        `order.${op} → unexpected error: ${err.message}`,
        err.stack,
      );
    } else {
      this.logger.error(`order.${op} → unknown throwable: ${String(err)}`);
    }
    return new InternalServerErrorException(`order.${op} failed unexpectedly`);
  }

  private asGrpcError(err: unknown): { code: status; message: string } | null {
    if (typeof err !== 'object' || err === null) {
      return null;
    }
    const candidate = err as {
      code?: number;
      message?: string;
      details?: string;
    };
    if (typeof candidate.code !== 'number') {
      return null;
    }
    // `details` é o texto do servidor; `message` do grpc-js vem prefixado
    // com o código ("3 INVALID_ARGUMENT: ...") e não deve chegar ao usuário.
    const message =
      candidate.details || candidate.message || 'Unknown gRPC error';
    return { code: candidate.code, message };
  }
}
