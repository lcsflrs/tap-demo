import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import { resolveInventoryProtoPath } from '@tap/contracts/proto-path';
import 'dotenv/config';
import { AppModule } from './app.module';
import { enableGracefulShutdown } from '@tap/kernel/infrastructure';

function isLocalDevOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  enableGracefulShutdown(app);

  // Catálogo por gRPC (ADR-011), loopback por default: só o order consulta.
  const grpcUrl = process.env.INVENTORY_GRPC_URL ?? '127.0.0.1:50056';
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      package: 'tap.inventory.v1',
      protoPath: resolveInventoryProtoPath(),
      url: grpcUrl,
      gracefulShutdown: true,
      loader: { keepCase: false, enums: String },
    },
  });
  if (!grpcUrl.startsWith('127.0.0.1:') && !grpcUrl.startsWith('localhost:')) {
    new Logger('Bootstrap').warn(
      `gRPC do catálogo exposto em ${grpcUrl}: não autentica o chamador`,
    );
  }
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
  await app.listen(Number(process.env.PORT ?? 4004));
}
bootstrap();
