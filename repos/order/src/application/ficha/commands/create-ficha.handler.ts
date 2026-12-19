import { Transactional } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  ConflictException,
  Inject,
  Optional,
} from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { randomUUID } from 'node:crypto';
import { Cents, Id } from '@tap/kernel/domain';
import { Ficha } from 'src/domain/model/ficha.aggregate';
import { PaymentChoice, PaymentMethod } from 'src/domain/model/payment-choice';
import { FichaRepository } from 'src/domain/repositories/ficha.repository';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { hashCreateOrderRequest } from '../../order/commands/create-order.handler';
import { CreateOrderInput } from '../../order/dto/create-order.input';
import { validateCreateOrderInput } from '../../order/factories/create-order.factory';
import {
  normalizeOrderLines,
  orderLimits,
  priceOrderLines,
} from '../../order/order-lines';
import type { OrderLimits, PricedOrderLine } from '../../order/order-lines';
import { ProductCatalog } from '../../order/ports/product-catalog';
import { generateFichaCode } from '../ficha-code';
import { fichaTtlMs } from '../ficha-ttl';
import { FichaView, fichaViewWithOrder, toFichaView } from '../ficha-view';

/** Token para trocar o gerador do código nos testes. */
export const FICHA_CODE_GENERATOR = 'FICHA_CODE_GENERATOR';

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;
const PRISMA_UNIQUE_VIOLATION = 'P2002';
const MAX_CODE_ATTEMPTS = 5;

export type CreateFichaInput = {
  customerId: number;
  shopId: number;
  installments: number;
  items: { productId: string; quantity: number }[];
  idempotencyKey: string;
  /** ADR-017. Ausente, nulo ou vazio = sem escolha (caminho do gateway). */
  paymentMethod?: string | null;
  cardId?: string | null;
};

/**
 * Escolha de pagamento da entrada. Parcelas só no cartão, como no legado.
 * Erro de validação vira 400 antes do catálogo.
 */
export function paymentChoiceOf(input: CreateFichaInput): PaymentChoice | null {
  const method = input.paymentMethod || null;
  const cardId = input.cardId || null;
  if (method === null) {
    if (cardId !== null) {
      throw new BadRequestException('cardId requires paymentMethod CARD');
    }
    return null;
  }
  if (method !== PaymentMethod.BALANCE && method !== PaymentMethod.CARD) {
    throw new BadRequestException('paymentMethod must be BALANCE or CARD');
  }
  if (method === PaymentMethod.BALANCE && input.installments !== 1) {
    throw new BadRequestException('balance payments take a single installment');
  }
  try {
    return PaymentChoice.create(method, cardId);
  } catch (e) {
    throw new BadRequestException(
      e instanceof Error ? e.message : 'Invalid payment method',
    );
  }
}

export class CreateFichaCommand implements ICommand {
  constructor(public readonly payload: CreateFichaInput) {}
}

/**
 * Cria a ficha do checkout (ADR-016): itens, nome e preço do catálogo do
 * inventory congelados, válida por `FICHA_TTL_HOURS`. Não publica evento.
 *
 * Idempotência obrigatória: a mesma chave com o mesmo carrinho devolve a
 * mesma ficha, no estado em que estiver (inclusive expirada); com outro
 * carrinho, 409.
 */
@CommandHandler(CreateFichaCommand)
export class CreateFichaHandler implements ICommandHandler<
  CreateFichaCommand,
  FichaView
> {
  private readonly limits: OrderLimits = orderLimits();

  constructor(
    private readonly fichas: FichaRepository,
    private readonly orders: OrderRepository,
    private readonly catalog: ProductCatalog,
    @Optional()
    @Inject(FICHA_CODE_GENERATOR)
    private readonly nextCode: () => string = generateFichaCode,
  ) {}

  async execute(command: CreateFichaCommand): Promise<FichaView> {
    const input = command.payload;
    const asOrder = {
      customerId: input.customerId,
      shopId: input.shopId,
      installments: input.installments,
      items: input.items,
    } as CreateOrderInput;
    validateCreateOrderInput(asOrder);
    const payment = paymentChoiceOf(input);
    const lines = normalizeOrderLines(asOrder.items, this.limits);
    const key = input.idempotencyKey ?? '';
    if (!IDEMPOTENCY_KEY_PATTERN.test(key)) {
      throw new BadRequestException(
        'idempotencyKey must be 8-128 chars of letters, digits, "_" or "-"',
      );
    }
    const requestHash = hashCreateOrderRequest(
      asOrder,
      lines,
      payment?.toJSON() ?? null,
    );
    const customerId = String(input.customerId);

    const replay = await this.findReplay(customerId, key, requestHash);
    if (replay) return replay;

    // Catálogo fora da transação (ADR-011): não segura conexão no gRPC.
    const offers = await this.catalog.offersFor(
      input.shopId,
      lines.map((line) => line.productId),
    );
    const priced = priceOrderLines(input.shopId, lines, offers);

    // Cada tentativa é uma transação nova: depois de um P2002 a anterior não
    // aceita mais comandos.
    for (let attempt = 0; attempt < MAX_CODE_ATTEMPTS; attempt += 1) {
      try {
        return await this.create(input, priced, key, requestHash, payment);
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
        // Corrida com a mesma chave: devolve a vencedora. Senão, foi colisão
        // de código: tenta com outro.
        const winner = await this.findReplay(customerId, key, requestHash);
        if (winner) return winner;
      }
    }
    throw new Error('could not allocate a unique ficha code');
  }

  @Transactional()
  private async create(
    input: CreateFichaInput,
    lines: PricedOrderLine[],
    idempotencyKey: string,
    requestHash: string,
    payment: PaymentChoice | null,
  ): Promise<FichaView> {
    const now = new Date();
    let ficha: Ficha;
    try {
      ficha = Ficha.create({
        id: new Id(randomUUID()),
        code: this.nextCode(),
        customerId: new Id(String(input.customerId)),
        shopId: new Id(String(input.shopId)),
        installments: input.installments,
        items: lines.map((line) => ({
          productId: new Id(line.productId),
          productName: line.name,
          quantity: line.quantity,
          unitPrice: Cents.create(line.unitPriceInCents),
        })),
        now,
        ttlMs: fichaTtlMs(),
        payment,
      });
    } catch (e) {
      throw new BadRequestException(
        e instanceof Error ? e.message : 'Invalid ficha',
      );
    }
    await this.fichas.save(ficha, { idempotencyKey, requestHash });
    return toFichaView(ficha, now);
  }

  private async findReplay(
    customerId: string,
    idempotencyKey: string,
    requestHash: string,
  ): Promise<FichaView | null> {
    const existing = await this.fichas.findByIdempotencyKey(
      customerId,
      idempotencyKey,
    );
    if (!existing) return null;
    if (existing.requestHash !== requestHash) {
      throw new ConflictException(
        'idempotencyKey already used for a different ficha',
      );
    }
    return fichaViewWithOrder(existing.ficha, this.orders, new Date());
  }
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === PRISMA_UNIQUE_VIOLATION
  );
}
