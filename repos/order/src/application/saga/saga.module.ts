import { Module } from '@nestjs/common';
import { CqrsModule } from '@nestjs/cqrs';
import { InfrastructureModule } from 'src/infrastructure/infrastructure.module';
import { DomainEventPublisher } from '@tap/kernel/application';
import { AdvanceSagaOnInventoryReservedHandler } from './commands/advance-saga-on-inventory-reserved.handler';
import { AdvanceSagaOnPaymentApprovedHandler } from './commands/advance-saga-on-payment-approved.handler';
import { CompensateOnPaymentFailedHandler } from './commands/compensate-on-payment-failed.handler';
import { CompleteOrderHandler } from './commands/complete-order.handler';
import { FailOrderOnInventoryFailedHandler } from './commands/fail-order-on-inventory-failed.handler';
import { MarkOrderFailedHandler } from './commands/mark-order-failed.handler';
import { StartOrderSagaHandler } from './commands/start-order-saga.handler';
import { TimeoutOrderSagaHandler } from './commands/timeout-order-saga.handler';
import { SagaTransitionMonitor } from './saga-transition-monitor';
import { InventoryConfirmedSagaConsumer } from './consumers/inventory-confirmed-saga.consumer';
import { InventoryFailedSagaConsumer } from './consumers/inventory-failed-saga.consumer';
import { InventoryReleasedSagaConsumer } from './consumers/inventory-released-saga.consumer';
import { InventoryReservedSagaConsumer } from './consumers/inventory-reserved-saga.consumer';
import { OrderCreatedSagaConsumer } from './consumers/order-created-saga.consumer';
import { PaymentApprovedSagaConsumer } from './consumers/payment-approved-saga.consumer';
import { PaymentFailedSagaConsumer } from './consumers/payment-failed-saga.consumer';
import {
  SAGA_WATCHDOG_CONFIG,
  SagaWatchdogService,
  readSagaWatchdogConfig,
} from './watchdog/saga-watchdog.service';

const HANDLERS = [
  StartOrderSagaHandler,
  AdvanceSagaOnInventoryReservedHandler,
  FailOrderOnInventoryFailedHandler,
  AdvanceSagaOnPaymentApprovedHandler,
  CompensateOnPaymentFailedHandler,
  CompleteOrderHandler,
  MarkOrderFailedHandler,
  TimeoutOrderSagaHandler,
];

const CONSUMERS = [
  OrderCreatedSagaConsumer,
  InventoryReservedSagaConsumer,
  InventoryFailedSagaConsumer,
  PaymentApprovedSagaConsumer,
  PaymentFailedSagaConsumer,
  InventoryConfirmedSagaConsumer,
  InventoryReleasedSagaConsumer,
];

@Module({
  imports: [CqrsModule, InfrastructureModule],
  providers: [
    DomainEventPublisher,
    SagaTransitionMonitor,
    ...HANDLERS,
    ...CONSUMERS,
    {
      provide: SAGA_WATCHDOG_CONFIG,
      useFactory: () => readSagaWatchdogConfig(process.env),
    },
    SagaWatchdogService,
  ],
})
export class SagaModule {}
