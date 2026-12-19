import { Transactional } from '@nestjs-cls/transactional';
import {
  BadRequestException,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import {
  DomainEventPublisher,
  newCorrelationId,
} from '@tap/kernel/application';
import { Id } from '@tap/kernel/domain';
import {
  Ficha,
  FichaAlreadyRedeemedError,
  FichaExpiredError,
  FichaWrongShopError,
} from 'src/domain/model/ficha.aggregate';
import {
  FichaRedeemRaceError,
  FichaRepository,
} from 'src/domain/repositories/ficha.repository';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { CreateOrderInput } from '../../order/dto/create-order.input';
import { buildOrderFromCreateInput } from '../../order/factories/create-order.factory';
import { normalizeFichaCode } from '../ficha-code';
import {
  CounterFichaView,
  orderKeyForFicha,
  redeemedCounterView,
  toCounterFichaView,
} from '../ficha-view';

const PRODUCER = 'order-service';
const PRISMA_UNIQUE_VIOLATION = 'P2002';

export type RedeemedFicha = CounterFichaView;

export class RedeemFichaCommand implements ICommand {
  constructor(
    /** Código lido do QR ou digitado no balcão. */
    public readonly code: string,
    /** Loja do balcão: guarda contra erro de balcão, não controle de acesso. */
    public readonly shopId: number,
    /** `sub` do operador, gravado como quem leu. */
    public readonly operatorSubject: string,
  ) {}
}

/**
 * Leitura da ficha no balcão (ADR-016). Na mesma transação: grava o `Order`
 * com as linhas congeladas, marca a ficha como lida e põe o `order.created`
 * na outbox; a saga segue como sempre. Ler de novo devolve o mesmo pedido.
 */
@CommandHandler(RedeemFichaCommand)
export class RedeemFichaHandler implements ICommandHandler<
  RedeemFichaCommand,
  RedeemedFicha
> {
  constructor(
    private readonly fichas: FichaRepository,
    private readonly orders: OrderRepository,
    private readonly publisher: DomainEventPublisher,
  ) {}

  async execute(command: RedeemFichaCommand): Promise<RedeemedFicha> {
    const code = normalizeFichaCode(command.code ?? '');
    if (!code) throw new BadRequestException('invalid ficha code');
    if (!Number.isInteger(command.shopId) || command.shopId <= 0) {
      throw new BadRequestException('shopId must be a positive integer');
    }
    const operator = (command.operatorSubject ?? '').trim();
    if (!operator) throw new BadRequestException('operator is required');

    const ficha = await this.fichas.findByCode(code);
    if (!ficha) throw new NotFoundException('FICHA_NOT_FOUND');
    if (ficha.isRedeemed) {
      return redeemedCounterView(ficha, command.shopId, this.orders, true);
    }

    try {
      return await this.redeem(ficha, command.shopId, operator);
    } catch (err) {
      // Outra leitura venceu: pelo markRedeemed ou pela chave única do Order.
      if (err instanceof FichaRedeemRaceError || isUniqueViolation(err)) {
        const winner = await this.fichas.findByCode(code);
        if (winner?.isRedeemed) {
          return redeemedCounterView(winner, command.shopId, this.orders, true);
        }
      }
      throw translateDomainError(err);
    }
  }

  @Transactional()
  private async redeem(
    ficha: Ficha,
    shopId: number,
    operator: string,
  ): Promise<RedeemedFicha> {
    const fichaId = ficha.id.toJSON();
    const order = buildOrderFromCreateInput(
      {
        customerId: Number(ficha.customerId.toJSON()),
        shopId: Number(ficha.shopId.toJSON()),
        installments: ficha.installments,
        items: [],
      } as CreateOrderInput,
      ficha.items.map((item) => ({
        productId: item.productId.toJSON(),
        quantity: item.quantity,
        name: item.productName,
        unitPriceInCents: item.unitPrice.value,
      })),
      // O pedido herda o método congelado na ficha (ADR-017).
      ficha.payment,
    );
    ficha.redeem({
      now: new Date(),
      shopId: new Id(String(shopId)),
      operator,
      orderId: order.id,
    });

    const correlationId = newCorrelationId();
    await this.orders.save(order, {
      correlationId,
      idempotencyKey: orderKeyForFicha(fichaId),
      requestHash: `ficha:v1:${fichaId}`,
    });
    if (!(await this.fichas.markRedeemed(ficha))) {
      throw new FichaRedeemRaceError(fichaId);
    }
    await this.publisher.publishFrom(order, {
      producer: PRODUCER,
      correlationId,
    });
    return toCounterFichaView(ficha, order, correlationId, false);
  }
}

function translateDomainError(err: unknown): unknown {
  if (err instanceof FichaExpiredError || err instanceof FichaWrongShopError) {
    return new PreconditionFailedException(err.message);
  }
  if (err instanceof FichaAlreadyRedeemedError) {
    // Só acontece se a releitura não achou a vencedora: estado inconsistente.
    return new Error('ficha redeemed concurrently and the winner is missing');
  }
  return err;
}

function isUniqueViolation(err: unknown): boolean {
  return (
    typeof err === 'object' &&
    err !== null &&
    (err as { code?: unknown }).code === PRISMA_UNIQUE_VIOLATION
  );
}
