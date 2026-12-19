import { AggregateRoot } from '@tap/kernel/domain';
import { Cents } from '@tap/kernel/domain';
import { Id } from '@tap/kernel/domain';
import { ToJSON } from '@tap/kernel/domain';
import { DomainEvent } from '@tap/kernel/domain';
import { OrderCompletedEvent } from '../events/order-completed.event';
import { OrderCreatedEvent } from '../events/order-created.event';
import type { OrderCreatedItemPayload } from '../events/order-created.payload';
import { OrderFailedEvent } from '../events/order-failed.event';
import { OrderInventoryConfirmationRequestedEvent } from '../events/order-inventory-confirmation-requested.event';
import { OrderInventoryReleaseRequestedEvent } from '../events/order-inventory-release-requested.event';
import { OrderInventoryReservationRequestedEvent } from '../events/order-inventory-reservation-requested.event';
import { OrderPaymentRequestedEvent } from '../events/order-payment-requested.event';
import { OrderSagaTimedOutEvent } from '../events/order-saga-timed-out.event';
import type { OrderSagaTimeoutAction } from '../events/order-saga-timed-out.payload';
import type {
  PaymentRequestedPayload,
  SagaCommandPayload,
} from '../events/saga-command.payload';
import { OrderFailurePhase } from './order-failure-phase.enum';
import { OrderItem } from './order-item.entity';
import { OrderSagaStep } from './order-saga-step.enum';
import { OrderStatus } from './order-status.enum';
import { APPLIED, SagaTransition } from './saga-transition';
import { PaymentChoice } from './payment-choice';

/**
 * Prefixo do motivo de falha gravado pelo watchdog. `onInventoryReserved` depende
 * dele para liberar a reserva que chega depois do timeout: mudar o texto muda
 * esse comportamento.
 */
const SAGA_TIMEOUT_REASON = 'Saga timeout';

export class Order extends AggregateRoot {
  /**
   * Versão persistida, usada no controle otimista de concorrência: o update
   * só grava se a linha ainda estiver nesta versão.
   */
  private _version = 0;

  constructor(
    id: Id,
    private readonly _customerId: Id,
    private readonly _shopId: Id,
    private readonly _items: OrderItem[],
    private readonly _totalInCents: Cents,
    private _status: OrderStatus,
    private readonly _installments: number,
    private _sagaStep: OrderSagaStep = OrderSagaStep.AWAITING_RESERVE,
    private _failureReason: string | null = null,
    private _failurePhase: OrderFailurePhase | null = null,
    private _sagaStepChangedAt: Date = new Date(),
    private _sagaStepTimeouts = 0,
    private readonly _payment: PaymentChoice | null = null,
  ) {
    super(id);
  }

  static create(
    id: Id,
    customerId: Id,
    shopId: Id,
    items: OrderItem[],
    installments: number,
    payment: PaymentChoice | null = null,
  ): Order {
    if (items.length === 0) {
      throw new Error('Order items cannot be empty');
    }

    if (installments <= 0 || installments > 3) {
      throw new Error('Installments must be between 1 and 3');
    }

    const totalInCents = items.reduce(
      (sum, item) => sum.add(item.totalPrice),
      Cents.create(0),
    );

    const order = new Order(
      id,
      customerId,
      shopId,
      items,
      totalInCents,
      OrderStatus.PROCESSING,
      installments,
      OrderSagaStep.AWAITING_RESERVE,
      null,
      null,
      new Date(),
      0,
      payment,
    );

    order.apply(
      new OrderCreatedEvent(
        id,
        customerId,
        shopId,
        items,
        totalInCents,
        installments,
        OrderStatus.PROCESSING,
      ),
    );

    return order;
  }

  static fromJSON(
    json: ToJSON<Order> & {
      sagaStep?: OrderSagaStep;
      failureReason?: string | null;
      failurePhase?: OrderFailurePhase | null;
      version?: number;
      sagaStepChangedAt: Date;
      sagaStepTimeouts: number;
      paymentMethod?: string | null;
      cardId?: string | null;
    },
  ): Order {
    const items = json.items.map((i) => OrderItem.fromJSON(i));

    const recalculatedTotal = items.reduce(
      (sum, item) => sum.add(item.totalPrice),
      Cents.create(0),
    );

    const order = new Order(
      new Id(json.id),
      new Id(json.customerId),
      new Id(json.shopId),
      items,
      recalculatedTotal,
      OrderStatus[json.status as keyof typeof OrderStatus],
      json.installments,
      json.sagaStep ?? OrderSagaStep.AWAITING_RESERVE,
      json.failureReason ?? null,
      json.failurePhase ?? null,
      json.sagaStepChangedAt,
      json.sagaStepTimeouts,
      PaymentChoice.fromColumns(json.paymentMethod, json.cardId),
    );
    order._version = json.version ?? 0;
    return order;
  }

  get version(): number {
    return this._version;
  }

  /** Método escolhido na ficha; nulo no pedido do `createOrder`. */
  get payment(): PaymentChoice | null {
    return this._payment;
  }

  /** Chamado pelo repositório depois de um update bem-sucedido. */
  markPersisted(version: number): void {
    this._version = version;
  }

  pullDomainEvents(): DomainEvent[] {
    const events = [...this.getUncommittedEvents()] as DomainEvent[];
    this.commit();
    return events;
  }

  get status(): OrderStatus {
    return this._status;
  }

  get totalInCents(): Cents {
    return this._totalInCents;
  }

  get sagaStep(): OrderSagaStep {
    return this._sagaStep;
  }

  get failureReason(): string | null {
    return this._failureReason;
  }

  get failurePhase(): OrderFailurePhase | null {
    return this._failurePhase;
  }

  /** Quando o passo atual da saga começou; o watchdog expira a partir daqui. */
  get sagaStepChangedAt(): Date {
    return this._sagaStepChangedAt;
  }

  /** Quantos timeouts o watchdog já tratou no passo atual. */
  get sagaStepTimeouts(): number {
    return this._sagaStepTimeouts;
  }

  requestInventoryReservation(): SagaTransition {
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_RESERVE);
    if (ignored) return ignored;

    this.moveTo(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    this.apply(
      new OrderInventoryReservationRequestedEvent(
        this.buildSagaCommandPayload(),
      ),
    );
    return APPLIED;
  }

  onInventoryReserved(): SagaTransition {
    if (this.failedByInventoryTimeout()) {
      // O inventory reservou depois de o watchdog falhar o pedido: sem esta
      // liberação a reserva ficaria retida para sempre.
      this.apply(
        new OrderInventoryReleaseRequestedEvent(this.buildSagaCommandPayload()),
      );
      return APPLIED;
    }
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    if (ignored) return ignored;

    this.moveTo(OrderSagaStep.AWAITING_PAYMENT);
    this.apply(
      new OrderPaymentRequestedEvent(this.buildPaymentRequestedPayload()),
    );
    return APPLIED;
  }

  onInventoryFailed(reason: string): SagaTransition {
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_INVENTORY_RESULT);
    if (ignored) return ignored;

    this.markFailed(reason, OrderFailurePhase.INVENTORY);
    return APPLIED;
  }

  onPaymentApproved(): SagaTransition {
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_PAYMENT);
    if (ignored) return ignored;

    this.moveTo(OrderSagaStep.AWAITING_CONFIRM);
    this.apply(
      new OrderInventoryConfirmationRequestedEvent(
        this.buildSagaCommandPayload(),
      ),
    );
    return APPLIED;
  }

  onPaymentFailed(reason: string): SagaTransition {
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_PAYMENT);
    if (ignored) return ignored;

    this._failureReason = reason;
    this.moveTo(OrderSagaStep.AWAITING_RELEASE);
    this.apply(
      new OrderInventoryReleaseRequestedEvent(this.buildSagaCommandPayload()),
    );
    return APPLIED;
  }

  onInventoryConfirmed(): SagaTransition {
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_CONFIRM);
    if (ignored) return ignored;

    this._status = OrderStatus.COMPLETED;
    this.moveTo(OrderSagaStep.DONE);
    this.apply(
      new OrderCompletedEvent({
        orderId: this.id.toJSON(),
        status: OrderStatus.COMPLETED,
        totalInCents: this._totalInCents.value,
        completedAt: new Date().toISOString(),
      }),
    );
    return APPLIED;
  }

  onInventoryReleased(reason?: string): SagaTransition {
    const ignored = this.ignoreUnless(OrderSagaStep.AWAITING_RELEASE);
    if (ignored) return ignored;

    const failureReason =
      this._failureReason ?? reason ?? 'Payment failed — inventory released';
    this.markFailed(failureReason, OrderFailurePhase.PAYMENT);
    return APPLIED;
  }

  /**
   * O passo atual ficou sem resposta do participante desde antes de
   * `expiredBefore`. A decisão é por passo. Pedido terminal, passo que mudou
   * depois do corte e confirmação já escalada não mudam nada: é isso que torna
   * o watchdog idempotente, inclusive com varredura velha ou duas réplicas.
   *
   * `maxReemits` limita quantas vezes a confirmação e a liberação de estoque
   * são reemitidas no mesmo passo.
   */
  onSagaTimeout(expiredBefore: Date, maxReemits: number): void {
    if (this.isTerminal()) return;
    if (this._sagaStepChangedAt >= expiredBefore) return;
    const step = this._sagaStep;

    switch (step) {
      case OrderSagaStep.AWAITING_RESERVE:
      case OrderSagaStep.AWAITING_INVENTORY_RESULT:
        this.applyTimedOut(step, 'FAILED');
        this.markFailed(
          `${SAGA_TIMEOUT_REASON} em ${step}: o inventory não respondeu`,
          OrderFailurePhase.INVENTORY,
        );
        return;

      case OrderSagaStep.AWAITING_PAYMENT:
        this.applyTimedOut(step, 'COMPENSATION_REQUESTED');
        this._failureReason = `${SAGA_TIMEOUT_REASON} em ${step}: o payment não respondeu`;
        this.moveTo(OrderSagaStep.AWAITING_RELEASE);
        this.apply(
          new OrderInventoryReleaseRequestedEvent(
            this.buildSagaCommandPayload(),
          ),
        );
        return;

      case OrderSagaStep.AWAITING_CONFIRM:
        if (this._sagaStepTimeouts < maxReemits) {
          this.reemit(
            step,
            'CONFIRMATION_REEMITTED',
            new OrderInventoryConfirmationRequestedEvent(
              this.buildSagaCommandPayload(),
            ),
          );
          return;
        }
        if (this._sagaStepTimeouts === maxReemits) {
          // Sem estorno no domínio: o pedido para aqui e o evento sinaliza.
          this._sagaStepTimeouts += 1;
          this.applyTimedOut(step, 'ESCALATED', this._sagaStepTimeouts);
          this.moveTo(step);
        }
        return;

      case OrderSagaStep.AWAITING_RELEASE: {
        if (this._sagaStepTimeouts < maxReemits) {
          this.reemit(
            step,
            'RELEASE_REEMITTED',
            new OrderInventoryReleaseRequestedEvent(
              this.buildSagaCommandPayload(),
            ),
          );
          return;
        }
        this.applyTimedOut(step, 'FAILED');
        const cause = this._failureReason ?? 'Pagamento recusado';
        this.markFailed(
          `${SAGA_TIMEOUT_REASON} em ${step}: liberação de estoque não confirmada (${cause})`,
          OrderFailurePhase.PAYMENT,
        );
        return;
      }

      default:
        return;
    }
  }

  private reemit(
    step: OrderSagaStep,
    action: OrderSagaTimeoutAction,
    command: DomainEvent,
  ): void {
    this._sagaStepTimeouts += 1;
    this.applyTimedOut(step, action, this._sagaStepTimeouts);
    this.moveTo(step);
    this.apply(command);
  }

  private applyTimedOut(
    step: OrderSagaStep,
    action: OrderSagaTimeoutAction,
    attempt: number | null = null,
  ): void {
    this.apply(
      new OrderSagaTimedOutEvent({
        orderId: this.id.toJSON(),
        sagaStep: step,
        action,
        attempt,
        timedOutAt: new Date().toISOString(),
      }),
    );
  }

  /** Troca o passo e renova o relógio; o contador de timeouts é por passo. */
  private moveTo(step: OrderSagaStep): void {
    if (step !== this._sagaStep) this._sagaStepTimeouts = 0;
    this._sagaStep = step;
    this._sagaStepChangedAt = new Date();
  }

  private failedByInventoryTimeout(): boolean {
    return (
      this._status === OrderStatus.FAILED &&
      this._failurePhase === OrderFailurePhase.INVENTORY &&
      (this._failureReason?.startsWith(SAGA_TIMEOUT_REASON) ?? false)
    );
  }

  /** `undefined` quando o pedido está em `expected` e a transição pode seguir. */
  private ignoreUnless(expected: OrderSagaStep): SagaTransition | undefined {
    if (this._status === OrderStatus.FAILED)
      return this.ignored('TERMINAL_FAILED');
    if (this.isTerminal()) return this.ignored('TERMINAL');
    if (this._sagaStep !== expected) return this.ignored('UNEXPECTED_STEP');
    return undefined;
  }

  private ignored(
    reason: 'TERMINAL' | 'TERMINAL_FAILED' | 'UNEXPECTED_STEP',
  ): SagaTransition {
    return {
      applied: false,
      reason,
      sagaStep: this._sagaStep,
      status: this._status,
    };
  }

  private isTerminal(): boolean {
    return (
      this._sagaStep === OrderSagaStep.DONE ||
      this._status === OrderStatus.COMPLETED ||
      this._status === OrderStatus.FAILED
    );
  }

  private markFailed(reason: string, phase: OrderFailurePhase): void {
    this._status = OrderStatus.FAILED;
    this.moveTo(OrderSagaStep.DONE);
    this._failureReason = reason;
    this._failurePhase = phase;
    this.apply(
      new OrderFailedEvent({
        orderId: this.id.toJSON(),
        status: OrderStatus.FAILED,
        failureReason: reason,
        failurePhase: phase,
        totalInCents: this._totalInCents.value,
        failedAt: new Date().toISOString(),
      }),
    );
  }

  /** Só o comando de pagamento leva o método (ADR-017). */
  private buildPaymentRequestedPayload(): PaymentRequestedPayload {
    const base = this.buildSagaCommandPayload();
    if (!this._payment) return base;
    return this._payment.cardId === null
      ? { ...base, paymentMethod: this._payment.method }
      : {
          ...base,
          paymentMethod: this._payment.method,
          cardId: this._payment.cardId,
        };
  }

  private buildSagaCommandPayload(): SagaCommandPayload {
    const shopIdNumber = Number.parseInt(this._shopId.toJSON(), 10);
    const customerIdNumber = Number.parseInt(this._customerId.toJSON(), 10);

    const items: OrderCreatedItemPayload[] = this._items.map((item) => {
      const json = item.toJSON();
      return {
        shopProduct: {
          id: json.productId,
          name: json.productName,
          shopId: shopIdNumber,
          priceInCents: json.unitPriceInCents,
        },
        quantity: json.quantity,
        productPriceInCents: json.unitPriceInCents,
      };
    });

    return {
      orderId: this.id.toJSON(),
      customerId: customerIdNumber,
      shopId: shopIdNumber,
      installments: this._installments,
      status: this._status,
      items,
      totalInCents: this._totalInCents.value,
      createdAt: new Date().toISOString(),
    };
  }

  toJSON() {
    return {
      id: this.id.toJSON(),
      customerId: this._customerId.toJSON(),
      shopId: this._shopId.toJSON(),
      items: this._items.map((i) => i.toJSON()),
      totalInCents: this._totalInCents.value,
      status: this._status,
      installments: this._installments,
      sagaStep: this._sagaStep,
      failureReason: this._failureReason,
      failurePhase: this._failurePhase,
      sagaStepChangedAt: this._sagaStepChangedAt,
      sagaStepTimeouts: this._sagaStepTimeouts,
      paymentMethod: (this._payment?.method ?? null) as string | null,
      cardId: this._payment?.cardId ?? null,
    };
  }
}
