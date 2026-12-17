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
import { Payment } from 'src/domain/model/payment.aggregate';
import {
  GatewayDecision,
  GatewayTimeoutError,
  PaymentGateway,
} from 'src/domain/repositories/payment.gateway';
import { PaymentRepository } from 'src/domain/repositories/payment.repository';

const PRODUCER = 'payment-service';

export interface ApprovePaymentResult {
  paymentId: string;
  status: string;
  correlationId: string;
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
    const decision = await this.decide(
      idempotencyKey,
      totalInCents,
      command.installments,
    );

    const payment =
      decision.status === 'APPROVED'
        ? Payment.approveForOrder(
            paymentId,
            orderId,
            totalInCents,
            command.installments,
          )
        : Payment.failForOrder(
            paymentId,
            orderId,
            totalInCents,
            command.installments,
            decision.reason,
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

  /** Verify-before-act: só autoriza se o gateway ainda não decidiu. */
  private async decide(
    idempotencyKey: string,
    amount: Cents,
    installments: number,
  ): Promise<GatewayDecision> {
    const status = await this.gateway.getStatus(idempotencyKey);
    if (status.status !== 'UNKNOWN') return status;
    try {
      return await this.gateway.authorize({
        idempotencyKey,
        amount,
        installments,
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
