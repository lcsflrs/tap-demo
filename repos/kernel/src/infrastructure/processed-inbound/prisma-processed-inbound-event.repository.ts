import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterPrisma } from '@nestjs-cls/transactional-adapter-prisma';
import { Injectable } from '@nestjs/common';
import { ProcessedInboundEventRepository } from '../../domain/processed-inbound/processed-inbound-event.repository';
import { KernelPrismaTransaction } from '../prisma/prisma-delegates';

@Injectable()
export class PrismaProcessedInboundEventRepository extends ProcessedInboundEventRepository {
  private get txHost(): TransactionHost<TransactionalAdapterPrisma> {
    return TransactionHost.getInstance();
  }

  /**
   * `ON CONFLICT DO NOTHING`: a duplicata devolve `false` sem erro. Um INSERT
   * que viola a unique aborta a transação no Postgres, e o handler não
   * conseguiria nem ler o resultado já gravado.
   */
  async tryMarkProcessed(eventId: string, eventType: string): Promise<boolean> {
    const tx = this.txHost.tx as KernelPrismaTransaction;
    const { count } = await tx.processedInboundEvent.createMany({
      data: [{ eventId, eventType }],
      skipDuplicates: true,
    });
    return count === 1;
  }
}
