import { Logger } from "@nestjs/common";
import { isDevEnv } from "src/application/auth/config/runtime-env";
import { EmailSender, OtpEmail } from "src/application/auth/ports/email-sender";

/**
 * Loga o código em vez de enviar. Único ponto que escreve o código no log, e
 * só existe em development/test (ADR-012).
 */
export class LogEmailSender extends EmailSender {
  private readonly logger = new Logger(LogEmailSender.name);

  constructor(env: NodeJS.ProcessEnv = process.env) {
    super();
    if (!isDevEnv(env)) {
      throw new Error(
        "AUTH_EMAIL_TRANSPORT=log só é permitido em development/test",
      );
    }
  }

  async sendOtp(mail: OtpEmail): Promise<void> {
    this.logger.log(
      `OTP para ${mail.to}: ${mail.code} (vale ${mail.expiresInSeconds}s)`,
    );
  }
}
