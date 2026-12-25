import { AuthUserStatus } from "../model/auth-user-status.enum";

export type UserRecord = {
  id: number;
  email: string;
  name: string;
  image: string | null;
  /** Coluna em sincronia; quem decide é `statusOf` (ADR-018). */
  status: AuthUserStatus;
  googleSub: string | null;
  /** CPF, 11 dígitos. Nunca em log (ADR-018). */
  document: string | null;
  phone: string | null;
};

/** CPF já usado por outra conta. Mensagem fixa: nunca leva o CPF. */
export class DocumentTakenError extends Error {
  constructor() {
    super("Document already in use");
    this.name = "DocumentTakenError";
  }
}

/** Resultado da gravação condicional (ADR-018, decisão 6). */
export type CompletePendentDataOutcome = "COMPLETED" | "ALREADY_COMPLETED";

export type UpsertUserInput = {
  email: string;
  name: string;
  image?: string | null;
  googleSub?: string | null;
};

export abstract class UserRepository {
  abstract existsById(id: number): Promise<boolean>;
  abstract findByEmail(email: string): Promise<UserRecord | null>;
  abstract upsertByEmail(input: UpsertUserInput): Promise<UserRecord>;
  abstract findById(id: number): Promise<UserRecord | null>;
  /**
   * Grava CPF e telefone só enquanto falta algum dado. Lança
   * `DocumentTakenError` quando o CPF é de outra conta.
   */
  abstract completePendentData(input: {
    id: number;
    document: string;
    phone: string;
  }): Promise<CompletePendentDataOutcome>;
}
