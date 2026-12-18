export type EmailOtpRecord = {
  id: string;
  email: string;
  fullName: string;
  codeHash: string;
  expiresAt: Date;
  attempts: number;
  createdAt: Date;
};

export type NewEmailOtp = {
  email: string;
  fullName: string;
  codeHash: string;
  expiresAt: Date;
  requestIpHash: string | null;
};

export type OtpRequestKey = { email: string } | { ipHash: string };

/**
 * Códigos OTP por e-mail. As operações de verificação são statements
 * atômicos (`updateMany` condicional), seguros sem transação (ADR-012).
 */
export abstract class EmailOtpStore {
  /**
   * Serializa pedidos concorrentes das chaves dadas até o fim da transação
   * corrente (advisory lock). Exige estar dentro de uma transação.
   */
  abstract lockRequests(keys: OtpRequestKey[]): Promise<void>;
  /** Pedidos (linhas criadas) da chave desde `since`. */
  abstract countRequestsSince(key: OtpRequestKey, since: Date): Promise<number>;
  /** Último código não consumido do e-mail (pode estar expirado). */
  abstract latestActive(email: string): Promise<EmailOtpRecord | null>;
  abstract create(data: NewEmailOtp): Promise<EmailOtpRecord>;
  /**
   * Consome os códigos ativos do e-mail anteriores ao entregue (após a
   * entrega). Os gravados depois dele ficam: são de pedidos mais novos.
   */
  abstract invalidateOthers(
    email: string,
    keepId: string,
    createdBefore: Date,
  ): Promise<void>;
  /** Conta uma tentativa se ainda há saldo e o código está ativo. */
  abstract reserveAttempt(id: string, maxAttempts: number): Promise<boolean>;
  /** Consome o código; `false` se outro verify já o consumiu. */
  abstract consume(id: string): Promise<boolean>;
}
