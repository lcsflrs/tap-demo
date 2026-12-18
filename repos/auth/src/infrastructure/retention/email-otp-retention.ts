import { retentionDays } from "@tap/kernel/infrastructure";
import type { RetentionTargetFactory } from "@tap/kernel/infrastructure";

/**
 * Códigos expirados há mais de `RETENTION_EMAIL_OTP_DAYS` (ADR-010). O
 * `OtpService` só lê o último código não consumido, e um expirado já é recusado.
 * Consumido também sai por aqui: expira minutos depois (TTL do OTP).
 */
export const emailOtpRetention: RetentionTargetFactory = () => ({
  name: "email-otp",
  table: "EmailOtp",
  key: "id",
  condition: (cutoff) => `"expiresAt" < ${cutoff}`,
  retentionMs: retentionDays("RETENTION_EMAIL_OTP_DAYS", 1) * 86_400_000,
});
