import { NotFoundException } from '@nestjs/common';
import { IQuery, IQueryHandler, QueryHandler } from '@nestjs/cqrs';
import { Id } from '@tap/kernel/domain';
import { FichaRepository } from 'src/domain/repositories/ficha.repository';
import { OrderRepository } from 'src/domain/repositories/order.repository';
import { FichaView, fichaViewWithOrder } from '../ficha-view';

export class FichaByIdQuery implements IQuery {
  constructor(
    public readonly id: string,
    /** Dono, tirado do JWT pelo gateway. */
    public readonly customerId: number,
  ) {}
}

/**
 * Ficha do próprio cliente. Alheia, inexistente ou sem dono respondem o
 * mesmo `NOT_FOUND`, sem ecoar o id (como o `orderById`, US-21).
 */
@QueryHandler(FichaByIdQuery)
export class FichaByIdHandler implements IQueryHandler<
  FichaByIdQuery,
  FichaView
> {
  constructor(
    private readonly fichas: FichaRepository,
    private readonly orders: OrderRepository,
  ) {}

  async execute(query: FichaByIdQuery): Promise<FichaView> {
    const notFound = new NotFoundException('FICHA_NOT_FOUND');
    if (
      !query.id?.trim() ||
      !Number.isInteger(query.customerId) ||
      query.customerId <= 0
    ) {
      throw notFound;
    }
    const ficha = await this.fichas.findById(new Id(query.id));
    if (!ficha || ficha.customerId.toJSON() !== String(query.customerId)) {
      throw notFound;
    }
    return fichaViewWithOrder(ficha, this.orders, new Date());
  }
}
