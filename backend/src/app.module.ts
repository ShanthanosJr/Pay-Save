import { Module, ValidationPipe } from '@nestjs/common';
import { APP_GUARD, APP_PIPE } from '@nestjs/core';
import { ThrottlerModule } from '@nestjs/throttler';
import { AccountModule } from './account/account.module';
import { AdminModule } from './admin/admin.module';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { BillingModule } from './billing/billing.module';
import { TokensModule } from './auth/tokens.module';
import { UserThrottlerGuard } from './common/user-throttler.guard';
import { CirclesModule } from './circles/circles.module';
import { CommonModule } from './common/common.module';
import { ContributionsModule } from './contributions/contributions.module';
import { APP_CONFIG } from './config/app-config';
import type { AppConfig } from './config/app-config';
import { AppConfigModule } from './config/app-config.module';
import { DatabaseModule } from './database/database.module';
import { HealthModule } from './health/health.module';
import { ScheduleModule } from '@nestjs/schedule';
import { NotificationsModule } from './notifications/notifications.module';
import { CommunityModule } from './community/community.module';
import { StatementsModule } from './statements/statements.module';
import { RemindersModule } from './reminders/reminders.module';
import { ReportsModule } from './reports/reports.module';
import { MessagingModule } from './messaging/messaging.module';
import { KycModule } from './kyc/kyc.module';
import { LedgerModule } from './ledger/ledger.module';
import { LedgerExportModule } from './ledger-export/ledger-export.module';
import { PayoutsModule } from './payouts/payouts.module';
import { PlatformModule } from './platform/platform.module';
import { PlansModule } from './plans/plans.module';
import { PushModule } from './push/push.module';
import { SocialModule } from './social/social.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    AppConfigModule,
    CommonModule,
    DatabaseModule,
    MessagingModule,
    ScheduleModule.forRoot(),
    NotificationsModule,
    PushModule,
    PlansModule,
    AdminModule,
    ThrottlerModule.forRootAsync({
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => ({
        throttlers: [{ ttl: 60_000, limit: 120 }],
        skipIf: () => cfg.rateLimitDisabled,
      }),
    }),
    TokensModule,
    HealthModule,
    AuthModule,
    UsersModule,
    KycModule,
    LedgerModule,
    LedgerExportModule,
    CirclesModule,
    ContributionsModule,
    SocialModule,
    PayoutsModule,
    RemindersModule,
    StatementsModule,
    CommunityModule,
    ReportsModule,
    AccountModule,
    PlatformModule,
    BillingModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_GUARD, useClass: UserThrottlerGuard },
    {
      provide: APP_PIPE,
      useValue: new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    },
  ],
})
export class AppModule {}
