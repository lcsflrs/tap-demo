import { UseGuards } from '@nestjs/common';
import { Args, Query, Resolver } from '@nestjs/graphql';
import { EventLogEntry } from '../../application/event-log/dto/event-log-entry.model';
import { CurrentCustomerId } from '../auth/current-customer-id.decorator';
import { GqlAuthGuard } from '../auth/gql-auth.guard';
import { OrderClient } from '../clients/order.client';

@Resolver()
@UseGuards(GqlAuthGuard)
export class EventTimelineResolver {
  constructor(private readonly orderClient: OrderClient) {}

  @Query(() => [EventLogEntry], {
    description:
      'Lista eventos do fluxo em ordem cronológica, delegando ao serviço order',
  })
  /** Só o fluxo dos pedidos do cliente do token; alheio ou inexistente: `[]`. */
  eventTimeline(
    @CurrentCustomerId() customerId: number,
    @Args('correlationId') correlationId: string,
  ): Promise<EventLogEntry[]> {
    return this.orderClient.eventTimeline(customerId, correlationId);
  }
}
