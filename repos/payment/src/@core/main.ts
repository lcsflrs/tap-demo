import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import 'dotenv/config';
import { resolvePaymentProtoPath } from '@tap/contracts/proto-path';
import { AppModule } from './app.module';
import { enableGracefulShutdown } from '@tap/kernel/infrastructure';

function isLocalDevOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  enableGracefulShutdown(app);

  const grpcUrl = process.env.PAYMENT_GRPC_URL ?? '0.0.0.0:50054';
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      package: 'tap.payment.v1',
      protoPath: resolvePaymentProtoPath(),
      url: grpcUrl,
      // No shutdown, termina as chamadas em curso em vez de cortá-las.
      gracefulShutdown: true,
      loader: { keepCase: false, enums: String },
    },
  });

  app.enableCors({
    origin: (requestOrigin, callback) => {
      if (!requestOrigin) {
        callback(null, true);
        return;
      }
      if (isLocalDevOrigin(requestOrigin)) {
        callback(null, requestOrigin);
        return;
      }
      callback(null, false);
    },
    credentials: true,
    methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
    allowedHeaders: [
      'Content-Type',
      'Authorization',
      'apollo-require-preflight',
    ],
  });
  await app.startAllMicroservices();
  await app.listen(Number(process.env.PORT ?? 4003));
}
bootstrap();
