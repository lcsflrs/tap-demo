import { createHash, randomInt, timingSafeEqual } from "node:crypto";
import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { resolveFixedOtpCode, resolveSecret } from "../config/runtime-env";
import { EmailOtpStore } from "../ports/email-otp-store";
import { EmailSender } from "../ports/email-sender";

const DEFAULT_TTL_SECONDS = 600;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RESEND_COOLDOWN_SECONDS = 30;
export const EXAMPLE_OTP_PEPPER = "dev-otp-pepper-change-me";

/** Código gravado e ainda não entregue (o handler envia depois do commit). */
export type PreparedOtp = {
  otpId: string;
  email: string;
  fullName: string;
  code: string;
  expiresInSeconds: number;
};

/** Código do pedido: o fixo (só dev/test, ADR-012) ou aleatório de 6 dígitos. */
export function issueOtpCode(fixedCode: string | null): string {
  return fixedCode ?? String(randomInt(0, 1_000_000)).padStart(6, "0");
}

@Injectable()
export class OtpService {
  // Lidos no construtor: configuração inválida impede o boot (ADR-012).
  private readonly pepper = resolveSecret(
    "AUTH_OTP_PEPPER",
    EXAMPLE_OTP_PEPPER,
  );
  private readonly fixedCode = resolveFixedOtpCode();

  private readonly logger = new Logger(OtpService.name);

  constructor(
    private readonly store: EmailOtpStore,
    private readonly emailSender: EmailSender,
  ) {}

  get ttlSeconds(): number {
    return Number(process.env.AUTH_OTP_TTL_SECONDS ?? DEFAULT_TTL_SECONDS);
  }

  private get maxAttempts(): number {
    return Number(process.env.AUTH_OTP_MAX_ATTEMPTS ?? DEFAULT_MAX_ATTEMPTS);
  }

  private get resendCooldownSeconds(): number {
    return Number(
      process.env.AUTH_OTP_RESEND_COOLDOWN_SECONDS ??
        DEFAULT_RESEND_COOLDOWN_SECONDS,
    );
  }

  /**
   * Grava um código novo (chamado dentro da transação do handler). Os
   * códigos anteriores continuam válidos até a entrega deste (ADR-012).
   */
  async prepare(email: string, fullName: string): Promise<PreparedOtp> {
    const normalizedEmail = email.toLowerCase().trim();
    this.assertEmail(normalizedEmail);
    const name = fullName.trim();
    if (!name) {
      throw new BadRequestException("fullName is required");
    }

    const latest = await this.store.latestActive(normalizedEmail);

    if (latest) {
      const elapsedMs = Date.now() - latest.createdAt.getTime();
      if (elapsedMs < this.resendCooldownSeconds * 1000) {
        throw new HttpException(
          "Please wait before requesting another code",
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    const code = issueOtpCode(this.fixedCode);
    const expiresAt = new Date(Date.now() + this.ttlSeconds * 1000);

    const created = await this.store.create({
      email: normalizedEmail,
      fullName: name,
      codeHash: this.hash(code),
      expiresAt,
    });

    return {
      otpId: created.id,
      email: normalizedEmail,
      fullName: name,
      code,
      expiresInSeconds: this.ttlSeconds,
    };
  }

  /**
   * Envia o código já gravado (fora de transação). Falha: apaga o código para
   * não travar o cooldown e responde 503; nunca sucesso silencioso (AC3).
   * Sucesso: só então invalida os códigos anteriores do e-mail.
   */
  async deliver(prepared: PreparedOtp): Promise<{ expiresInSeconds: number }> {
    try {
      await this.emailSender.sendOtp({
        to: prepared.email,
        fullName: prepared.fullName,
        code: prepared.code,
        expiresInSeconds: prepared.expiresInSeconds,
      });
    } catch (err) {
      await this.store.delete(prepared.otpId).catch((cleanupErr: unknown) => {
        this.logger.error(
          `não apagou o OTP ${prepared.otpId} após falha de envio: ${String(cleanupErr)}`,
        );
      });
      this.logger.warn(
        `OTP não entregue: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException(
        "Could not send the code, try again shortly",
      );
    }
    await this.store.invalidateOthers(prepared.email, prepared.otpId);
    return { expiresInSeconds: prepared.expiresInSeconds };
  }

  /**
   * Verificação atômica (ADR-012, AC5). Precisa rodar **fora** de transação:
   * a tentativa reservada tem que persistir mesmo quando a resposta é 400.
   */
  async verify(
    email: string,
    code: string,
  ): Promise<{ email: string; fullName: string }> {
    const normalizedEmail = email.toLowerCase().trim();
    this.assertEmail(normalizedEmail);

    const otp = await this.store.latestActive(normalizedEmail);
    if (!otp || otp.expiresAt.getTime() <= Date.now()) {
      throw new BadRequestException("Invalid or expired code");
    }
    if (otp.attempts >= this.maxAttempts) {
      throw this.tooManyAttempts();
    }

    // Reserva a tentativa antes de comparar: verifies em paralelo não passam
    // do teto, e a tentativa certa também conta.
    if (!(await this.store.reserveAttempt(otp.id, this.maxAttempts))) {
      if (otp.attempts + 1 >= this.maxAttempts) throw this.tooManyAttempts();
      throw new BadRequestException("Invalid or expired code");
    }

    if (!this.hashesMatch(this.hash(code.trim()), otp.codeHash)) {
      throw new BadRequestException("Invalid or expired code");
    }

    // Só um verify consome: o outro, com o mesmo código, recebe 400.
    if (!(await this.store.consume(otp.id))) {
      throw new BadRequestException("Invalid or expired code");
    }

    return { email: normalizedEmail, fullName: otp.fullName };
  }

  private tooManyAttempts(): HttpException {
    return new HttpException(
      "Too many invalid attempts",
      HttpStatus.TOO_MANY_REQUESTS,
    );
  }

  private assertEmail(email: string): void {
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw new BadRequestException("Invalid email");
    }
  }

  private hash(code: string): string {
    return createHash("sha256").update(`${this.pepper}:${code}`).digest("hex");
  }

  private hashesMatch(a: string, b: string): boolean {
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    if (left.length !== right.length) return false;
    return timingSafeEqual(left, right);
  }
}
