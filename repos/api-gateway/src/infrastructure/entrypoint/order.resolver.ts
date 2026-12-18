import { ForbiddenException, UseGuards } from '@nestjs/common';
import { Args, Mutation, Query, Resolver } from '@nestjs/graphql';
import { CreateOrderInput } from '../../application/order/dto/create-order.input';
import { CreatedOrder } from '../../application/order/dto/created-order.model';
import { OrderModel } from '../../application/order/dto/order.model';
import { CurrentCustomerId } from '../auth/current-customer-id.decorator';
import { GqlAuthGuard } from '../auth/gql-auth.guard';
import { OrderClient } from '../clients/order.client';

@Resolver()
@UseGuards(GqlAuthGuard)
export class OrderResolver {
  constructor(private readonly orderClient: OrderClient) {}

  @Mutation(() => CreatedOrder, {
    description:
      'Delega a criação do pedido ao serviço order, que publica order.created',
  })
  createOrder(
    @CurrentCustomerId() customerId: number,
    @Args('input') input: CreateOrderInput,
  ): Promise<CreatedOrder> {
    if (input.customerId != null && input.customerId !== customerId) {
      throw new ForbiddenException('customerId does not match the token');
    }
    return this.orderClient.createOrder(customerId, input);
  }

  @Query(() => OrderModel, { description: 'Delega busca de pedido ao order' })
  orderById(
    @CurrentCustomerId() customerId: number,
    @Args('id') id: string,
  ): Promise<OrderModel> {
    return this.orderClient.orderById(customerId, id);
  }
}
