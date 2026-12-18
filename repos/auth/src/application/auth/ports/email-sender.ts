export type OtpEmail = {
  to: string;
  fullName: string;
  code: string;
  expiresInSeconds: number;
};

/** Falha definitiva de entrega (depois das tentativas do adapter). */
export class EmailDeliveryError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "EmailDeliveryError";
  }
}

/** Envio do código OTP (ADR-012). Lança `EmailDeliveryError` se não entregar. */
export abstract class EmailSender {
  abstract sendOtp(mail: OtpEmail): Promise<void>;
}
