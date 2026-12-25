import { Injectable } from "@nestjs/common";
import { PrismaClient } from "../../../generated/prisma/client";
import { AuthUserStatus } from "src/domain/model/auth-user-status.enum";
import {
  CompletePendentDataOutcome,
  DocumentTakenError,
  UpsertUserInput,
  UserRecord,
  UserRepository,
} from "src/domain/repositories/user.repository";

/** Falha ao gravar o cadastro, sem a mensagem original (que pode citar dados). */
export class PendentDataWriteError extends Error {
  constructor() {
    super("Could not save pendent data");
    this.name = "PendentDataWriteError";
  }
}

function violatesDocumentUnique(err: unknown): boolean {
  const e = err as {
    code?: string;
    meta?: {
      target?: unknown;
      driverAdapterError?: {
        cause?: { constraint?: { fields?: unknown } };
      };
    };
  };
  if (e?.code !== "P2002") return false;
  const fields =
    e.meta?.driverAdapterError?.cause?.constraint?.fields ?? e.meta?.target;
  return Array.isArray(fields) && fields.includes("document");
}

@Injectable()
export class UserPrismaRepository extends UserRepository {
  constructor(private readonly prisma: PrismaClient) {
    super();
  }

  async existsById(id: number): Promise<boolean> {
    const row = await this.prisma.user.findUnique({
      where: { id },
      select: { id: true },
    });
    return row !== null;
  }

  async findByEmail(email: string): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { email } });
    return row ? this.map(row) : null;
  }

  async upsertByEmail(input: UpsertUserInput): Promise<UserRecord> {
    const email = input.email.toLowerCase().trim();
    const row = await this.prisma.user.upsert({
      where: { email },
      create: {
        email,
        name: input.name.trim(),
        image: input.image ?? null,
        googleSub: input.googleSub ?? null,
        // Sem CPF e telefone ainda (ADR-018).
        status: AuthUserStatus.PENDENT,
      },
      update: {
        name: input.name.trim(),
        ...(input.image !== undefined ? { image: input.image } : {}),
        ...(input.googleSub ? { googleSub: input.googleSub } : {}),
      },
    });
    return this.map(row);
  }

  async findById(id: number): Promise<UserRecord | null> {
    const row = await this.prisma.user.findUnique({ where: { id } });
    return row ? this.map(row) : null;
  }

  async completePendentData(input: {
    id: number;
    document: string;
    phone: string;
  }): Promise<CompletePendentDataOutcome> {
    try {
      // Condicional (ADR-018, decisão 6): só grava enquanto falta dado, então
      // dois envios concorrentes não sobrescrevem um cadastro já concluído.
      const { count } = await this.prisma.user.updateMany({
        where: { id: input.id, OR: [{ document: null }, { phone: null }] },
        data: {
          document: input.document,
          phone: input.phone,
          status: AuthUserStatus.READY,
        },
      });
      return count === 1 ? "COMPLETED" : "ALREADY_COMPLETED";
    } catch (err) {
      if (violatesDocumentUnique(err)) throw new DocumentTakenError();
      throw new PendentDataWriteError();
    }
  }

  private map(row: {
    id: number;
    email: string;
    name: string;
    image: string | null;
    status: string;
    googleSub: string | null;
    document: string | null;
    phone: string | null;
  }): UserRecord {
    return {
      id: row.id,
      email: row.email,
      name: row.name,
      image: row.image,
      status: row.status as AuthUserStatus,
      googleSub: row.googleSub,
      document: row.document,
      phone: row.phone,
    };
  }
}
