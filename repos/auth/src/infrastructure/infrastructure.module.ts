import { Module } from "@nestjs/common";
import { RetentionModule } from "@tap/kernel/infrastructure";
import { UserRepository } from "src/domain/repositories/user.repository";
import { AuthPrismaModule } from "./prisma/prisma-kernel.module";
import { UserPrismaRepository } from "./repositories/user-prisma.repository";
import { emailOtpRetention } from "./retention/email-otp-retention";

@Module({
  imports: [AuthPrismaModule, RetentionModule.forRoot([emailOtpRetention])],
  providers: [
    UserPrismaRepository,
    { provide: UserRepository, useExisting: UserPrismaRepository },
  ],
  exports: [AuthPrismaModule, UserRepository],
})
export class InfrastructureModule {}
