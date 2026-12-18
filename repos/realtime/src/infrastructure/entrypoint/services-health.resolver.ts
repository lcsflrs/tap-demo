import { Context, Query, Resolver, Subscription } from '@nestjs/graphql';
import { ServiceHealthModel } from '../../application/services-health/dto/service-health.model';
import { ServicesHealthService } from '../../application/services-health/services-health.service';
import { UnauthenticatedException } from '../ws/realtime-errors';
import type { RealtimeGqlContext } from '../ws/ws-connection.hooks';

type ServicesHealthPayload = { servicesHealth: ServiceHealthModel };

@Resolver()
export class ServicesHealthResolver {
  constructor(private readonly state: ServicesHealthService) {}

  @Query(() => [ServiceHealthModel], {
    description:
      'Snapshot do health de todos os serviços observados pelo realtime',
  })
  // Exige usuário também por HTTP (ADR-013); só `health` é público.
  servicesHealth(@Context() ctx: RealtimeGqlContext): ServiceHealthModel[] {
    if (!ctx?.user) throw new UnauthenticatedException();
    return this.state.snapshot();
  }

  @Subscription(() => ServiceHealthModel, {
    description:
      'Stream de atualizações de health (emite a cada poll de qualquer serviço)',
    resolve: (payload: ServicesHealthPayload) => payload.servicesHealth,
  })
  serviceHealthChanged(@Context() ctx: RealtimeGqlContext) {
    if (!ctx?.user) throw new UnauthenticatedException();
    return this.state.asyncIterator();
  }
}
