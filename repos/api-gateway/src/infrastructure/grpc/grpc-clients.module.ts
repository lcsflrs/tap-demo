import { Module } from '@nestjs/common';
import {
  ClientsModule as NestClientsModule,
  Transport,
} from '@nestjs/microservices';
import {
  resolveAuthProtoPath,
  resolveInventoryProtoPath,
  resolveOrderProtoPath,
  resolvePaymentProtoPath,
} from '@tap/contracts/proto-path';

const ORDER_GRPC_URL = process.env.ORDER_GRPC_URL ?? 'localhost:50052';
const AUTH_GRPC_URL = process.env.AUTH_GRPC_URL ?? 'localhost:50053';
const PAYMENT_GRPC_URL = process.env.PAYMENT_GRPC_URL ?? 'localhost:50054';
// Catálogo da loja, só leitura (ADR-015).
const INVENTORY_GRPC_URL = process.env.INVENTORY_GRPC_URL ?? '127.0.0.1:50056';

@Module({
  imports: [
    NestClientsModule.register([
      {
        name: 'ORDER_GRPC',
        transport: Transport.GRPC,
        options: {
          package: 'tap.order.v1',
          protoPath: resolveOrderProtoPath(),
          url: ORDER_GRPC_URL,
          loader: { keepCase: false, enums: String },
        },
      },
      {
        name: 'AUTH_GRPC',
        transport: Transport.GRPC,
        options: {
          package: 'tap.auth.v1',
          protoPath: resolveAuthProtoPath(),
          url: AUTH_GRPC_URL,
          loader: { keepCase: false, enums: String },
        },
      },
      {
        name: 'PAYMENT_GRPC',
        transport: Transport.GRPC,
        options: {
          package: 'tap.payment.v1',
          protoPath: resolvePaymentProtoPath(),
          url: PAYMENT_GRPC_URL,
          loader: { keepCase: false, enums: String },
        },
      },
      {
        name: 'INVENTORY_GRPC',
        transport: Transport.GRPC,
        options: {
          package: 'tap.inventory.v1',
          protoPath: resolveInventoryProtoPath(),
          url: INVENTORY_GRPC_URL,
          loader: { keepCase: false, enums: String },
        },
      },
    ]),
  ],
  exports: [NestClientsModule],
})
export class GrpcClientsModule {}
