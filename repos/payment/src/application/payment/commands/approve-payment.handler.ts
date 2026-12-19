import { Transactional } from '@nestjs-cls/transactional';
import { CommandHandler, ICommand, ICommandHandler } from '@nestjs/cqrs';
import { Cents, Id, ProcessedInboundEventRepository } from '@tap/kernel/domain';
import { DomainEventPublisher } from '@tap/kernel/application';
import { IndeterminateOutcomeError } from '@tap/kernel/infrastructure';
import { ORDER_PAYMENT_REQUESTED_ROUTING_KEY } from 'src/domain/events/routing-keys';
import {
  deterministicPaymentId,
  paymentIdempotencyKey,
} from 'src/domain/model/payment-identity';
import {
  Payment,
  type PaymentMethodUsed,
} from 'src/domain/model/payment.aggregate';
import {
  INVALID_PAYMENT_METHOD,
  STALE_PAYMENT_REQUEST,
  resolvePaymentRoute,
  type PaymentRequestDetails,
} from 'src/domain/model/payment-route';
import { paymentMaxRequestAgeMs } from '../payment-config';
import {
  GatewayDecision,
  GatewayTimeoutError,
  PaymentGateway,
} from 'src/domain/repositories/payment.gateway';
import { PaymentRepository } from 'src/domain/repositories/payment.repository';
import type { SavedCard } from 'src/domain/model/saved-card';
import { WalletLedger } from 'src/domain/repositories/wallet-ledger';
import { WalletRepository } from 'src/domain/repositories/wallet.repository';

export const INSUFFICIENT_BALANCE = 'Insufficient balance';
export const CARD_NOT_FOUND = 'Card not found';
export const CARD_BLOCKED = 'Card blocked';
export const CARD_NOT_AUTHENTICATED = 'Card not authenticated';

const PRODUCER = 'payment-service';

export interface ApprovePaymentResult {
  paymentId: string;
  status: string;
  correlationId: string;
}

/** O método pedido, se válido, para a auditoria de uma recusa. */
function requestedMethod(
  request: PaymentRequestDetails | undefined,
): PaymentMethodUsed {
  const method = request?.paymentMethod;
  return method === 'BALANCE' || method === 'CARD' ? method : null;
}

/** Só cobra cartão do próprio cliente, autenticado e não bloqueado. */
function cardRefusal(card: SavedCard | undefined): string | null {
  if (!card) return CARD_NOT_FOUND;
  if (card.blocked) return CARD_BLOCKED;
  if (!card.authenticated) return CARD_NOT_AUTHENTICATED;
  return null;
}

/**
 * Comando emitido pelo consumer de `order.payment-requested`. Autoriza no
 * gateway e emite `payment.approved` (ou `payment.failed`) via outbox.
 */
export class ApprovePaymentCommand implements ICommand {
  constructor(
    public readonly orderId: string,
    public readonly totalInCents: number,
    public readonly installments: number,
    public readonly correlationId: string,
    public readonly causationId?: string,
    public readonly inboundEventId?: string,
    /** Campos do payload sobre o método (ADR-017), ainda não validados. */
    public readonly request?: PaymentRequestDetails,
  ) {}
}

/**
 * Idempotente em três camadas: o lock e o `Payment` por pedido evitam um
 * segundo pagamento; a chave do pedido no gateway evita uma segunda cobrança;
 * `getStatus` antes de `authorize` faz um retry depois de um crash convergir
 * para a decisão que o gateway já tomou.
 */
@CommandHandler(ApprovePaymentCommand)
export class ApprovePaymentHandler implements ICommandHandler<
  ApprovePaymentCommand,
  ApprovePaymentResult
> {
  constructor(
    private readonly paymentRepository: PaymentRepository,
    private readonly domainEventPublisher: DomainEventPublisher,
    private readonly processedInbound: ProcessedInboundEventRepository,
    private readonly gateway: PaymentGateway,
    private readonly ledger: WalletLedger,
    private readonly wallets: WalletRepository,
  ) {}

  @Transactional()
  async execute(command: ApprovePaymentCommand): Promise<ApprovePaymentResult> {
    const orderId = new Id(command.orderId);
    await this.paymentRepository.lockForOrder(orderId);

    if (command.inboundEventId) {
      const isNew = await this.processedInbound.tryMarkProcessed(
        command.inboundEventId,
        ORDER_PAYMENT_REQUESTED_ROUTING_KEY,
      );
      if (!isNew) {
        const existing = await this.paymentRepository.findByOrderId(orderId);
        return {
          paymentId: existing?.id.toJSON() ?? '',
          status: existing?.status ?? 'APPROVED',
          correlationId: command.correlationId,
        };
      }
    }

    const existing = await this.paymentRepository.findByOrderId(orderId);
    if (existing) {
      return {
        paymentId: existing.id.toJSON(),
        status: existing.status,
        correlationId: command.correlationId,
      };
    }

    const idempotencyKey = paymentIdempotencyKey(orderId);
    const paymentId = deterministicPaymentId(idempotencyKey);
    const totalInCents = Cents.create(command.totalInCents);
    const { decision, method } = await this.charge(
      command,
      idempotencyKey,
      totalInCents,
    );

    const payment =
      decision.status === 'APPROVED'
        ? Payment.approveForOrder(
            paymentId,
            orderId,
            totalInCents,
            command.installments,
            method,
          )
        : Payment.failForOrder(
            paymentId,
            orderId,
            totalInCents,
            command.installments,
            decision.reason,
            method,
          );

    await this.paymentRepository.save(payment);

    const { correlationId } = await this.domainEventPublisher.publishFrom(
      payment,
      {
        producer: PRODUCER,
        correlationId: command.correlationId,
        causationId: command.causationId,
      },
    );

    return {
      paymentId: paymentId.toJSON(),
      status: payment.status,
      correlationId,
    };
  }

  /**
   * Saldo, cartão da wallet ou o gateway de antes (ADR-017). O débito do saldo
   * fica na transação do `Payment` e da outbox: ou tudo, ou nada.
   */
  private async charge(
    command: ApprovePaymentCommand,
    idempotencyKey: string,
    amount: Cents,
  ): Promise<{ decision: GatewayDecision; method: PaymentMethodUsed }> {
    const route = resolvePaymentRoute(
      command.request,
      command.installments,
      new Date(),
      paymentMaxRequestAgeMs(),
    );
    if (
      route.kind === 'REJECT' &&
      route.reason === STALE_PAYMENT_REQUEST &&
      requestedMethod(command.request) === 'CARD'
    ) {
      // Um retry depois de o gateway já cobrar converge para a decisão dele,
      // mesmo velho: a idade só impede uma autorização nova. As outras
      // recusas não dependem do gateway estar no ar.
      const status = await this.gateway.getStatus(idempotencyKey);
      if (status.status !== 'UNKNOWN') {
        return { decision: status, method: 'CARD' };
      }
    }
    switch (route.kind) {
      case 'GATEWAY':
        return {
          decision: await this.decide(
            idempotencyKey,
            amount,
            command.installments,
          ),
          method: null,
        };
      case 'REJECT':
        return {
          decision: { status: 'DECLINED', reason: route.reason },
          method: requestedMethod(command.request),
        };
      case 'BALANCE': {
        if (amount.value <= 0) {
          return {
            decision: { status: 'DECLINED', reason: INVALID_PAYMENT_METHOD },
            method: 'BALANCE',
          };
        }
        const outcome = await this.ledger.debitForOrder({
          customerId: route.customerId,
          orderId: command.orderId,
          amount,
        });
        return {
          decision:
            outcome === 'DEBITED'
              ? { status: 'APPROVED' }
              : { status: 'DECLINED', reason: INSUFFICIENT_BALANCE },
          method: 'BALANCE',
        };
      }
      case 'CARD': {
        const wallet = await this.wallets.findByCustomerId(route.customerId);
        const card = wallet?.findCard(route.cardId);
        const refusal = cardRefusal(card);
        if (!card || refusal) {
          return {
            decision: { status: 'DECLINED', reason: refusal ?? CARD_NOT_FOUND },
            method: 'CARD',
          };
        }
        return {
          decision: await this.decide(
            idempotencyKey,
            amount,
            command.installments,
            card.toJSON().cardToken,
          ),
          method: 'CARD',
        };
      }
    }
  }

  /** Verify-before-act: só autoriza se o gateway ainda não decidiu. */
  private async decide(
    idempotencyKey: string,
    amount: Cents,
    installments: number,
    cardToken?: string,
  ): Promise<GatewayDecision> {
    const status = await this.gateway.getStatus(idempotencyKey);
    if (status.status !== 'UNKNOWN') return status;
    try {
      return await this.gateway.authorize({
        idempotencyKey,
        amount,
        installments,
        ...(cardToken ? { cardToken } : {}),
      });
    } catch (err: unknown) {
      if (err instanceof GatewayTimeoutError) {
        throw new IndeterminateOutcomeError(
          `Payment authorization for ${idempotencyKey} has an unknown outcome: ${err.message}`,
          err,
        );
      }
      throw err;
    }
  }
}
