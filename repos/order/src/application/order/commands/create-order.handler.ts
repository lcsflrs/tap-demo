import { Transactional } from '@nestjs-cls/transactional';
import { BadRequestException, ConflictException } from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { createHash } from 'node:crypto';
import { newCorrelationId } from '@tap/kernel/application';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { OrderStatus } from 'src/domain/model/order-status.enum';
import { DomainEventPublisher } from '@tap/kernel/application';
import { CreateOrderInput } from '../dto/create-order.input';
import {
  buildOrderFromCreateInput,
  validateCreateOrderInput,
} from '../factories/create-order.factory';
import {
  normalizeOrderLines,
  orderLimits,
  priceOrderLines,
} from '../order-lines';
import type { OrderLimits, OrderLine, PricedOrderLine } from '../order-lines';
import { ProductCatalog } from '../ports/product-catalog';

const PRODUCER = 'order-service';
const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const PRISMA_UNIQUE_VIOLATION = 'P2002';

export interface CreatedOrderResult {
  id: string;
  status: OrderStatus;
  totalInCents: number;
  correlationId: string;
}

export class CreateOrderCommand implements ICommand {
  constructor(public readonly payload: CreateOrderInput) {}
}

/**
 * Cria o pedido e publica `order.created`.
 *
 * Idempotência: com `idempotencyKey`, repetir a chamada (toque duplo, retry de
 * rede do POS) devolve o pedido já criado, com o mesmo `correlationId`, em vez
 * de criar outro. A mesma chave com outro carrinho é rejeitada com 409.
 */
@CommandHandler(CreateOrderCommand)
export class CreateOrderHandler implements ICommandHandler<
  CreateOrderCommand,
  CreatedOrderResult
> {
  private readonly limits: OrderLimits = orderLimits();

  constructor(
    private readonly orderRepository: OrderRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
    private readonly catalog: ProductCatalog,
  ) {}

  async execute(command: CreateOrderCommand): Promise<CreatedOrderResult> {
    const input = command.payload;
    // Tudo que não depende do catálogo é validado antes de consultá-lo.
    validateCreateOrderInput(input);
    const lines = normalizeOrderLines(input.items, this.limits);
    const idempotencyKey = normalizeIdempotencyKey(input.idempotencyKey);
    if (!idempotencyKey) {
      return this.priceAndCreate(input, lines, undefined, undefined);
    }

    const requestHash = hashCreateOrderRequest(input, lines);
    const customerId = String(input.customerId);

    const replay = await this.findReplay(
      customerId,
      idempotencyKey,
      requestHash,
    );
    if (replay) return replay;

    try {
      return await this.priceAndCreate(
        input,
        lines,
        idempotencyKey,
        requestHash,
      );
    } catch (err) {
      // Corrida: outra requisição com a mesma chave gravou primeiro. A nossa
      // transação já foi desfeita; devolvemos o pedido vencedor.
      if (isUniqueViolation(err)) {
        const winner = await this.findReplay(
          customerId,
          idempotencyKey,
          requestHash,
        );
        if (winner) return winner;
      }
      throw err;
    }
  }

  /**
   * Preço e nome vêm do catálogo do inventory (ADR-011), lidos fora da
   * transação para não segurar conexão durante o gRPC.
   */
  private async priceAndCreate(
    input: CreateOrderInput,
    lines: OrderLine[],
    idempotencyKey: string | undefined,
    requestHash: string | undefined,
  ): Promise<CreatedOrderResult> {
    const offers = await this.catalog.offersFor(
      input.shopId,
      lines.map((line) => line.productId),
    );
    const priced = priceOrderLines(input.shopId, lines, offers);
    return this.create(input, priced, idempotencyKey, requestHash);
  }

  @Transactional()
  private async create(
    input: CreateOrderInput,
    lines: PricedOrderLine[],
    idempotencyKey: string | undefined,
    requestHash: string | undefined,
  ): Promise<CreatedOrderResult> {
    const order = buildOrderFromCreateInput(input, lines);
    const correlationId = newCorrelationId();
    await this.orderRepository.save(order, {
      correlationId,
      idempotencyKey,
      requestHash,
    });

    await this.domainEventPublisher.publishFrom(order, {
      producer: PRODUCER,
      correlationId,
    });

    const snapshot = order.toJSON();
    return {
      id: snapshot.id,
      status: snapshot.status as OrderStatus,
      totalInCents: snapshot.totalInCents,
      correlationId,
    };
  }

  private async findReplay(
    customerId: string,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<CreatedOrderResult | null> {
    const existing = await this.orderRepository.findByIdempotencyKey(
      customerId,
      idempotencyKey,
    );
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw new ConflictException(
        'idempotencyKey already used for a different order',
      );
    }
    const snapshot = existing.order.toJSON();
    return {
      id: snapshot.id,
      status: snapshot.status as OrderStatus,
      totalInCents: snapshot.totalInCents,
      correlationId: existing.correlationId ?? '',
    };
  }
}

function normalizeIdempotencyKey(
  raw: string | null | undefined,
): string | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (!IDEMPOTENCY_KEY_PATTERN.test(raw)) {
    throw new BadRequestException(
      'idempotencyKey must be 8-128 chars of letters, digits, "_" or "-"',
    );
  }
  return raw;
}

/**
 * Hash estável do conteúdo que define o pedido (sem a própria chave). `v2`:
 * sem preço nem nome, que agora vêm do catálogo (US-22); só produto e
 * quantidade de cada linha já normalizada.
 */
export function hashCreateOrderRequest(
  input: CreateOrderInput,
  lines: OrderLine[],
  payment: { paymentMethod: string; cardId: string | null } | null = null,
): string {
  const canonical = JSON.stringify({
    customerId: input.customerId,
    shopId: input.shopId,
    installments: input.installments,
    // Ordenado: o mesmo carrinho em outra ordem é o mesmo pedido.
    items: lines
      .map((line) => [line.productId, line.quantity] as const)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    // Só quando há método (ADR-017): sem ele o hash continua o v2 de antes.
    ...(payment ? { payment: [payment.paymentMethod, payment.cardId] } : {}),
  });
  return `v2:${createHash('sha256').update(canonical).digest('hex')}`;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === PRISMA_UNIQUE_VIOLATION
  );
}
