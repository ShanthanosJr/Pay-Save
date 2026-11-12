import {
  Body,
  Controller,
  Get,
  HttpCode,
  Post,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { IsString, Length } from 'class-validator';
import type { Response } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { AccountService } from './account.service';

export class DeleteAccountDto {
  @IsString()
  @Length(1, 128)
  password!: string;
}

@Controller('users/me')
@UseGuards(JwtAuthGuard)
export class AccountController {
  constructor(private readonly account: AccountService) {}

  /** A copy of everything held about me, as a JSON file. */
  @Get('export')
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  async export(
    @CurrentUser() user: AuthUser,
    @Res() res: Response,
  ): Promise<void> {
    const data = await this.account.export(user.id);
    res
      .status(200)
      .set({
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition':
          'attachment; filename="pay-and-save-my-data.json"',
        'Cache-Control': 'no-store',
      })
      .send(JSON.stringify(data, null, 2));
  }

  /** Deletes the account (password required). Circle records stay, pseudonymised. */
  @Post('delete')
  @HttpCode(204)
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  async delete(
    @CurrentUser() user: AuthUser,
    @Body() dto: DeleteAccountDto,
  ): Promise<void> {
    await this.account.delete(user.id, dto.password);
  }
}
