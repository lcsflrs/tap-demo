import {
  BadRequestException,
  NotFoundException,
  PreconditionFailedException,
} from '@nestjs/common';
import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { FichaRepository } from 'src/domain/repositories/ficha.repository';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { normalizeFichaCode } from '../ficha-code';
import { CounterFichaView, redeemedCounterView } from '../ficha-view';

export class CounterFichaQuery implements IQuery {
  constructor(
    /** Código lido do QR ou digitado no balcão. */
    public readonly code: string,
    /** Loja do balcão: ficha de outra loja é recusada. */
    public readonly shopId: number,
  ) {}
}

/**
 * Consulta do balcão, só leitura (ADR-016): o que entregar e o estado do
 * pedido de uma ficha já lida. O operador entrega só em `COMPLETED`.
 */
@QueryHandler(CounterFichaQuery)
export class CounterFichaHandler implements IQueryHandler<
  CounterFichaQuery,
  CounterFichaView
> {
  constructor(
    private readonly fichas: FichaRepository,
    private readonly orders: OrderRepository,
  ) {}

  async execute(query: CounterFichaQuery): Promise<CounterFichaView> {
    const code = normalizeFichaCode(query.code ?? '');
    if (!code) throw new BadRequestException('invalid ficha code');
    if (!Number.isInteger(query.shopId) || query.shopId <= 0) {
      throw new BadRequestException('shopId must be a positive integer');
    }
    const ficha = await this.fichas.findByCode(code);
    if (!ficha) throw new NotFoundException('FICHA_NOT_FOUND');
    // Loja antes do estado: o balcão não descobre fichas de outra loja.
    if (!ficha.shopId.equals(new Id(String(query.shopId)))) {
      throw new PreconditionFailedException('FICHA_WRONG_SHOP');
    }
    if (!ficha.isRedeemed) {
      throw new PreconditionFailedException('FICHA_NOT_REDEEMED');
    }
    return redeemedCounterView(ficha, query.shopId, this.orders, true);
  }
}
