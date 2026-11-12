import {
  Body,
  Controller,
  Delete,
  HttpCode,
  Param,
  PipeTransform,
  Put,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { AppException } from '../common/errors/app.exception';
import { PUSH_PLATFORMS, PushService } from './push.service';
import type { PushPlatform } from './push.service';

export class RegisterDeviceDto {
  @IsIn(PUSH_PLATFORMS)
  platform!: PushPlatform;

  @IsOptional()
  @IsString()
  @Matches(/^\d+\.\d+\.\d+([+-][\w.]+)?$/)
  appVersion?: string;
}

/** FCM tokens are long URL-safe strings. */
class DeviceTokenPipe implements PipeTransform<string, string> {
  transform(value: string): string {
    if (!/^[\w:.-]{10,4096}$/.test(value))
      throw new AppException(
        400,
        'INVALID_DEVICE_TOKEN',
        'Invalid device token',
      );
    return value;
  }
}

@Controller('devices')
@UseGuards(JwtAuthGuard)
export class PushController {
  constructor(private readonly push: PushService) {}

  /** Registers this phone for push after sign-in or a token refresh. */
  @Put(':token')
  @HttpCode(204)
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  async register(
    @CurrentUser() user: AuthUser,
    @Param('token', new DeviceTokenPipe()) token: string,
    @Body() dto: RegisterDeviceDto,
  ): Promise<void> {
    await this.push.register(user.id, { token, ...dto });
  }

  /** Stops push to this phone (sign-out). */
  @Delete(':token')
  @HttpCode(204)
  async unregister(
    @CurrentUser() user: AuthUser,
    @Param('token', new DeviceTokenPipe()) token: string,
  ): Promise<void> {
    await this.push.unregister(user.id, token);
  }
}
