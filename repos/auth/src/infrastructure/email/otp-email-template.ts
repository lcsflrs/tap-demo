import type { OtpEmail } from "src/application/auth/ports/email-sender";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

/** E-mail do código OTP em pt-BR, texto e HTML. */
export function renderOtpEmail(mail: OtpEmail): {
  subject: string;
  text: string;
  html: string;
} {
  const minutes = Math.max(1, Math.round(mail.expiresInSeconds / 60));
  // Sem o nome: ele vem do pedido, ainda não verificado, e o e-mail sai do
  // remetente oficial (texto de phishing no nome, ADR-012).
  const greeting = "Olá!";
  const text = [
    greeting,
    "",
    `Seu código de acesso ao Tap é: ${mail.code}`,
    `Ele vale por ${minutes} minutos e só pode ser usado uma vez.`,
    "",
    "Se você não pediu este código, ignore este e-mail.",
  ].join("\n");
  const html = `<p>${escapeHtml(greeting)}</p>
<p>Seu código de acesso ao Tap é:</p>
<p style="font-size:24px;font-weight:bold;letter-spacing:4px">${escapeHtml(mail.code)}</p>
<p>Ele vale por ${minutes} minutos e só pode ser usado uma vez.</p>
<p>Se você não pediu este código, ignore este e-mail.</p>`;
  return { subject: "Seu código de acesso ao Tap", text, html };
}
