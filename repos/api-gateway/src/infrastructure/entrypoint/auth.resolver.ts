import { UseGuards } from '@nestjs/common';
import { Args, Context, Mutation, Resolver } from '@nestjs/graphql';
import {
  RequestEmailOtpInput,
  RequestEmailOtpPayload,
  SignInGoogleInput,
  SignInPayload,
  SubmitPendentDataInput,
  VerifyEmailOtpInput,
} from '../../application/auth/dto/auth.models';
import {
  CurrentAuthUser,
  type GatewayAuthUser,
} from '../auth/current-auth-user.decorator';
import { GqlAuthGuard } from '../auth/gql-auth.guard';
import { AuthClient } from '../clients/auth.client';

@Resolver()
export class AuthResolver {
  constructor(private readonly authClient: AuthClient) {}

  @Mutation(() => RequestEmailOtpPayload, {
    description: 'Solicita código OTP por email (delega ao auth)',
  })
  requestEmailOtp(
    @Args('input') input: RequestEmailOtpInput,
    @Context('req') req?: { ip?: string },
  ): Promise<RequestEmailOtpPayload> {
    // req.ip respeita o TRUST_PROXY; o auth limita pedidos por IP (ADR-012).
    return this.authClient.requestEmailOtp(
      input.email,
      input.fullName,
      req?.ip ?? '',
    );
  }

  @Mutation(() => SignInPayload, {
    description: 'Verifica OTP e devolve sessão JWT',
  })
  verifyEmailOtp(
    @Args('input') input: VerifyEmailOtpInput,
  ): Promise<SignInPayload> {
    return this.authClient.verifyEmailOtp(input.email, input.code);
  }

  @Mutation(() => SignInPayload, {
    description: 'Login Google via access token (delega ao auth)',
  })
  signInGoogle(
    @Args('input') input: SignInGoogleInput,
  ): Promise<SignInPayload> {
    return this.authClient.signInGoogle(input.accessToken);
  }

  @UseGuards(GqlAuthGuard)
  @Mutation(() => SignInPayload, {
    description:
      'Conclui o cadastro com CPF e telefone (ADR-018); devolve sessão nova',
  })
  submitPendentData(
    @Args('input') input: SubmitPendentDataInput,
    @CurrentAuthUser() me: GatewayAuthUser,
  ): Promise<SignInPayload> {
    // O id vem do token, nunca do input.
    return this.authClient.submitPendentData(
      me.customerId,
      input.document,
      input.phone,
    );
  }
}
