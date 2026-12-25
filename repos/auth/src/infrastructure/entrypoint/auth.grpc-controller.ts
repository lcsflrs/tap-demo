import { Controller, UseFilters } from "@nestjs/common";
import { CommandBus, QueryBus } from "@nestjs/cqrs";
import { GrpcMethod } from "@nestjs/microservices";
import type {
  AuthSubjectExistsRequest,
  AuthSubjectExistsResponse,
  RequestEmailOtpRequest,
  RequestEmailOtpResponse,
  SignInGoogleRequest,
  SignInResponse,
  VerifyEmailOtpRequest,
} from "@tap/contracts/auth/v1";
import { RequestEmailOtpCommand } from "src/application/auth/commands/request-email-otp.handler";
import { SignInGoogleCommand } from "src/application/auth/commands/sign-in-google.handler";
import { VerifyEmailOtpCommand } from "src/application/auth/commands/verify-email-otp.handler";
import { AuthSubjectExistsQuery } from "src/application/auth/queries/auth-subject-exists.handler";
import { GrpcExceptionFilter } from "../filters/grpc-exception.filter";
import {
  mapRequestEmailOtpToProto,
  mapSignInToProto,
} from "./auth.grpc.mapper";

@Controller()
@UseFilters(GrpcExceptionFilter)
export class AuthGrpcController {
  constructor(
    private readonly commandBus: CommandBus,
    private readonly queryBus: QueryBus,
  ) {}

  @GrpcMethod("AuthService", "AuthSubjectExists")
  async authSubjectExists(
    request: AuthSubjectExistsRequest,
  ): Promise<AuthSubjectExistsResponse> {
    const exists = await this.queryBus.execute(
      new AuthSubjectExistsQuery(request.authSubjectId),
    );
    return { exists };
  }

  @GrpcMethod("AuthService", "RequestEmailOtp")
  async requestEmailOtp(
    request: RequestEmailOtpRequest,
  ): Promise<RequestEmailOtpResponse> {
    const result = await this.commandBus.execute(
      new RequestEmailOtpCommand(request.email, request.fullName),
    );
    return mapRequestEmailOtpToProto(result);
  }

  @GrpcMethod("AuthService", "VerifyEmailOtp")
  async verifyEmailOtp(
    request: VerifyEmailOtpRequest,
  ): Promise<SignInResponse> {
    const result = await this.commandBus.execute(
      new VerifyEmailOtpCommand(request.email, request.code),
    );
    return mapSignInToProto(result);
  }

  @GrpcMethod("AuthService", "SignInGoogle")
  async signInGoogle(request: SignInGoogleRequest): Promise<SignInResponse> {
    const result = await this.commandBus.execute(
      new SignInGoogleCommand(request.accessToken),
    );
    return mapSignInToProto(result);
  }
}
