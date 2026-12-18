import { afterAll, beforeAll, describe, expect, it, jest } from "bun:test";
import {
  BadRequestException,
  Logger,
  ServiceUnavailableException,
} from "@nestjs/common";
import { FetchFn, GoogleTokenService } from "./google-token.service";

const CLIENT_ID = "nosso-app.apps.googleusercontent.com";

type Reply = { status?: number; body?: unknown; throws?: Error };

function service(tokeninfo: Reply, userinfo: Reply = { body: USERINFO }) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const fetchFn: FetchFn = async (url, init) => {
    calls.push({ url, init });
    const reply = url.includes("tokeninfo") ? tokeninfo : userinfo;
    if (reply.throws) throw reply.throws;
    return new Response(JSON.stringify(reply.body ?? {}), {
      status: reply.status ?? 200,
    });
  };
  return { google: new GoogleTokenService(fetchFn), calls };
}

const TOKENINFO = {
  aud: CLIENT_ID,
  sub: "g-123",
  email: "Ana@Example.com",
  email_verified: "true",
};
const USERINFO = {
  sub: "g-123",
  email: "ana@example.com",
  email_verified: true,
  name: "Ana",
  picture: "https://img",
};

describe("GoogleTokenService (AC4, ADR-012)", () => {
  const previous = process.env.GOOGLE_CLIENT_ID;
  const warn = jest
    .spyOn(Logger.prototype, "warn")
    .mockImplementation(() => undefined);
  beforeAll(() => {
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
  });
  afterAll(() => {
    if (previous === undefined) delete process.env.GOOGLE_CLIENT_ID;
    else process.env.GOOGLE_CLIENT_ID = previous;
    warn.mockRestore();
  });

  it("aceita token do nosso app com e-mail verificado", async () => {
    const { google, calls } = service({ body: TOKENINFO });
    expect(await google.profileFromAccessToken("ya29.segredo")).toEqual({
      email: "ana@example.com",
      name: "Ana",
      image: "https://img",
      googleSub: "g-123",
    });
    // tokeninfo por POST, sem o token na URL.
    expect(calls[0].init?.method).toBe("POST");
    expect(calls[0].url).not.toContain("ya29.segredo");
    expect(String(calls[0].init?.body)).toBe("access_token=ya29.segredo");
  });

  it("recusa token emitido para outro client_id", async () => {
    const { google } = service({ body: { ...TOKENINFO, aud: "outro-app" } });
    await expect(google.profileFromAccessToken("tok")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("azp só vale quando não há aud", async () => {
    const semAud = { ...TOKENINFO, aud: undefined, azp: CLIENT_ID };
    await expect(
      service({ body: semAud }).google.profileFromAccessToken("tok"),
    ).resolves.toBeDefined();
    const audErrado = { ...TOKENINFO, aud: "outro-app", azp: CLIENT_ID };
    await expect(
      service({ body: audErrado }).google.profileFromAccessToken("tok"),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  it.each([["false"], [false], [undefined]])(
    "recusa e-mail não verificado (email_verified=%p)",
    async (email_verified) => {
      const { google } = service({ body: { ...TOKENINFO, email_verified } });
      await expect(google.profileFromAccessToken("tok")).rejects.toThrow(
        "not verified",
      );
    },
  );

  it.each([
    ["sub diferente", { ...USERINFO, sub: "g-999" }],
    ["e-mail diferente", { ...USERINFO, email: "outra@example.com" }],
    ["userinfo não verificado", { ...USERINFO, email_verified: false }],
  ])("recusa %s no userinfo", async (_label, body) => {
    const { google } = service({ body: TOKENINFO }, { body });
    await expect(google.profileFromAccessToken("tok")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it("token inválido (400 do tokeninfo) → 400", async () => {
    const { google } = service({
      status: 400,
      body: { error: "invalid_token" },
    });
    await expect(google.profileFromAccessToken("tok")).rejects.toBeInstanceOf(
      BadRequestException,
    );
  });

  it.each([
    ["5xx", { status: 503 }],
    ["429", { status: 429 }],
    ["rede/timeout", { throws: new Error("timeout") }],
  ])("Google fora (%s) → 503", async (_label, reply: Reply) => {
    const { google } = service(reply);
    await expect(google.profileFromAccessToken("tok")).rejects.toBeInstanceOf(
      ServiceUnavailableException,
    );
  });

  it("sem GOOGLE_CLIENT_ID → 503, sem chamar o Google", async () => {
    delete process.env.GOOGLE_CLIENT_ID;
    const { google, calls } = service({ body: TOKENINFO });
    process.env.GOOGLE_CLIENT_ID = CLIENT_ID;
    await expect(google.profileFromAccessToken("tok")).rejects.toThrow(
      "not configured",
    );
    expect(calls).toHaveLength(0);
  });
});
