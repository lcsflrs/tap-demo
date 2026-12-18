import { describe, expect, it, jest, mock } from "bun:test";
import * as transactional from "@nestjs-cls/transactional";

// O decorator vira um marcador: o teste vê o que roda dentro da "tx".
const inTx: string[] = [];
let depth = 0;
void mock.module("@nestjs-cls/transactional", () => ({
  ...transactional,
  Transactional:
    () =>
    (_t: unknown, _k: string, desc: PropertyDescriptor): PropertyDescriptor => {
      const original = desc.value as (...a: unknown[]) => Promise<unknown>;
      desc.value = async function (this: unknown, ...args: unknown[]) {
        depth += 1;
        try {
          return await original.apply(this, args);
        } finally {
          depth -= 1;
        }
      };
      return desc;
    },
}));

/* eslint-disable @typescript-eslint/no-require-imports */
const { SignInGoogleHandler, SignInGoogleCommand } =
  require("./sign-in-google.handler") as typeof import("./sign-in-google.handler");
const { VerifyEmailOtpHandler, VerifyEmailOtpCommand } =
  require("./verify-email-otp.handler") as typeof import("./verify-email-otp.handler");
/* eslint-enable @typescript-eslint/no-require-imports */

const user = { id: 1, email: "a@b.co", name: "A", status: "READY" };
const users = {
  upsertByEmail: jest.fn(async () => {
    inTx.push(`upsert:${depth > 0}`);
    return user;
  }),
};
const jwt = { sign: jest.fn(async () => "jwt") };

describe("handlers do auth — o que roda fora da transação (ADR-012)", () => {
  it("Google: chamadas HTTP fora da tx, upsert dentro", async () => {
    inTx.length = 0;
    const google = {
      profileFromAccessToken: jest.fn(async () => {
        inTx.push(`google:${depth > 0}`);
        return { email: "a@b.co", name: "A", image: null, googleSub: "g" };
      }),
    };
    const handler = new SignInGoogleHandler(
      google as never,
      users as never,
      jwt as never,
    );
    await handler.execute(new SignInGoogleCommand("tok"));
    expect(inTx).toEqual(["google:false", "upsert:true"]);
  });

  it("OTP: verify fora da tx (tentativa persiste), upsert dentro", async () => {
    inTx.length = 0;
    const otp = {
      verify: jest.fn(async () => {
        inTx.push(`verify:${depth > 0}`);
        return { email: "a@b.co", fullName: "A" };
      }),
    };
    const handler = new VerifyEmailOtpHandler(
      otp as never,
      users as never,
      jwt as never,
    );
    await handler.execute(new VerifyEmailOtpCommand("a@b.co", "123456"));
    expect(inTx).toEqual(["verify:false", "upsert:true"]);
  });
});
