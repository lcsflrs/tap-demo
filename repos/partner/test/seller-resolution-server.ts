import { Server, ServerCredentials } from '@grpc/grpc-js';
import {
  PaymentServiceServer,
  PaymentServiceService,
} from '@tap/contracts/payment/v1';

export async function startSellerResolutionServer(
  resolveSeller: PaymentServiceServer['resolveSeller'],
) {
  const server = new Server();
  server.addService(
    { resolveSeller: PaymentServiceService.resolveSeller },
    { resolveSeller },
  );
  const port = await new Promise<number>((resolve, reject) => {
    server.bindAsync(
      '127.0.0.1:0',
      ServerCredentials.createInsecure(),
      (error, port) => (error ? reject(error) : resolve(port)),
    );
  });
  const originalUrl = process.env.PAYMENT_GRPC_URL;
  const originalTimeout = process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS;
  process.env.PAYMENT_GRPC_URL = '127.0.0.1:' + port;
  delete process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS;
  return () => {
    server.forceShutdown();
    if (originalUrl === undefined) delete process.env.PAYMENT_GRPC_URL;
    else process.env.PAYMENT_GRPC_URL = originalUrl;
    if (originalTimeout === undefined)
      delete process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS;
    else process.env.PAYMENT_SELLER_RESOLUTION_TIMEOUT_MS = originalTimeout;
  };
}
