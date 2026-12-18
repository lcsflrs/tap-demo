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
import { EmailOtpStore, OtpRequestKey } from "../ports/email-otp-store";
import { EmailSender } from "../ports/email-sender";
import { normalizeClientIp } from "./client-ip";

const DEFAULT_TTL_SECONDS = 600;
const DEFAULT_MAX_ATTEMPTS = 5;
const DEFAULT_RESEND_COOLDOWN_SECONDS = 30;
export const EXAMPLE_OTP_PEPPER = "dev-otp-pepper-change-me";
const DAY_MS = 86_400_000;

function positiveInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (Number.isInteger(value) && value > 0) return value;
  new Logger("OtpLimits").warn(`${name}="${raw}" inválido; usando ${fallback}`);
  return fallback;
}

/**
 * Limites do pedido de código (ADR-012), em dois degraus: janela curta e
 * dia. A janela diária cabe na retenção de EmailOtp (US-27, ≥ 1 dia).
 */
export function otpRequestLimits() {
  return {
    windowMs: positiveInt("AUTH_OTP_WINDOW_SECONDS", 900) * 1000,
    perEmailWindow: positiveInt("AUTH_OTP_MAX_PER_EMAIL_WINDOW", 5),
    perEmailDay: positiveInt("AUTH_OTP_MAX_PER_EMAIL_DAY", 20),
    perIpWindow: positiveInt("AUTH_OTP_MAX_PER_IP_WINDOW", 30),
    perIpDay: positiveInt("AUTH_OTP_MAX_PER_IP_DAY", 200),
  };
}

const FULL_NAME_MAX = 80;
// Controles C0/C1 (inclui quebras de linha) e formatação bidi.
const UNSAFE_NAME_CHARS =
  // eslint-disable-next-line no-control-regex
  /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/;

/** Código gravado e ainda não entregue (o handler envia depois do commit). */
export type PreparedOtp = {
  otpId: string;
  createdAt: Date;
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
  private readonly limits = otpRequestLimits();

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
  async prepare(
    email: string,
    fullName: string,
    clientIp?: string | null,
  ): Promise<PreparedOtp> {
    const normalizedEmail = email.toLowerCase().trim();
    this.assertEmail(normalizedEmail);
    const name = fullName.trim();
    if (!name) {
      throw new BadRequestException("fullName is required");
    }
    // Vai para o banco e para o perfil: sem controle/bidi e com teto, para
    // não carregar texto de phishing (o e-mail não ecoa o nome, ADR-012).
    if (name.length > FULL_NAME_MAX || UNSAFE_NAME_CHARS.test(name)) {
      throw new BadRequestException("fullName is invalid");
    }

    const ip = normalizeClientIp(clientIp);
    const ipHash = ip ? this.hashIp(ip) : null;
    const keys: OtpRequestKey[] = [{ email: normalizedEmail }];
    if (ipHash) keys.push({ ipHash });
    // Serializa pedidos do mesmo e-mail/IP: cooldown, limites e insert viram
    // uma seção crítica (sem isso, N pedidos paralelos passariam juntos).
    await this.store.lockRequests(keys);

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

    await this.assertWithinLimits(normalizedEmail, ipHash);

    const code = issueOtpCode(this.fixedCode);
    const expiresAt = new Date(Date.now() + this.ttlSeconds * 1000);

    const created = await this.store.create({
      email: normalizedEmail,
      fullName: name,
      codeHash: this.hash(code),
      expiresAt,
      requestIpHash: ipHash,
    });

    return {
      otpId: created.id,
      createdAt: created.createdAt,
      email: normalizedEmail,
      fullName: name,
      code,
      expiresInSeconds: this.ttlSeconds,
    };
  }

  /**
   * Envia o código já gravado (fora de transação). Falha: consome o código
   * (não trava o cooldown, mas conta nos limites) e responde 503; nunca
   * sucesso silencioso (AC3). Sucesso: só então invalida os códigos
   * anteriores do e-mail, sem tocar nos gravados depois deste.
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
      // Consome (não apaga): o código não vale, não trava o cooldown, mas o
      // pedido segue contando nos limites por e-mail e IP (ADR-012).
      await this.store.consume(prepared.otpId).catch((cleanupErr: unknown) => {
        this.logger.error(
          `não consumiu o OTP ${prepared.otpId} após falha de envio: ${String(cleanupErr)}`,
        );
      });
      this.logger.warn(
        `OTP não entregue: ${err instanceof Error ? err.message : String(err)}`,
      );
      throw new ServiceUnavailableException(
        "Could not send the code, try again shortly",
      );
    }
    await this.store.invalidateOthers(
      prepared.email,
      prepared.otpId,
      prepared.createdAt,
    );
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

  private async assertWithinLimits(
    email: string,
    ipHash: string | null,
  ): Promise<void> {
    const now = Date.now();
    const windowStart = new Date(now - this.limits.windowMs);
    const dayStart = new Date(now - DAY_MS);
    const checks: [OtpRequestKey, Date, number][] = [
      [{ email }, windowStart, this.limits.perEmailWindow],
      [{ email }, dayStart, this.limits.perEmailDay],
    ];
    if (ipHash) {
      checks.push(
        [{ ipHash }, windowStart, this.limits.perIpWindow],
        [{ ipHash }, dayStart, this.limits.perIpDay],
      );
    }
    for (const [key, since, max] of checks) {
      if ((await this.store.countRequestsSince(key, since)) >= max) {
        throw new HttpException(
          "Too many code requests, try again later",
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }
  }

  private hashIp(ip: string): string {
    return createHash("sha256").update(`${this.pepper}:ip:${ip}`).digest("hex");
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
