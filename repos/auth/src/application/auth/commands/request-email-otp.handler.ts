import { Transactional } from "@nestjs-cls/transactional";
import { CommandHandler, ICommand, ICommandHandler } from "@nestjs/cqrs";
import { OtpService, PreparedOtp } from "../services/otp.service";

export class RequestEmailOtpCommand implements ICommand {
  constructor(
    public readonly email: string,
    public readonly fullName: string,
    /** IP repassado pelo gateway (limite por IP); vazio = só por e-mail. */
    public readonly clientIp: string | null = null,
  ) {}
}

@CommandHandler(RequestEmailOtpCommand)
export class RequestEmailOtpHandler implements ICommandHandler<
  RequestEmailOtpCommand,
  { expiresInSeconds: number }
> {
  constructor(private readonly otpService: OtpService) {}

  // Grava em tx e envia depois do commit (ADR-012, exceção de forma do doc
  // 04): o SMTP não segura conexão e o código existe quando o e-mail chega.
  async execute(
    command: RequestEmailOtpCommand,
  ): Promise<{ expiresInSeconds: number }> {
    const prepared = await this.prepare(command);
    return this.otpService.deliver(prepared);
  }

  @Transactional()
  private prepare(command: RequestEmailOtpCommand): Promise<PreparedOtp> {
    return this.otpService.prepare(
      command.email,
      command.fullName,
      command.clientIp,
    );
  }
}
