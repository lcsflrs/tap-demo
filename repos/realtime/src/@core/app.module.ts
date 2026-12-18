import { ApolloDriver, ApolloDriverConfig } from '@nestjs/apollo';
import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { GraphQLModule } from '@nestjs/graphql';
import { join } from 'path';
import {
  AllExceptionsFilter,
  RabbitmqModule,
} from '@tap/kernel/infrastructure';
import { EventStreamModule } from '../application/event-stream/event-stream.module';
import { ServicesHealthModule } from '../application/services-health/services-health.module';
import { EntrypointModule } from '../infrastructure/entrypoint/entrypoint.module';
import { RealtimeAuthModule } from '../infrastructure/auth/realtime-auth.module';
import {
  extractBearer,
  RealtimeJwtVerifier,
} from '../infrastructure/auth/realtime-jwt.verifier';
import { SubscriptionLimiter } from '../infrastructure/ws/subscription-limiter';
import {
  createWsHooks,
  RealtimeGqlContext,
} from '../infrastructure/ws/ws-connection.hooks';
import { HealthResolver } from './health.resolver';

function httpContext(
  verifier: RealtimeJwtVerifier,
  authorization: unknown,
): RealtimeGqlContext {
  const token = extractBearer(authorization);
  return { user: token ? verifier.verify(token) : null };
}

@Module({
  imports: [
    GraphQLModule.forRootAsync<ApolloDriverConfig>({
      driver: ApolloDriver,
      imports: [RealtimeAuthModule],
      inject: [RealtimeJwtVerifier, SubscriptionLimiter],
      useFactory: (
        verifier: RealtimeJwtVerifier,
        limiter: SubscriptionLimiter,
      ): ApolloDriverConfig => {
        const hooks = createWsHooks(verifier, limiter);
        return {
          // Mantém o GraphQL (e o health) respondendo durante o drain do shutdown.
          stopOnApplicationShutdown: true,
          autoSchemaFile: join(process.cwd(), 'src/schema.gql'),
          sortSchema: true,
          // HTTP: usuário do header Authorization (só `health` é público).
          context: ({ req }: { req?: { headers?: Record<string, unknown> } }) =>
            httpContext(verifier, req?.headers?.authorization),
          subscriptions: {
            // JWT no handshake, limites e contexto com o usuário (ADR-013).
            'graphql-ws': {
              onConnect: hooks.onConnect,
              onSubscribe: hooks.onSubscribe,
              onComplete: hooks.onComplete,
              onClose: hooks.onClose,
              context: hooks.context,
            } as never,
          },
          playground: false,
        };
      },
    }),
    RabbitmqModule,
    EventStreamModule,
    ServicesHealthModule,
    EntrypointModule,
  ],
  providers: [
    HealthResolver,
    { provide: APP_FILTER, useClass: AllExceptionsFilter },
  ],
})
export class AppModule {}
