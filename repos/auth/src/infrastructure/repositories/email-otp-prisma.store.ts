import { TransactionHost } from "@nestjs-cls/transactional";
import type { TransactionalAdapterPrisma } from "@nestjs-cls/transactional-adapter-prisma";
import { Injectable } from "@nestjs/common";
import {
  EmailOtpRecord,
  EmailOtpStore,
  NewEmailOtp,
  OtpRequestKey,
} from "src/application/auth/ports/email-otp-store";
import type { PrismaClient } from "../../../generated/prisma/client";

/**
 * `txHost.tx` é a transação corrente quando houver; fora de uma, é o client
 * comum e cada statement faz autocommit (o verify roda assim, ADR-012).
 */
@Injectable()
export class EmailOtpPrismaStore extends EmailOtpStore {
  constructor(
    private readonly txHost: TransactionHost<
      TransactionalAdapterPrisma<PrismaClient>
    >,
  ) {
    super();
  }

  async lockRequests(keys: OtpRequestKey[]): Promise<void> {
    // Ordem fixa para dois pedidos com as mesmas chaves não travarem um ao outro.
    const names = keys.map(lockName).sort();
    for (const name of names) {
      await this.txHost.tx
        .$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${name}))`;
    }
  }

  countRequestsSince(key: OtpRequestKey, since: Date): Promise<number> {
    const where =
      "email" in key
        ? { email: key.email, createdAt: { gte: since } }
        : { requestIpHash: key.ipHash, createdAt: { gte: since } };
    return this.txHost.tx.emailOtp.count({ where });
  }

  latestActive(email: string): Promise<EmailOtpRecord | null> {
    return this.txHost.tx.emailOtp.findFirst({
      where: { email, consumedAt: null },
      orderBy: { createdAt: "desc" },
    });
  }

  create(data: NewEmailOtp): Promise<EmailOtpRecord> {
    return this.txHost.tx.emailOtp.create({ data });
  }

  async invalidateOthers(
    email: string,
    keepId: string,
    createdBefore: Date,
  ): Promise<void> {
    await this.txHost.tx.emailOtp.updateMany({
      where: {
        email,
        consumedAt: null,
        id: { not: keepId },
        createdAt: { lt: createdBefore },
      },
      data: { consumedAt: new Date() },
    });
  }

  async reserveAttempt(id: string, maxAttempts: number): Promise<boolean> {
    const { count } = await this.txHost.tx.emailOtp.updateMany({
      where: { id, consumedAt: null, attempts: { lt: maxAttempts } },
      data: { attempts: { increment: 1 } },
    });
    return count === 1;
  }

  async consume(id: string): Promise<boolean> {
    const { count } = await this.txHost.tx.emailOtp.updateMany({
      where: { id, consumedAt: null },
      data: { consumedAt: new Date() },
    });
    return count === 1;
  }
}

function lockName(key: OtpRequestKey): string {
  return "email" in key ? `otp-email:${key.email}` : `otp-ip:${key.ipHash}`;
}
