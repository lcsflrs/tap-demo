import { Module } from '@nestjs/common';
import { GatewayAuthModule } from '../auth/gateway-auth.module';
import { ClientsModule } from '../clients/clients.module';
import { AuthResolver } from './auth.resolver';
import { CatalogResolver } from './catalog.resolver';
import { EventTimelineResolver } from './event-timeline.resolver';
import { FichaResolver } from './ficha.resolver';
import { OrderResolver } from './order.resolver';
import { WalletResolver } from './wallet.resolver';

@Module({
  imports: [ClientsModule, GatewayAuthModule],
  providers: [
    EventTimelineResolver,
    OrderResolver,
    AuthResolver,
    WalletResolver,
    CatalogResolver,
    FichaResolver,
  ],
})
export class EntrypointModule {}
