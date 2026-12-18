import { Module } from "@nestjs/common";
import { RetentionModule } from "@tap/kernel/infrastructure";
import { EmailOtpStore } from "src/application/auth/ports/email-otp-store";
import { UserRepository } from "src/domain/repositories/user.repository";
import { AuthPrismaModule } from "./prisma/prisma-kernel.module";
import { EmailOtpPrismaStore } from "./repositories/email-otp-prisma.store";
import { UserPrismaRepository } from "./repositories/user-prisma.repository";
import { emailOtpRetention } from "./retention/email-otp-retention";

@Module({
  imports: [AuthPrismaModule, RetentionModule.forRoot([emailOtpRetention])],
  providers: [
    UserPrismaRepository,
    { provide: UserRepository, useExisting: UserPrismaRepository },
    EmailOtpPrismaStore,
    { provide: EmailOtpStore, useExisting: EmailOtpPrismaStore },
  ],
  exports: [AuthPrismaModule, UserRepository, EmailOtpStore],
})
export class InfrastructureModule {}
