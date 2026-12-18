import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import 'dotenv/config';
import { AppModule } from './app.module';
import { resolveTrustProxy } from './trust-proxy';

function isLocalDevOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

async function bootstrap() {
  const app = await NestFactory.create<NestExpressApplication>(AppModule);
  // De onde vem req.ip (limite por IP do OTP); obrigatório fora de dev.
  app.set('trust proxy', resolveTrustProxy());
  // Sem consumo nem outbox: basta fechar HTTP e os clientes gRPC no sinal,
  // com a mesma saída forçada dos serviços do kernel (SHUTDOWN_TIMEOUT_MS).
  // Mesma validação de shutdownTimeoutMs() do kernel (o gateway não o importa).
  const configuredMs = Number(process.env.SHUTDOWN_TIMEOUT_MS);
  const shutdownTimeoutMs =
    Number.isFinite(configuredMs) &&
    configuredMs > 0 &&
    configuredMs <= 2_147_483_647
      ? configuredMs
      : 25_000;
  const forceExit = () => {
    setTimeout(() => {
      console.error(`Shutdown exceeded ${shutdownTimeoutMs}ms; forcing exit`);
      process.exit(1);
    }, shutdownTimeoutMs).unref();
  };
  process.once('SIGTERM', forceExit);
  process.once('SIGINT', forceExit);
  app.enableShutdownHooks(['SIGTERM', 'SIGINT'], { useProcessExit: true });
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
  await app.listen(Number(process.env.PORT ?? 4001));
}
bootstrap();
