import { beforeEach, describe, expect, it, jest, mock } from "bun:test";
import * as transactional from "@nestjs-cls/transactional";
import {
  BadRequestException,
  ConflictException,
  NotFoundException,
  PreconditionFailedException,
} from "@nestjs/common";
import { AuthUserStatus } from "src/domain/model/auth-user-status.enum";
import {
  DocumentTakenError,
  type UserRecord,
} from "src/domain/repositories/user.repository";

void mock.module("@nestjs-cls/transactional", () => ({
  ...transactional,
  Transactional: () => (_t: unknown, _k: string, d: PropertyDescriptor) => d,
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const { SubmitPendentDataHandler, SubmitPendentDataCommand } =
  require("./submit-pendent-data.handler") as typeof import("./submit-pendent-data.handler");
/* eslint-enable @typescript-eslint/no-require-imports */

const CPF = "52998224725";
const PHONE = "11987654321";

function user(over: Partial<UserRecord> = {}): UserRecord {
  return {
    id: 7,
    email: "c@tap.test",
    name: "Cliente",
    image: null,
    status: AuthUserStatus.PENDENT,
    googleSub: null,
    document: null,
    phone: null,
    ...over,
  };
}

let stored: UserRecord | null;
const users = {
  findById: jest.fn(async () => stored),
  completePendentData: jest.fn(
    async (input: { document: string; phone: string }) => {
      if (stored && (!stored.document || !stored.phone)) {
        stored = {
          ...stored,
          document: input.document,
          phone: input.phone,
          status: AuthUserStatus.READY,
        };
        return "COMPLETED" as const;
      }
      return "ALREADY_COMPLETED" as const;
    },
  ),
};
const jwt = { sign: jest.fn(async () => "novo-jwt") };
const handler = () =>
  new SubmitPendentDataHandler(users as never, jwt as never);

beforeEach(() => {
  stored = user();
  users.findById.mockClear();
  users.completePendentData.mockClear();
  jwt.sign.mockClear();
});

describe("SubmitPendentData (US-33a, ADR-018)", () => {
  it("grava CPF e telefone normalizados e devolve login READY com token novo", async () => {
    const result = await handler().execute(
      new SubmitPendentDataCommand(7, "529.982.247-25", "(11) 98765-4321"),
    );
    expect(users.completePendentData).toHaveBeenCalledWith({
      id: 7,
      document: CPF,
      phone: PHONE,
    });
    expect(result.token).toBe("novo-jwt");
    expect(result.status).toBe(AuthUserStatus.READY);
    expect(result.pendent).toEqual([]);
  });

  it.each([
    ["52998224724", PHONE],
    [CPF, "1198765432"],
    ["abc", PHONE],
  ])("dado inválido (%s, %s) → BadRequest sem o valor", async (doc, phone) => {
    const error = await handler()
      .execute(new SubmitPendentDataCommand(7, doc, phone))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(BadRequestException);
    expect((error as Error).message).not.toContain(doc);
    expect(users.completePendentData).not.toHaveBeenCalled();
  });

  it("usuário inexistente → NotFound", async () => {
    stored = null;
    await expect(
      handler().execute(new SubmitPendentDataCommand(7, CPF, PHONE)),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it("CPF de outra conta → Conflict sem o CPF", async () => {
    users.completePendentData.mockImplementationOnce(async () => {
      throw new DocumentTakenError();
    });
    const error = await handler()
      .execute(new SubmitPendentDataCommand(7, CPF, PHONE))
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ConflictException);
    expect((error as Error).message).not.toContain(CPF);
  });

  it("reenvio com os mesmos dados é idempotente", async () => {
    stored = user({
      document: CPF,
      phone: PHONE,
      status: AuthUserStatus.READY,
    });
    const result = await handler().execute(
      new SubmitPendentDataCommand(7, CPF, PHONE),
    );
    expect(result.status).toBe(AuthUserStatus.READY);
  });

  it("cadastro concluído com outros dados → PreconditionFailed", async () => {
    stored = user({
      document: CPF,
      phone: PHONE,
      status: AuthUserStatus.READY,
    });
    await expect(
      handler().execute(new SubmitPendentDataCommand(7, "11144477735", PHONE)),
    ).rejects.toBeInstanceOf(PreconditionFailedException);
  });
});
