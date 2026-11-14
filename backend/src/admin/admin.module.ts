import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { RiskService } from './risk.service';
import { StaffAccountsService } from './staff-accounts.service';
import { StaffAuthService, StaffGuard } from './staff-auth';

/** Back office: staff sign-in, review queues, fraud rules, bans, plan grants, audit (C3). */
@Module({
  imports: [JwtModule.register({})],
  controllers: [AdminController],
  providers: [
    AdminService,
    RiskService,
    StaffAuthService,
    StaffGuard,
    StaffAccountsService,
  ],
  exports: [StaffAccountsService, RiskService],
})
export class AdminModule {}
