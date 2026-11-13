import { Global, Module } from '@nestjs/common';
import { TokensModule } from '../auth/tokens.module';
import { PlansController } from './plans.controller';
import { PlansService } from './plans.service';

/** Plans, entitlements, promo codes and the organizer SMS quota (C3). */
@Global()
@Module({
  imports: [TokensModule],
  controllers: [PlansController],
  providers: [PlansService],
  exports: [PlansService],
})
export class PlansModule {}
