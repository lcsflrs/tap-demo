import {
  Args,
  Context,
  registerEnumType,
  Resolver,
  Subscription,
} from '@nestjs/graphql';
import { DomainEventModel } from '../../application/event-stream/dto/domain-event.model';
import { EventStreamService } from '../../application/event-stream/event-stream.service';
import type { DomainEventStreamItem } from '../../application/event-stream/stream-item';
import {
  DomainEventScope,
  DomainEventVariables,
  matchesSubscription,
  viewForScope,
} from '../../application/event-stream/subscription-filter';
import { isMonitorEnabled } from '../ws/monitor-config';
import {
  MonitorDisabledException,
  UnauthenticatedException,
} from '../ws/realtime-errors';
import type { RealtimeGqlContext } from '../ws/ws-connection.hooks';

registerEnumType(DomainEventScope, {
  name: 'DomainEventScope',
  description:
    'MINE: só eventos dos pedidos do usuário, payload redigido. ALL: stream completa (monitor, exige REALTIME_MONITOR_ENABLED).',
});

/**
 * Subscription única do serviço (ADR-013). A conexão já passou pelo JWT no
 * handshake; aqui o escopo decide o que sai:
 *
 * - `scope: MINE` (padrão): só eventos cujo dono é o `customerId` do token,
 *   com payload por allowlist e sem metadata.
 * - `scope: ALL`: stream completa, só com `REALTIME_MONITOR_ENABLED`.
 *
 * `correlationId`, `eventTypes` e `producers` só estreitam o conjunto.
 */
@Resolver()
export class DomainEventResolver {
  private readonly monitorEnabled = isMonitorEnabled();

  constructor(private readonly stream: EventStreamService) {}

  @Subscription(() => DomainEventModel, {
    description:
      'Stream em tempo real de eventos de domínio: os do usuário (MINE) ou todos (ALL, monitor)',
    filter: (
      payload: DomainEventStreamItem,
      variables: DomainEventVariables,
      context: RealtimeGqlContext,
    ) => matchesSubscription(payload, variables, context?.user?.customerId),
    resolve: (payload: DomainEventStreamItem, args: DomainEventVariables) =>
      viewForScope(payload, args.scope),
  })
  domainEvents(
    @Context() ctx: RealtimeGqlContext,
    @Args('scope', {
      type: () => DomainEventScope,
      defaultValue: DomainEventScope.MINE,
    })
    scope: DomainEventScope,
    @Args('correlationId', { nullable: true }) _correlationId?: string,
    @Args('eventTypes', { nullable: true, type: () => [String] })
    _eventTypes?: string[],
    @Args('producers', { nullable: true, type: () => [String] })
    _producers?: string[],
  ) {
    // Defesa em profundidade: o handshake já exige o JWT.
    if (!ctx?.user) throw new UnauthenticatedException();
    if (scope === DomainEventScope.ALL && !this.monitorEnabled) {
      throw new MonitorDisabledException();
    }
    return this.stream.asyncIterator();
  }
}
