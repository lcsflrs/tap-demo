import { NestFactory } from "@nestjs/core";
import { MicroserviceOptions, Transport } from "@nestjs/microservices";
import "dotenv/config";
import { resolveAuthProtoPath } from "@tap/contracts/proto-path";
import { AppModule } from "./app.module";
import { enableGracefulShutdown } from "@tap/kernel/infrastructure";

function isLocalDevOrigin(origin: string): boolean {
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
}

async function bootstrap() {
  const app = await NestFactory.create(AppModule);
  // Sem RabbitmqModule, não há ShutdownCoordinator para marcar o draining.
  enableGracefulShutdown(app, { coordinator: false });

  const grpcUrl = process.env.AUTH_GRPC_URL ?? "0.0.0.0:50053";
  app.connectMicroservice<MicroserviceOptions>({
    transport: Transport.GRPC,
    options: {
      package: "tap.auth.v1",
      protoPath: resolveAuthProtoPath(),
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
    methods: ["GET", "HEAD", "PUT", "PATCH", "POST", "DELETE", "OPTIONS"],
    allowedHeaders: [
      "Content-Type",
      "Authorization",
      "apollo-require-preflight",
    ],
  });

  await app.startAllMicroservices();
  await app.listen(Number(process.env.PORT ?? 4006));
}
bootstrap();
