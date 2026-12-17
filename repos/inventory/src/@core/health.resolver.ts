import {
  Field,
  GraphQLISODateTime,
  Int,
  ObjectType,
  Query,
  Resolver,
} from '@nestjs/graphql';
import {
  OutboxHealth,
  RabbitmqService,
  ShutdownCoordinator,
} from '@tap/kernel/infrastructure';
import { PrismaClient } from '../../generated/prisma/client';

@ObjectType('HealthDependency')
export class HealthDependencyModel {
  @Field({ description: "ex.: 'rabbitmq', 'postgres'" })
  name: string;

  @Field({ description: "'up' | 'down'" })
  status: string;

  @Field({ nullable: true, description: 'Mensagem de erro quando down' })
  details: string | null;
}

@ObjectType('Health')
export class HealthModel {
  @Field({ description: "Nome canônico do serviço (ex.: 'order')" })
  service: string;

  @Field({
    description:
      "'ok' se todas as dependências estão up, 'degraded' caso contrário, 'draining' durante o shutdown",
  })
  status: string;

  @Field(() => [HealthDependencyModel])
  dependencies: HealthDependencyModel[];

  @Field(() => Int, { description: 'Uptime do processo em segundos' })
  uptimeSeconds: number;

  @Field(() => GraphQLISODateTime)
  checkedAt: Date;

  @Field(() => Int, {
    nullable: true,
    description:
      'Profundidade da DLQ terminal (tap-eda.dlq). Null quando não foi possível consultar o broker.',
  })
  dlqDepth: number | null;

  @Field(() => Int, {
    nullable: true,
    description:
      'Linhas da outbox em FAILED (esgotaram as tentativas; só saem por replay). Null quando a consulta falhou.',
  })
  outboxFailed: number | null;

  @Field(() => Int, {
    nullable: true,
    description:
      'Linhas da outbox PENDING, ou CLAIMED, há mais que OUTBOX_STALE_PENDING_MS. Null quando a consulta falhou.',
  })
  outboxStalePending: number | null;
}

@Resolver()
export class HealthResolver {
  private readonly serviceName = 'inventory';

  constructor(
    private readonly rabbit: RabbitmqService,
    private readonly prisma: PrismaClient,
    private readonly outbox: OutboxHealth,
    private readonly shutdown: ShutdownCoordinator,
  ) {}

  @Query(() => HealthModel, { description: 'Health check do serviço' })
  async health(): Promise<HealthModel> {
    const dependencies: HealthDependencyModel[] = [
      {
        name: 'rabbitmq',
        status: this.rabbit.isConnected() ? 'up' : 'down',
        details: null,
      },
      await this.checkPostgres(),
    ];

    const outbox = await this.outbox.snapshot();
    const status = this.shutdown.isDraining()
      ? 'draining'
      : dependencies.every((d) => d.status === 'up')
        ? 'ok'
        : 'degraded';

    return {
      service: this.serviceName,
      status,
      dependencies,
      uptimeSeconds: Math.floor(process.uptime()),
      checkedAt: new Date(),
      dlqDepth: await this.rabbit.dlqDepth(),
      outboxFailed: outbox.failed,
      outboxStalePending: outbox.stalePending,
    };
  }

  private async checkPostgres(): Promise<HealthDependencyModel> {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      return { name: 'postgres', status: 'up', details: null };
    } catch (err) {
      return {
        name: 'postgres',
        status: 'down',
        details: err instanceof Error ? err.message : String(err),
      };
    }
  }
}
