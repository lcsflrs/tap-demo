import { Module } from '@nestjs/common';
import { ClientsModule, Transport } from '@nestjs/microservices';
import { resolveInventoryProtoPath } from '@tap/contracts/proto-path';
import { ProductCatalog } from 'src/application/order/ports/product-catalog';
import {
  INVENTORY_GRPC,
  InventoryCatalogClient,
} from './inventory-catalog.client';

/** Único cliente gRPC do order para outro serviço de domínio, e só de leitura (ADR-011). */
@Module({
  imports: [
    ClientsModule.register([
      {
        name: INVENTORY_GRPC,
        transport: Transport.GRPC,
        options: {
          package: 'tap.inventory.v1',
          protoPath: resolveInventoryProtoPath(),
          url: process.env.INVENTORY_GRPC_URL ?? '127.0.0.1:50056',
          loader: { keepCase: false, enums: String },
        },
      },
    ]),
  ],
  providers: [
    InventoryCatalogClient,
    { provide: ProductCatalog, useExisting: InventoryCatalogClient },
  ],
  exports: [ProductCatalog],
})
export class InventoryCatalogModule {}
