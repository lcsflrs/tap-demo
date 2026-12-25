import type { Metadata, ServerUnaryCall } from '@grpc/grpc-js';
import { Controller, UseFilters } from '@nestjs/common';
import { QueryBus } from '@nestjs/cqrs';
import { GrpcMethod } from '@nestjs/microservices';
import type {
  ResolveSellerRequest,
  ResolveSellerResponse,
} from '@tap/contracts/payment/v1';
import { ResolveSellerQuery } from 'src/application/seller/queries/resolve-seller.handler';
import { GrpcExceptionFilter } from '../filters/grpc-exception.filter';

@Controller()
@UseFilters(GrpcExceptionFilter)
export class SellerGrpcController {
  constructor(private readonly queries: QueryBus) {}

  @GrpcMethod('PaymentService', 'ResolveSeller')
  resolveSeller(
    request: ResolveSellerRequest,
    _metadata: Metadata,
    call: ServerUnaryCall<ResolveSellerRequest, ResolveSellerResponse>,
  ): Promise<ResolveSellerResponse> {
    const deadline = call.getDeadline();
    return this.queries.execute(
      new ResolveSellerQuery(request.sellerId, Number(deadline)),
    );
  }
}
