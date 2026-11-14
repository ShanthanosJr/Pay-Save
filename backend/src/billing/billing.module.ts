import { Module } from '@nestjs/common';
import { TokensModule } from '../auth/tokens.module';
import {
  BillingController,
  BillingGatewayController,
} from './billing.controller';
import { BillingService } from './billing.service';

/** Pay&Save's own fees through PayHere (ADR-0005). Never circle money. */
@Module({
  imports: [TokensModule],
  controllers: [BillingController, BillingGatewayController],
  providers: [BillingService],
})
export class BillingModule {}
