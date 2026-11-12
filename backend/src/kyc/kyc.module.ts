import { Module } from '@nestjs/common';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { TokensModule } from '../auth/tokens.module';
import { UsersModule } from '../users/users.module';
import { KYC_PROVIDER } from './kyc-provider';
import { kycProviderFor } from './kyc.providers';
import { KycController } from './kyc.controller';
import { KycService } from './kyc.service';

@Module({
  imports: [TokensModule, UsersModule],
  controllers: [KycController],
  providers: [
    KycService,
    {
      provide: KYC_PROVIDER,
      inject: [APP_CONFIG],
      useFactory: (cfg: AppConfig) => kycProviderFor(cfg.kyc),
    },
  ],
  exports: [KycService],
})
export class KycModule {}
