import { Client, credentials, status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { AuthServiceService } from '@tap/contracts/auth/v1';
import { Id } from '@tap/kernel/domain';
import { WorkerIdentityGateway } from 'src/domain/repositories/worker-identity.gateway';

function authDeadlineMs(): number {
  const configured = Number(process.env.AUTH_GRPC_DEADLINE_MS);
  return Number.isSafeInteger(configured) &&
    configured > 0 &&
    configured <= 2_147_483_647
    ? configured
    : 5_000;
}

@Injectable()
export class AuthWorkerIdentityGrpcClient
  extends WorkerIdentityGateway
  implements OnModuleDestroy
{
  private readonly client = new Client(
    process.env.AUTH_GRPC_URL ?? 'localhost:50053',
    credentials.createInsecure(),
    { 'grpc.enable_retries': 0 },
  );

  private readonly deadlineMs = authDeadlineMs();

  exists(authSubjectId: Id): Promise<boolean> {
    const rpc = AuthServiceService.authSubjectExists;
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        rpc.path,
        rpc.requestSerialize,
        rpc.responseDeserialize,
        { authSubjectId: authSubjectId.toJSON() },
        { deadline: Date.now() + this.deadlineMs },
        (error, response) => {
          if (error) {
            switch (error.code) {
              case status.NOT_FOUND:
                return resolve(false);
              case status.INVALID_ARGUMENT:
                return reject(new BadRequestException('Invalid authSubjectId'));
              case status.UNAVAILABLE:
                return reject(
                  new ServiceUnavailableException('Auth unavailable'),
                );
              case status.DEADLINE_EXCEEDED:
                return reject(
                  new GatewayTimeoutException('Auth deadline exceeded'),
                );
              default:
                return reject(new BadGatewayException('Auth lookup failed'));
            }
          }
          if (typeof response?.exists !== 'boolean') {
            return reject(
              new BadGatewayException('Missing identity confirmation'),
            );
          }
          resolve(response.exists);
        },
      );
    });
  }

  onModuleDestroy(): void {
    this.client.close();
  }
}
