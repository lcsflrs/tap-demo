import { afterAll, describe, expect, it, jest } from "bun:test";
import { Logger } from "@nestjs/common";
import { createServer, type Server, type Socket } from "node:net";
import { EmailDeliveryError } from "src/application/auth/ports/email-sender";
import { createEmailSender } from "./email-sender.factory";
import { LogEmailSender } from "./log-email-sender";
import { SmtpEmailSender } from "./smtp-email-sender";

const MAIL = {
  to: "ana@example.com",
  fullName: "Ana",
  code: "424242",
  expiresInSeconds: 600,
};

type Mode = "ok" | "reject" | "silent";

/** Servidor SMTP mínimo: aceita, recusa no MAIL FROM ou não responde. */
async function fakeSmtp(mode: Mode, delayMs = 0) {
  const state = { connections: 0, data: "" };
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    state.connections += 1;
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    if (mode === "silent") return;
    let inData = false;
    socket.write("220 fake ESMTP\r\n");
    const reply = (text: string) =>
      delayMs
        ? setTimeout(() => socket.write(text), delayMs)
        : socket.write(text);
    socket.on("data", (chunk) => {
      for (const line of chunk.toString().split("\r\n")) {
        if (inData) {
          state.data += line + "\n";
          if (line === ".") {
            inData = false;
            reply("250 queued\r\n");
          }
          continue;
        }
        const cmd = line.slice(0, 4).toUpperCase();
        if (!line) continue;
        if (cmd === "EHLO" || cmd === "HELO") reply("250 fake\r\n");
        else if (cmd === "MAIL")
          reply(mode === "reject" ? "550 nope\r\n" : "250 ok\r\n");
        else if (cmd === "RCPT") reply("250 ok\r\n");
        else if (cmd === "DATA") {
          inData = true;
          reply("354 go\r\n");
        } else if (cmd === "QUIT") {
          reply("221 bye\r\n");
          socket.end();
        } else reply("250 ok\r\n");
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  return {
    state,
    url: `smtp://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((r) => {
        for (const s of sockets) s.destroy();
        server.close(() => r());
      }),
  };
}

function sender(url: string) {
  return new SmtpEmailSender({
    url,
    from: "Tap <no-reply@tap.test>",
    requireTls: false,
    timeoutMs: 200,
    backoffMs: 10,
  });
}

describe("SmtpEmailSender (AC3)", () => {
  const warn = jest
    .spyOn(Logger.prototype, "warn")
    .mockImplementation(() => undefined);
  afterAll(() => warn.mockRestore());

  it("entrega o e-mail com o código", async () => {
    const smtp = await fakeSmtp("ok");
    try {
      await sender(smtp.url).sendOtp(MAIL);
      expect(smtp.state.data).toContain("424242");
      expect(smtp.state.connections).toBe(1);
    } finally {
      await smtp.close();
    }
  });

  it("provedor recusando: tenta 2 vezes e lança EmailDeliveryError", async () => {
    const smtp = await fakeSmtp("reject");
    try {
      await expect(sender(smtp.url).sendOtp(MAIL)).rejects.toBeInstanceOf(
        EmailDeliveryError,
      );
      expect(smtp.state.connections).toBe(2);
    } finally {
      await smtp.close();
    }
  });

  it("prazo total: servidor lento em todo comando estoura o deadline", async () => {
    const smtp = await fakeSmtp("ok", 150);
    try {
      const slow = new SmtpEmailSender({
        url: smtp.url,
        from: "Tap <no-reply@tap.test>",
        requireTls: false,
        timeoutMs: 1_000,
        backoffMs: 10,
        deadlineMs: 400,
      });
      const started = Date.now();
      await expect(slow.sendOtp(MAIL)).rejects.toBeInstanceOf(
        EmailDeliveryError,
      );
      expect(Date.now() - started).toBeLessThan(900);
    } finally {
      await smtp.close();
    }
  });

  it("o e-mail não ecoa o nome informado (não verificado)", async () => {
    const smtp = await fakeSmtp("ok");
    try {
      await sender(smtp.url).sendOtp({
        ...MAIL,
        fullName: "Visite http://evil.example",
      } as typeof MAIL);
      expect(smtp.state.data).not.toContain("evil.example");
    } finally {
      await smtp.close();
    }
  });

  it("servidor que não responde: falha dentro do orçamento de tempo", async () => {
    const smtp = await fakeSmtp("silent");
    try {
      const started = Date.now();
      await expect(sender(smtp.url).sendOtp(MAIL)).rejects.toBeInstanceOf(
        EmailDeliveryError,
      );
      expect(Date.now() - started).toBeLessThan(3_000);
    } finally {
      await smtp.close();
    }
  });
});

describe("createEmailSender (ADR-012)", () => {
  it("dev/test sem configuração usa o log", () => {
    expect(createEmailSender({ NODE_ENV: "test" })).toBeInstanceOf(
      LogEmailSender,
    );
  });

  it.each([["production"], ["staging"], [undefined]])(
    "NODE_ENV=%s: sem transporte, ou com log, falha o boot",
    (NODE_ENV) => {
      expect(() => createEmailSender({ NODE_ENV })).toThrow(
        "AUTH_EMAIL_TRANSPORT",
      );
      expect(() =>
        createEmailSender({ NODE_ENV, AUTH_EMAIL_TRANSPORT: "log" }),
      ).toThrow("development/test");
    },
  );

  it("smtp exige URL smtp(s):// e remetente", () => {
    const base = { NODE_ENV: "production", AUTH_EMAIL_TRANSPORT: "smtp" };
    expect(() => createEmailSender(base)).toThrow("AUTH_SMTP_URL");
    expect(() =>
      createEmailSender({ ...base, AUTH_SMTP_URL: "http://x" }),
    ).toThrow("AUTH_SMTP_URL");
    expect(() =>
      createEmailSender({ ...base, AUTH_SMTP_URL: "smtps://u:p@mail:465" }),
    ).toThrow("AUTH_EMAIL_FROM");
    expect(
      createEmailSender({
        ...base,
        AUTH_SMTP_URL: "smtps://u:p@mail:465",
        AUTH_EMAIL_FROM: "Tap <no-reply@tap.test>",
      }),
    ).toBeInstanceOf(SmtpEmailSender);
  });
});
