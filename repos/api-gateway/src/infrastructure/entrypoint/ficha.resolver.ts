import { UseGuards } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import {
  CreateFichaInput,
  FichaModel,
  RedeemFichaInput,
  RedeemedFichaModel,
} from '../../application/ficha/dto/ficha.models';
import { CurrentCustomerId } from '../auth/current-customer-id.decorator';
import { GqlAuthGuard } from '../auth/gql-auth.guard';
import { OperatorGuard } from '../auth/operator.guard';
import { OrderClient } from '../clients/order.client';

/** Ficha do checkout e leitura no balcão (US-30b, ADR-016). */
@Resolver()
@UseGuards(GqlAuthGuard)
export class FichaResolver {
  constructor(private readonly orderClient: OrderClient) {}

  @Mutation(() => FichaModel, {
    description:
      'Gera a ficha do checkout com itens e preço congelados; o dono é o do token',
  })
  createFicha(
    @CurrentCustomerId() customerId: number,
    @Args('input') input: CreateFichaInput,
  ): Promise<FichaModel> {
    return this.orderClient.createFicha(customerId, input);
  }

  @Query(() => FichaModel, { description: 'Ficha do próprio cliente' })
  ficha(
    @CurrentCustomerId() customerId: number,
    @Args('id') id: string,
  ): Promise<FichaModel> {
    return this.orderClient.ficha(customerId, id);
  }

  @Mutation(() => RedeemedFichaModel, {
    description:
      'Leitura no balcão: cria o pedido e dispara a saga. Só operador (claim operator).',
  })
  @UseGuards(OperatorGuard)
  redeemFicha(
    @CurrentCustomerId() operatorId: number,
    @Args('input') input: RedeemFichaInput,
  ): Promise<RedeemedFichaModel> {
    return this.orderClient.redeemFicha(String(operatorId), input);
  }

  @Query(() => RedeemedFichaModel, {
    description:
      'Consulta do balcão, só leitura: itens e estado do pedido de uma ficha lida. Só operador.',
  })
  @UseGuards(OperatorGuard)
  counterFicha(
    @Args('input') input: RedeemFichaInput,
  ): Promise<RedeemedFichaModel> {
    return this.orderClient.counterFicha(input);
  }
}
