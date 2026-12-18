import { QueryBus } from '@nestjs/cqrs';
import { Args, Query, Resolver } from '@nestjs/graphql';
import { EventTimelineQuery } from 'src/application/event-log/queries/event-timeline.handler';
import { EventLogEntry } from '@tap/kernel/application';
// O GraphQL do order é debug (ADR-003): lê sem dono, atrás do bind interno.
import { ANY_READER } from 'src/application/@shared/order-read-scope';

@Resolver()
export class EventTimelineResolver {
  constructor(private readonly queryBus: QueryBus) {}

  @Query(() => [EventLogEntry], {
    description:
      'Lista eventos do fluxo em ordem cronológica a partir do outbox (correlationId)',
  })
  eventTimeline(
    @Args('correlationId') correlationId: string,
  ): Promise<EventLogEntry[]> {
    return this.queryBus.execute(
      new EventTimelineQuery(correlationId, ANY_READER),
    );
  }
}
