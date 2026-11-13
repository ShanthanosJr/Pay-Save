import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { RedeemPromoDto } from './plans.dto';
import { PlansService } from './plans.service';

@Controller()
@UseGuards(JwtAuthGuard)
export class PlansController {
  constructor(private readonly plans: PlansService) {}

  /** What can be bought, with prices in minor units. */
  @Get('plans')
  async catalogue() {
    return { plans: await this.plans.catalogue() };
  }

  @Get('users/me/plan')
  mine(@CurrentUser() user: AuthUser) {
    return this.plans.mine(user.id);
  }

  @Post('users/me/plan/promo')
  @HttpCode(200)
  // codes are short: slow down guessing
  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  redeem(@CurrentUser() user: AuthUser, @Body() dto: RedeemPromoDto) {
    return this.plans.redeemPromo(user.id, dto.code);
  }
}
