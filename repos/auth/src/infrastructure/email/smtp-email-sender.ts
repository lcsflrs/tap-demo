import { Logger } from "@nestjs/common";
import { createTransport, type Transporter } from "nodemailer";
import {
  EmailDeliveryError,
  EmailSender,
  OtpEmail,
} from "src/application/auth/ports/email-sender";
import { renderOtpEmail } from "./otp-email-template";

export type SmtpSenderOptions = {
  url: string;
  from: string;
  /** Exige STARTTLS em `smtp://` (fora de dev, ADR-012). */
  requireTls: boolean;
  /** Timeout de conexão, saudação e socket, por tentativa. */
  timeoutMs?: number;
  attempts?: number;
  backoffMs?: number;
  /** Prazo total do envio, tentativas incluídas (abaixo dos 10 s do gateway). */
  deadlineMs?: number;
};

/**
 * Envio por SMTP (nodemailer). Os timeouts do nodemailer medem inatividade,
 * não duração: um servidor lento em cada comando passaria deles. Por isso há
 * um prazo total (`deadlineMs`, 8 s), abaixo do timeout do gateway para o
 * auth (10 s). A URL carrega credencial e nunca vai para o log.
 */
export class SmtpEmailSender extends EmailSender {
  private readonly logger = new Logger(SmtpEmailSender.name);
  private readonly transport: Transporter;
  private readonly attempts: number;
  private readonly backoffMs: number;
  private readonly deadlineMs: number;

  constructor(private readonly options: SmtpSenderOptions) {
    super();
    const timeoutMs = options.timeoutMs ?? 2_500;
    this.attempts = options.attempts ?? 2;
    this.backoffMs = options.backoffMs ?? 300;
    this.deadlineMs = options.deadlineMs ?? 8_000;
    // `url` nas opções do transporte (não como 1º argumento): assim os
    // timeouts valem para a conexão, e não viram defaults da mensagem.
    this.transport = createTransport({
      url: options.url,
      requireTLS: options.requireTls,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
  }

  async sendOtp(mail: OtpEmail): Promise<void> {
    const { subject, text, html } = renderOtpEmail(mail);
    const deadline = Date.now() + this.deadlineMs;
    let lastError: unknown;
    for (let attempt = 1; attempt <= this.attempts; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([
          this.transport.sendMail({
            from: this.options.from,
            to: mail.to,
            subject,
            text,
            html,
          }),
          new Promise<never>((_, reject) => {
            timer = setTimeout(
              () => reject(new Error("prazo total do envio esgotado")),
              remaining,
            );
          }),
        ]);
        return;
      } catch (err) {
        lastError = err;
        this.logger.warn(
          `envio do OTP falhou (tentativa ${attempt}/${this.attempts}): ${err instanceof Error ? err.message : String(err)}`,
        );
        if (attempt < this.attempts) {
          await new Promise((r) => setTimeout(r, this.backoffMs * attempt));
        }
      } finally {
        clearTimeout(timer);
      }
    }
    throw new EmailDeliveryError("OTP email could not be delivered", {
      cause: lastError,
    });
  }
}
