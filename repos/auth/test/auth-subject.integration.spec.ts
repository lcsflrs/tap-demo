import "reflect-metadata";
import { Client, credentials, status } from "@grpc/grpc-js";
import { INestMicroservice } from "@nestjs/common";
import { ClsPluginTransactional } from "@nestjs-cls/transactional";
import { TransactionalAdapterPrisma } from "@nestjs-cls/transactional-adapter-prisma";
import { ClsModule } from "nestjs-cls";
import { CqrsModule } from "@nestjs/cqrs";
import { MicroserviceOptions, Transport } from "@nestjs/microservices";
import { Test } from "@nestjs/testing";
import { AuthServiceService } from "@tap/contracts/auth/v1";
import { resolveAuthProtoPath } from "@tap/contracts/proto-path";
import { afterAll, beforeAll, describe, expect, it, jest } from "bun:test";
import { randomUUID } from "node:crypto";
import { createServer } from "node:net";
import { Client as PgClient } from "pg";
import { PrismaClient } from "../generated/prisma/client";
import { UserRepository } from "../src/domain/repositories/user.repository";

const adminUrl = process.env.AUTH_TEST_ADMIN_DATABASE_URL;
const databaseTests = adminUrl ? describe : describe.skip;

databaseTests("P-04 AuthService gRPC + PostgreSQL", () => {
  let app: INestMicroservice;
  let client: Client;
  let subject: string;

  beforeAll(async () => {
    const name = `tap_auth_${randomUUID().replaceAll("-", "")}`;
    const admin = new PgClient({ connectionString: adminUrl });
    try {
      await admin.connect();
      await admin.query(`CREATE DATABASE "${name}"`);
    } finally {
      await admin.end();
    }
    const url = new URL(adminUrl!);
    url.pathname = "/" + name;
    url.searchParams.set("schema", "auth");
    const migration = Bun.spawnSync(
      ["bun", "x", "prisma", "migrate", "deploy"],
      {
        env: { ...process.env, DATABASE_URL: url.toString() },
      },
    );
    if (migration.exitCode) throw new Error(migration.stderr.toString());

    const previous = process.env.DATABASE_URL;
    process.env.DATABASE_URL = url.toString();
    const { EntrypointModule } =
      await import("../src/infrastructure/entrypoint/entrypoint.module.js").finally(
        () => {
          if (previous === undefined) delete process.env.DATABASE_URL;
          else process.env.DATABASE_URL = previous;
        },
      );
    const { AuthPrismaModule } =
      await import("../src/infrastructure/prisma/prisma-kernel.module.js");
    const module = await Test.createTestingModule({
      imports: [
        ClsModule.forRoot({
          plugins: [
            new ClsPluginTransactional({
              imports: [AuthPrismaModule],
              adapter: new TransactionalAdapterPrisma({
                prismaInjectionToken: PrismaClient,
                sqlFlavor: "postgresql",
              }),
            }),
          ],
        }),
        CqrsModule.forRoot(),
        EntrypointModule,
      ],
    }).compile();

    const probe = createServer();
    await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
    const address = probe.address();
    if (!address || typeof address === "string")
      throw new Error("Missing TCP port");
    const endpoint = `127.0.0.1:${address.port}`;
    await new Promise<void>((resolve) => probe.close(() => resolve()));
    app = module.createNestMicroservice<MicroserviceOptions>({
      transport: Transport.GRPC,
      options: {
        package: "tap.auth.v1",
        protoPath: resolveAuthProtoPath(),
        url: endpoint,
        loader: { keepCase: false, enums: String },
      },
    });
    await app.listen();
    client = new Client(endpoint, credentials.createInsecure());
    const user = await app.get(PrismaClient).user.create({
      data: {
        email: `${randomUUID()}@example.test`,
        name: "Worker",
        googleSub: randomUUID(),
      },
    });
    subject = String(user.id);
    process.stdout.write(`P-04 test database retained: ${name}\n`);
  }, 60_000);

  afterAll(async () => {
    client?.close();
    await app?.close();
  });

  function lookup(authSubjectId: string) {
    const rpc = AuthServiceService.authSubjectExists;
    return new Promise((resolve, reject) => {
      client.makeUnaryRequest(
        rpc.path,
        rpc.requestSerialize,
        rpc.responseDeserialize,
        { authSubjectId },
        { deadline: Date.now() + 3_000 },
        (error, response) => (error ? reject(error) : resolve(response)),
      );
    });
  }

  it("confirma o sub canônico persistido e distingue ausência", async () => {
    expect(await lookup(subject)).toEqual({ exists: true });
    expect(await lookup(String(Number(subject) + 1))).toEqual({
      exists: false,
    });
  });

  it("recusa subject inválido sem consultar credenciais", async () => {
    await expect(lookup("0" + subject)).rejects.toMatchObject({
      code: status.INVALID_ARGUMENT,
    });
    await expect(lookup("")).rejects.toMatchObject({
      code: status.INVALID_ARGUMENT,
    });
  });

  it("falha de consulta retorna UNAVAILABLE", async () => {
    const spy = jest
      .spyOn(app.get(UserRepository), "existsById")
      .mockRejectedValue(new Error("db error"));
    try {
      await expect(lookup(subject)).rejects.toMatchObject({
        code: status.UNAVAILABLE,
      });
    } finally {
      spy.mockRestore();
    }
  });
});
