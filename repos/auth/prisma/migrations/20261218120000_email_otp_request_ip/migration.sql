-- Limite de pedidos de OTP por IP (US-23, ADR-012): só o hash do IP.
ALTER TABLE "EmailOtp" ADD COLUMN "requestIpHash" TEXT;

CREATE INDEX "EmailOtp_requestIpHash_createdAt_idx" ON "EmailOtp"("requestIpHash", "createdAt");
