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
};

/**
 * Códigos OTP por e-mail. As operações de verificação são statements
 * atômicos (`updateMany` condicional), seguros sem transação (ADR-012).
 */
export abstract class EmailOtpStore {
  /** Último código não consumido do e-mail (pode estar expirado). */
  abstract latestActive(email: string): Promise<EmailOtpRecord | null>;
  abstract create(data: NewEmailOtp): Promise<EmailOtpRecord>;
  /** Consome os outros códigos ativos do e-mail (após entregar o novo). */
  abstract invalidateOthers(email: string, keepId: string): Promise<void>;
  /** Remove um código que não foi entregue. */
  abstract delete(id: string): Promise<void>;
  /** Conta uma tentativa se ainda há saldo e o código está ativo. */
  abstract reserveAttempt(id: string, maxAttempts: number): Promise<boolean>;
  /** Consome o código; `false` se outro verify já o consumiu. */
  abstract consume(id: string): Promise<boolean>;
}
