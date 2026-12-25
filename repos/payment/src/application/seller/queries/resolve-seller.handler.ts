import {
  BadRequestException,
  GatewayTimeoutException,
  NotFoundException,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { canReceiveOnlineCharges } from 'src/domain/model/seller-eligibility';
import { SellerEligibilityGateway } from 'src/domain/repositories/seller-eligibility.gateway';
import { SellerRepository } from 'src/domain/repositories/seller.repository';

export class ResolveSellerQuery implements IQuery {
  constructor(
    readonly sellerId: string,
    readonly deadline?: number,
  ) {}
}

export type ResolvedSeller = { sellerId: string };

@QueryHandler(ResolveSellerQuery)
export class ResolveSellerHandler implements IQueryHandler<
  ResolveSellerQuery,
  ResolvedSeller
> {
  constructor(
    private readonly sellers: SellerRepository,
    private readonly eligibility: SellerEligibilityGateway,
  ) {}

  async execute(query: ResolveSellerQuery): Promise<ResolvedSeller> {
    // O ID interno é o UUID emitido por payment. Nunca aceitar um documento
    // como identificador nem usar a entrada diretamente na URL do provedor.
    if (
      typeof query.sellerId !== 'string' ||
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        query.sellerId,
      )
    ) {
      throw new BadRequestException('Invalid sellerId');
    }
    const sellerId = new Id(query.sellerId.toLowerCase());
    const configured = Number(process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS);
    const limit =
      Number.isInteger(configured) && configured > 0 && configured <= 2147483647
        ? configured
        : 5000;
    const budget = Math.min(limit, (query.deadline ?? Infinity) - Date.now());
    if (budget <= 0)
      throw new GatewayTimeoutException('Seller resolution timed out');

    // Um só prazo para a leitura local, autenticação e consulta remota.
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        reject(new GatewayTimeoutException('Seller resolution timed out'));
        abort.abort();
      }, budget);
    });
    try {
      return await Promise.race([
        this.resolve(sellerId, abort.signal),
        timeout,
      ]);
    } catch (error) {
      if (
        error instanceof NotFoundException ||
        error instanceof PreconditionFailedException ||
        error instanceof GatewayTimeoutException
      ) {
        throw error;
      }
      // Nenhum detalhe de persistência, credencial ou resposta externa cruza o gRPC.
      throw new ServiceUnavailableException('Seller resolution unavailable');
    } finally {
      clearTimeout(timer);
    }
  }

  private async resolve(
    sellerId: Id,
    signal: AbortSignal,
  ): Promise<ResolvedSeller> {
    const reference = await this.sellers.findForResolution(sellerId);
    signal.throwIfAborted();
    if (!reference) throw new NotFoundException('Seller not found');
    if (
      !reference.providerSellerId ||
      !reference.providerScope.equals(this.eligibility.scope)
    ) {
      throw new PreconditionFailedException(
        'Seller is not eligible for charges',
      );
    }

    const current = await this.eligibility.lookup(
      reference.providerSellerId,
      signal,
    );
    if (!current || !canReceiveOnlineCharges(current)) {
      throw new PreconditionFailedException(
        'Seller is not eligible for charges',
      );
    }
    return { sellerId: sellerId.toJSON() };
  }
}
