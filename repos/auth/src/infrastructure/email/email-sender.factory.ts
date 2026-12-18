import { isDevEnv } from "src/application/auth/config/runtime-env";
import type { EmailSender } from "src/application/auth/ports/email-sender";
import { LogEmailSender } from "./log-email-sender";
import { SmtpEmailSender } from "./smtp-email-sender";

/**
 * Escolhe o adapter pelo ambiente (ADR-012): `log` é o default só em
 * development/test; fora disso `smtp` com URL e remetente é obrigatório e a
 * falha de configuração impede o boot.
 */
export function createEmailSender(
  env: NodeJS.ProcessEnv = process.env,
): EmailSender {
  const dev = isDevEnv(env);
  const transport = env.AUTH_EMAIL_TRANSPORT?.trim() || (dev ? "log" : "");
  if (transport === "log") return new LogEmailSender(env);
  if (transport !== "smtp") {
    throw new Error(
      `AUTH_EMAIL_TRANSPORT precisa ser "smtp"${dev ? ' ou "log"' : ""} (recebido: "${transport}")`,
    );
  }
  const url = env.AUTH_SMTP_URL?.trim();
  const from = env.AUTH_EMAIL_FROM?.trim();
  if (!url || !/^smtps?:\/\//i.test(url)) {
    throw new Error("AUTH_SMTP_URL precisa ser uma URL smtp:// ou smtps://");
  }
  if (!from) {
    throw new Error(
      "AUTH_EMAIL_FROM é obrigatório com AUTH_EMAIL_TRANSPORT=smtp",
    );
  }
  return new SmtpEmailSender({
    url,
    from,
    requireTls: !dev && /^smtp:\/\//i.test(url),
  });
}
