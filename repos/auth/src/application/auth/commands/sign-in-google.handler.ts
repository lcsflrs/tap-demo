import { Transactional } from "@nestjs-cls/transactional";
import { CommandHandler, ICommand, ICommandHandler } from "@nestjs/cqrs";
import { UserRepository } from "src/domain/repositories/user.repository";
import { AuthJwtService } from "../services/auth-jwt.service";
import { GoogleTokenService } from "../services/google-token.service";
import type { GoogleProfile } from "../services/google-token.service";
import { buildSignInResult, SignInResult } from "../sign-in-result";

export class SignInGoogleCommand implements ICommand {
  constructor(public readonly accessToken: string) {}
}

@CommandHandler(SignInGoogleCommand)
export class SignInGoogleHandler implements ICommandHandler<
  SignInGoogleCommand,
  SignInResult
> {
  constructor(
    private readonly google: GoogleTokenService,
    private readonly users: UserRepository,
    private readonly jwt: AuthJwtService,
  ) {}

  // As chamadas ao Google (até 2 × 4 s) ficam fora da tx (ADR-012, exceção
  // de forma do doc 04): só o upsert e o JWT rodam no método transacional.
  async execute(command: SignInGoogleCommand): Promise<SignInResult> {
    const profile = await this.google.profileFromAccessToken(
      command.accessToken,
    );
    return this.signIn(profile);
  }

  @Transactional()
  private async signIn(profile: GoogleProfile): Promise<SignInResult> {
    const user = await this.users.upsertByEmail({
      email: profile.email,
      name: profile.name,
      image: profile.image,
      googleSub: profile.googleSub,
    });
    const token = await this.jwt.sign(user);
    return buildSignInResult(user, token);
  }
}
