import {
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import type { CatalogServiceClient } from '@tap/contracts/inventory/v1';
import { firstValueFrom, timeout } from 'rxjs';
import { ProductCatalog } from 'src/application/order/ports/product-catalog';
import type { CatalogOffer } from 'src/application/order/ports/product-catalog';

export const INVENTORY_GRPC = 'INVENTORY_GRPC';

function timeoutMs(env: NodeJS.ProcessEnv = process.env): number {
  const value = Number(env.INVENTORY_GRPC_TIMEOUT_MS);
  return Number.isInteger(value) && value > 0 ? value : 2_000;
}

/**
 * Catálogo do inventory por gRPC (ADR-011). Qualquer falha vira 503: o
 * pedido não é criado sem o preço do backend, e a mensagem do inventory não
 * vaza para o chamador.
 */
@Injectable()
export class InventoryCatalogClient
  extends ProductCatalog
  implements OnModuleInit
{
  private readonly logger = new Logger(InventoryCatalogClient.name);
  private readonly timeoutMs = timeoutMs();
  private service!: CatalogServiceClient;

  constructor(@Inject(INVENTORY_GRPC) private readonly client: ClientGrpc) {
    super();
  }

  onModuleInit(): void {
    this.service =
      this.client.getService<CatalogServiceClient>('CatalogService');
  }

  async offersFor(
    shopId: number,
    productIds: string[],
  ): Promise<CatalogOffer[]> {
    try {
      const response = await firstValueFrom(
        this.service
          .getShopOffers({ shopId, productIds })
          .pipe(timeout(this.timeoutMs)),
      );
      return (response.offers ?? []).map((offer) => ({
        productId: offer.productId,
        name: offer.name,
        priceInCents: offer.priceInCents,
        active: offer.active,
      }));
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      this.logger.warn(`catalog lookup failed for shop ${shopId}: ${detail}`);
      throw new ServiceUnavailableException('product catalog unavailable');
    }
  }
}
