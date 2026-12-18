import { Module } from '@nestjs/common';
import { SubscriptionLimiter } from '../ws/subscription-limiter';
import { RealtimeJwtVerifier } from './realtime-jwt.verifier';

@Module({
  providers: [
    {
      provide: RealtimeJwtVerifier,
      useFactory: () => new RealtimeJwtVerifier(),
    },
    {
      provide: SubscriptionLimiter,
      useFactory: () => new SubscriptionLimiter(),
    },
  ],
  exports: [RealtimeJwtVerifier, SubscriptionLimiter],
})
export class RealtimeAuthModule {}
