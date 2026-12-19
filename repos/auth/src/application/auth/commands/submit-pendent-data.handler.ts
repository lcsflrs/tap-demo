import { Transactional } from "@nestjs-cls/transactional";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PreconditionFailedException,
} from "@nestjs/common";
import { CommandHandler, ICommand, ICommandHandler } from "@nestjs/cqrs";
import {
  isValidCpf,
  isValidPhone,
  normalizeDigits,
} from "src/domain/model/pendent-data";
import {
  DocumentTakenError,
  UserRepository,
} from "src/domain/repositories/user.repository";
import { AuthJwtService } from "../services/auth-jwt.service";
import { buildSignInResult, SignInResult } from "../sign-in-result";

/** CPF e telefone do cliente (US-33a, ADR-018). Não logar este comando. */
export class SubmitPendentDataCommand implements ICommand {
  constructor(
    public readonly userId: number,
    public readonly document: string,
    public readonly phone: string,
  ) {}
}

@CommandHandler(SubmitPendentDataCommand)
export class SubmitPendentDataHandler implements ICommandHandler<
  SubmitPendentDataCommand,
  SignInResult
> {
  constructor(
    private readonly users: UserRepository,
    private readonly jwt: AuthJwtService,
  ) {}

  async execute(command: SubmitPendentDataCommand): Promise<SignInResult> {
    // Mensagens fixas: nenhuma leva o CPF ou o telefone (ADR-018, decisão 1).
    const document = normalizeDigits(command.document);
    const phone = normalizeDigits(command.phone);
    if (!isValidCpf(document)) {
      throw new BadRequestException("Invalid document");
    }
    if (!isValidPhone(phone)) {
      throw new BadRequestException("Invalid phone");
    }
    return this.complete(command.userId, document, phone);
  }

  @Transactional()
  private async complete(
    userId: number,
    document: string,
    phone: string,
  ): Promise<SignInResult> {
    if (!(await this.users.findById(userId))) {
      throw new NotFoundException("User not found");
    }

    let outcome;
    try {
      outcome = await this.users.completePendentData({
        id: userId,
        document,
        phone,
      });
    } catch (err) {
      if (err instanceof DocumentTakenError) {
        throw new ConflictException("Document already in use");
      }
      throw err;
    }

    const user = await this.users.findById(userId);
    if (!user) throw new NotFoundException("User not found");
    // Já concluído: reenvio igual é idempotente; outros dados, recusa
    // (ADR-018, decisão 6).
    if (
      outcome === "ALREADY_COMPLETED" &&
      (user.document !== document || user.phone !== phone)
    ) {
      throw new PreconditionFailedException("Pendent data already completed");
    }

    const token = await this.jwt.sign(user);
    return buildSignInResult(user, token);
  }
}
