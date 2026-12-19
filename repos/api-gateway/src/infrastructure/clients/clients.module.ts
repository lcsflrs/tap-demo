import { Module } from '@nestjs/common';
import { GrpcClientsModule } from '../grpc/grpc-clients.module';
import { AuthClient } from './auth.client';
import { InventoryClient } from './inventory.client';
import { OrderClient } from './order.client';
import { PaymentClient } from './payment.client';

@Module({
  imports: [GrpcClientsModule],
  providers: [OrderClient, AuthClient, PaymentClient, InventoryClient],
  exports: [OrderClient, AuthClient, PaymentClient, InventoryClient],
})
export class ClientsModule {}
