import { status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  Inject,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import type {
  CatalogServiceClient,
  ListShopCatalogResponse,
} from '@tap/contracts/inventory/v1';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';
import type { ShopCatalogModel } from '../../application/catalog/dto/shop-catalog.models';

/** Token opcional para trocar o timeout (testes). */
export const INVENTORY_RPC_TIMEOUT_MS = Symbol('INVENTORY_RPC_TIMEOUT_MS');

/** Mesmo timeout do order ao ler o catálogo (ADR-011). */
const DEFAULT_RPC_TIMEOUT_MS = 2_000;

/** Proto3 sem `optional`: texto vazio é "sem valor". */
function orNull(value: string | undefined): string | null {
  return value ? value : null;
}

/**
 * Leitura do catálogo da loja no inventory (ADR-015). Só consulta; o
 * gateway não guarda nem decide nada sobre o catálogo.
 */
@Injectable()
export class InventoryClient implements OnModuleInit {
  private readonly logger = new Logger(InventoryClient.name);
  private catalogService!: CatalogServiceClient;

  constructor(
    @Inject('INVENTORY_GRPC') private readonly client: ClientGrpc,
    @Optional()
    @Inject(INVENTORY_RPC_TIMEOUT_MS)
    private readonly timeoutMs: number = DEFAULT_RPC_TIMEOUT_MS,
  ) {}

  onModuleInit(): void {
    this.catalogService =
      this.client.getService<CatalogServiceClient>('CatalogService');
  }

  async listShopCatalog(shopId: number): Promise<ShopCatalogModel> {
    let response: ListShopCatalogResponse;
    try {
      response = await firstValueFrom(
        this.catalogService
          .listShopCatalog({ shopId })
          .pipe(timeout(this.timeoutMs)),
      );
    } catch (err) {
      throw this.translate(err);
    }
    return {
      categories: (response.categories ?? []).map((category) => ({
        id: category.id,
        title: category.title,
      })),
      products: (response.items ?? []).map((item) => ({
        productId: item.productId,
        name: item.name,
        categoryId: orNull(item.categoryId),
        dosage: orNull(item.dosage),
        containerType: orNull(item.containerType),
        priceInCents: item.priceInCents,
      })),
    };
  }

  /**
   * Fora do ar, lento ou sem resposta: 503. Pedido inválido: 400 com o texto
   * do inventory. O resto: 502 sem ecoar o detalhe do servidor.
   */
  private translate(err: unknown): Error {
    if (err instanceof TimeoutError) {
      this.logger.warn(
        `inventory.listShopCatalog → no response in ${this.timeoutMs} ms`,
      );
      return new ServiceUnavailableException('catalog unavailable');
    }
    const grpcError = asGrpcError(err);
    if (grpcError) {
      this.logger.warn(
        `inventory.listShopCatalog → upstream gRPC error [${grpcError.code}]: ${grpcError.message}`,
      );
      if (
        grpcError.code === status.UNAVAILABLE ||
        grpcError.code === status.DEADLINE_EXCEEDED
      ) {
        return new ServiceUnavailableException('catalog unavailable');
      }
      if (grpcError.code === status.INVALID_ARGUMENT) {
        return new BadRequestException(grpcError.message);
      }
      return new BadGatewayException('catalog lookup failed');
    }
    this.logger.error(
      `inventory.listShopCatalog → unexpected error: ${err instanceof Error ? err.message : String(err)}`,
      err instanceof Error ? err.stack : undefined,
    );
    return new BadGatewayException('catalog lookup failed');
  }
}

function asGrpcError(err: unknown): { code: number; message: string } | null {
  if (typeof err !== 'object' || err === null) return null;
  const candidate = err as {
    code?: unknown;
    details?: string;
    message?: string;
  };
  if (typeof candidate.code !== 'number') return null;
  // `details` é o texto do servidor; `message` do grpc-js vem prefixado.
  return {
    code: candidate.code,
    message: candidate.details || candidate.message || 'Unknown gRPC error',
  };
}
