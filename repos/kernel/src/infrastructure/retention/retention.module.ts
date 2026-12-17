import { DynamicModule, Module } from '@nestjs/common';
import type { RetentionTargetFactory } from './retention-target';
import { RETENTION_TARGETS, RetentionService } from './retention.service';

/**
 * Job de retenção (ADR-010). Os alvos são fábricas: a janela é lida da env na
 * criação do provider, depois do `dotenv/config` do `main.ts`.
 */
@Module({})
export class RetentionModule {
  static forRoot(targets: RetentionTargetFactory[]): DynamicModule {
    return {
      module: RetentionModule,
      providers: [
        {
          provide: RETENTION_TARGETS,
          useFactory: () => targets.map((target) => target()),
        },
        RetentionService,
      ],
    };
  }
}
