import { status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  OnModuleInit,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { ClientGrpc } from '@nestjs/microservices';
import type { AuthServiceClient } from '@tap/contracts/auth/v1';
import { AuthUserStatus as ProtoStatus } from '@tap/contracts/auth/v1';
import { GraphQLError } from 'graphql';
import { firstValueFrom, timeout, TimeoutError } from 'rxjs';
import {
  AuthUserStatusGql,
  RequestEmailOtpPayload,
  SignInPayload,
} from '../../application/auth/dto/auth.models';

const RPC_TIMEOUT_MS = 10_000;

/**
 * Erros do cadastro com código estável para o webclient (ADR-018, decisão 7).
 * Mensagens fixas: nunca repassam o texto do auth.
 */
const PENDENT_DATA_ERRORS: Partial<
  Record<status, { code: string; message: string }>
> = {
  [status.ALREADY_EXISTS]: {
    code: 'DOCUMENT_TAKEN',
    message: 'Este CPF já está cadastrado em outra conta.',
  },
  [status.FAILED_PRECONDITION]: {
    code: 'ALREADY_COMPLETED',
    message: 'Seu cadastro já foi concluído. Entre de novo para continuar.',
  },
  [status.INVALID_ARGUMENT]: {
    code: 'INVALID_PENDENT_DATA',
    message: 'CPF ou telefone inválido.',
  },
  [status.NOT_FOUND]: {
    code: 'UNAUTHENTICATED',
    message: 'Sua sessão expirou. Entre de novo.',
  },
};

@Injectable()
export class AuthClient implements OnModuleInit {
  private readonly logger = new Logger(AuthClient.name);
  private authService!: AuthServiceClient;

  constructor(@Inject('AUTH_GRPC') private readonly client: ClientGrpc) {}

  onModuleInit(): void {
    this.authService = this.client.getService<AuthServiceClient>('AuthService');
  }

  async requestEmailOtp(
    email: string,
    fullName: string,
    clientIp = '',
  ): Promise<RequestEmailOtpPayload> {
    try {
      const response = await firstValueFrom(
        this.authService
          .requestEmailOtp({ email, fullName, clientIp })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return {
        ok: response.ok,
        expiresInSeconds: response.expiresInSeconds,
      };
    } catch (err) {
      throw this.translate(err, 'requestEmailOtp');
    }
  }

  async verifyEmailOtp(email: string, code: string): Promise<SignInPayload> {
    try {
      const response = await firstValueFrom(
        this.authService
          .verifyEmailOtp({ email, code })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return this.mapSignIn(response);
    } catch (err) {
      throw this.translate(err, 'verifyEmailOtp');
    }
  }

  async signInGoogle(accessToken: string): Promise<SignInPayload> {
    try {
      const response = await firstValueFrom(
        this.authService
          .signInGoogle({ accessToken })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return this.mapSignIn(response);
    } catch (err) {
      throw this.translate(err, 'signInGoogle');
    }
  }

  async submitPendentData(
    userId: number,
    document: string,
    phone: string,
  ): Promise<SignInPayload> {
    try {
      const response = await firstValueFrom(
        this.authService
          .submitPendentData({ userId, document, phone })
          .pipe(timeout(RPC_TIMEOUT_MS)),
      );
      return this.mapSignIn(response);
    } catch (err) {
      const known = PENDENT_DATA_ERRORS[this.asGrpcError(err)?.code ?? -1];
      if (known) {
        return Promise.reject(
          new GraphQLError(known.message, { extensions: { code: known.code } }),
        );
      }
      throw this.translate(err, 'submitPendentData');
    }
  }

  private mapSignIn(response: {
    token: string;
    user?: {
      id: number;
      name: string;
      email: string;
      image?: string;
      operator?: boolean;
    };
    status: ProtoStatus;
    pendent: string[];
    hasCreditCard: boolean;
  }): SignInPayload {
    if (!response.user) {
      throw new InternalServerErrorException('auth response missing user');
    }
    return {
      token: response.token,
      user: {
        id: response.user.id,
        name: response.user.name,
        email: response.user.email,
        image: response.user.image ?? null,
        operator: response.user.operator === true,
      },
      status:
        response.status === ProtoStatus.READY
          ? AuthUserStatusGql.READY
          : AuthUserStatusGql.PENDENT,
      pendent: response.pendent ?? [],
      hasCreditCard: response.hasCreditCard,
    };
  }

  private translate(err: unknown, op: string): Error {
    // Prazo do `timeout()` do rxjs: o upstream não respondeu a tempo.
    if (err instanceof TimeoutError) {
      this.logger.warn(`auth.${op} → timeout`);
      return new GatewayTimeoutException('auth service timed out');
    }
    const grpcError = this.asGrpcError(err);
    if (grpcError) {
      const { code, message } = grpcError;
      this.logger.warn(
        `auth.${op} → upstream gRPC error [${code}]: ${message}`,
      );

      if (code === status.UNAVAILABLE) {
        return new ServiceUnavailableException('auth service unavailable');
      }
      if (code === status.DEADLINE_EXCEEDED) {
        return new GatewayTimeoutException('auth service timed out');
      }
      if (code === status.INVALID_ARGUMENT || code === status.NOT_FOUND) {
        return new BadRequestException(message);
      }
      if (code === status.RESOURCE_EXHAUSTED) {
        return new HttpException(message, HttpStatus.TOO_MANY_REQUESTS);
      }
      if (code === status.FAILED_PRECONDITION) {
        return new BadGatewayException(message);
      }
      return new InternalServerErrorException(`auth.${op} failed unexpectedly`);
    }

    if (err instanceof Error) {
      this.logger.error(
        `auth.${op} → unexpected error: ${err.message}`,
        err.stack,
      );
    } else {
      this.logger.error(`auth.${op} → unknown throwable: ${String(err)}`);
    }
    return new InternalServerErrorException(`auth.${op} failed unexpectedly`);
  }

  private asGrpcError(err: unknown): { code: status; message: string } | null {
    if (typeof err !== 'object' || err === null) {
      return null;
    }
    const candidate = err as {
      code?: number;
      message?: string;
      details?: string;
    };
    if (typeof candidate.code !== 'number') {
      return null;
    }
    // `details` é o texto do servidor; `message` do grpc-js vem prefixado
    // com o código ("3 INVALID_ARGUMENT: ...") e não deve chegar ao usuário.
    const message =
      candidate.details || candidate.message || 'Unknown gRPC error';
    return { code: candidate.code, message };
  }
}
