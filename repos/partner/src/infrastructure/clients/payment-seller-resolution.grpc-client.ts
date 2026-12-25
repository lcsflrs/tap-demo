import { Client, credentials, status } from '@grpc/grpc-js';
import {
  BadGatewayException,
  BadRequestException,
  GatewayTimeoutException,
  Injectable,
  NotFoundException,
  OnModuleDestroy,
  PreconditionFailedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { PaymentServiceService } from '@tap/contracts/payment/v1';
import { Id } from '@tap/kernel/domain';
import {
  ResolvedSeller,
  SellerResolutionGateway,
} from 'src/domain/repositories/seller-resolution.gateway';

function resolutionTimeoutMs(): number {
  const ms = Number(process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS);
  return Number.isInteger(ms) && ms > 0 && ms <= 2_147_483_647 ? ms : 5_000;
}

function resolutionError(code: status): Error {
  switch (code) {
    case status.INVALID_ARGUMENT:
      return new BadRequestException('Invalid sellerId');
    case status.NOT_FOUND:
      return new NotFoundException('Seller not found');
    case status.FAILED_PRECONDITION:
      return new PreconditionFailedException(
        'Seller is not eligible for charges',
      );
    case status.DEADLINE_EXCEEDED:
      return new GatewayTimeoutException('Seller resolution timed out');
    case status.UNAVAILABLE:
      return new ServiceUnavailableException('Seller resolution unavailable');
    default:
      return new BadGatewayException('Unexpected Seller resolution failure');
  }
}

@Injectable()
export class PaymentSellerResolutionGrpcClient
  extends SellerResolutionGateway
  implements OnModuleDestroy
{
  private readonly timeoutMs = resolutionTimeoutMs();
  private readonly client = new Client(
    process.env.PAYMENT_GRPC_URL || 'localhost:50054',
    credentials.createInsecure(),
    { 'grpc.enable_retries': 0 },
  );

  resolve(sellerId: Id): Promise<ResolvedSeller> {
    const rpc = PaymentServiceService.resolveSeller;
    return new Promise((resolve, reject) => {
      this.client.makeUnaryRequest(
        rpc.path,
        rpc.requestSerialize,
        rpc.responseDeserialize,
        { sellerId: sellerId.toJSON() },
        { deadline: Date.now() + this.timeoutMs },
        (error, response) => {
          if (error) return reject(resolutionError(error.code));
          if (!response?.sellerId?.trim()) {
            return reject(
              new BadGatewayException('Missing Seller confirmation'),
            );
          }
          resolve({ sellerId: new Id(response.sellerId) });
        },
      );
    });
  }

  onModuleDestroy(): void {
    this.client.close();
  }
}
