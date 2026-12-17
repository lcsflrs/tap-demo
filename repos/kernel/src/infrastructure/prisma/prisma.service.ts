import { Inject, Injectable, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { PrismaPg } from '@prisma/adapter-pg';
import { PRISMA_MODULE_OPTIONS, PrismaModuleOptions } from './prisma.tokens';

@Injectable()
export class PrismaService implements OnModuleInit, OnApplicationShutdown {
  readonly client: Record<string, unknown>;

  constructor(
    @Inject(PRISMA_MODULE_OPTIONS)
    private readonly options: PrismaModuleOptions,
  ) {
    const { connectionString, schema, Client } = options;
    const adapter = new PrismaPg({ connectionString }, { schema });
    this.client = new Client({ adapter });
  }

  async onModuleInit() {
    const client = this.client as { $connect(): Promise<void> };
    await client.$connect();
  }

  /** Depois de HTTP e gRPC fecharem e de o outbox drenar (US-26). */
  async onApplicationShutdown() {
    const client = this.client as { $disconnect(): Promise<void> };
    await client.$disconnect();
  }
}
