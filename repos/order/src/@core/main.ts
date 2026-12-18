import { Logger } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { MicroserviceOptions, Transport } from '@nestjs/microservices';
import 'dotenv/config';
import { AppModule } from './app.module';
import { resolveOrderProtoPath } from '@tap/contracts/proto-path';
import { enableGracefulShutdown } from '@tap/kernel/infrastructure';

function isLocalDevOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  enableGracefulShutdown(app);

  // Loopback por default (US-21): GraphQL de debug e gRPC não autenticam o chamador.
  const grpcUrl = process.env.ORDER_GRPC_URL ?? '127.0.0.1:50052';
  const host = process.env.HOST ?? '127.0.0.1';
  warnIfExposed(grpcUrl, host);
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      package: 'tap.order.v1',
      protoPath: resolveOrderProtoPath(),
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
  await app.listen(Number(process.env.PORT ?? 4002), host);
}
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

/** Avisa quando o order abre portas sem autenticação para a rede. */
function warnIfExposed(grpcUrl: string, host: string): void {
  const grpcHost = grpcUrl.slice(0, grpcUrl.lastIndexOf(':'));
  const exposed = [grpcHost, host].filter((h) => !LOOPBACK.has(h));
  if (exposed.length > 0) {
    new Logger('Bootstrap').warn(
      `order exposto em ${exposed.join(', ')}: GraphQL de debug e gRPC não autenticam o chamador`,
    );
  }
}

bootstrap();
