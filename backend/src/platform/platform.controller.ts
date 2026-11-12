import {
  Body,
  Controller,
  Get,
  Header,
  HttpCode,
  Inject,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsIn,
  IsISO8601,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  ValidateNested,
} from 'class-validator';
import type { Request } from 'express';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard } from '../auth/jwt-auth.guard';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { TokenService } from '../auth/token.service';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import {
  PLATFORMS,
  PlatformService,
  SUPPORT_CATEGORIES,
} from './platform.service';
import type { Platform, SupportCategory } from './platform.service';

const VERSION = /^\d+\.\d+\.\d+([+-][\w.]+)?$/;
const trim = ({ value }: { value: unknown }): unknown =>
  typeof value === 'string' ? value.trim() : value;

export class AppConfigQuery {
  @IsIn(PLATFORMS)
  platform!: Platform;

  @IsOptional()
  @Matches(VERSION)
  version?: string;
}

export class CreateTicketDto {
  @IsIn(SUPPORT_CATEGORIES)
  category!: SupportCategory;

  @Transform(trim)
  @IsString()
  @Length(10, 2000)
  message!: string;

  @IsOptional()
  @IsUUID()
  circleId?: string;

  @IsOptional()
  @IsIn(PLATFORMS)
  platform?: Platform;

  @IsOptional()
  @Matches(VERSION)
  appVersion?: string;
}

export class EventDto {
  @IsString()
  @Length(2, 48)
  name!: string;

  @IsOptional()
  @IsISO8601()
  at?: string;

  @IsOptional()
  @IsObject()
  props?: Record<string, unknown>;
}

export class EventsDto {
  @IsUUID()
  sessionId!: string;

  @IsIn(PLATFORMS)
  platform!: Platform;

  @IsOptional()
  @Matches(VERSION)
  appVersion?: string;

  @IsArray()
  @ArrayMaxSize(50)
  @ValidateNested({ each: true })
  @Type(() => EventDto)
  events!: EventDto[];
}

/** Settings every app reads on start; no sign-in needed. */
@Controller('app')
export class AppConfigController {
  constructor(private readonly platform: PlatformService) {}

  @Get('config')
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  config(@Query() q: AppConfigQuery) {
    return this.platform.config(q.platform, q.version);
  }

  /** Feature flags for me, including gradual rollouts. */
  @Get('flags')
  @UseGuards(JwtAuthGuard)
  async flags(@CurrentUser() user: AuthUser) {
    return { flags: await this.platform.flagsFor(user.id) };
  }
}

@Controller('support/tickets')
@UseGuards(JwtAuthGuard)
export class SupportController {
  constructor(private readonly platform: PlatformService) {}

  @Post()
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTicketDto) {
    return this.platform.createTicket(user.id, dto);
  }

  @Get()
  mine(@CurrentUser() user: AuthUser) {
    return this.platform.myTickets(user.id);
  }
}

/** Anonymous product analytics; signed-in or not, never personal data. */
@Controller('events')
export class EventsController {
  constructor(
    private readonly platform: PlatformService,
    private readonly tokens: TokenService,
  ) {}

  @Post()
  @HttpCode(202)
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  async track(@Req() req: Request, @Body() dto: EventsDto) {
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    const userId =
      scheme === 'Bearer' && token
        ? await this.tokens.verifyAccess(token)
        : null;
    return this.platform.track(userId, dto);
  }
}

const esc = (s: string) =>
  s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/**
 * Public page Google Play asks for: how to delete a Pay&Save account and
 * what happens to the data. No sign-in, no form, nothing collected.
 */
@Controller('account')
export class AccountDeletionPageController {
  constructor(@Inject(APP_CONFIG) private readonly cfg: AppConfig) {}

  @Get('delete')
  @Header('Content-Type', 'text/html; charset=utf-8')
  @Header('Cache-Control', 'public, max-age=3600')
  @Header(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'",
  )
  page(): string {
    const email = this.cfg.support.email;
    const contact = email
      ? `<p>Can't open the app? Email <a href="mailto:${esc(email)}">${esc(email)}</a> from the address on your account and we will delete it within 30 days.</p>`
      : '';
    return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Delete your Pay&amp;Save account</title>
<style>body{font:16px/1.5 system-ui,sans-serif;max-width:640px;margin:0 auto;padding:24px 16px;color:#121517;background:#fff}h1{font-size:24px}li{margin:6px 0}</style></head>
<body><h1>Delete your Pay&amp;Save account</h1>
<ol><li>Open Pay&amp;Save and sign in.</li><li>Go to <b>Profile → All settings</b>.</li><li>Tap <b>Delete my account</b>, enter your password and confirm.</li></ol>
<h2>What is deleted</h2><p>Your name, phone number, email, NIC, profile photo, payment details, pals and messages are removed at once.</p>
<h2>What is kept</h2><p>Records of circles you took part in stay, shown as “Deleted member”, because other members rely on them. Identity-check results (not photos) are kept for fraud prevention as our privacy notice explains.</p>
<p>You cannot delete your account while you are in a running circle; finish or leave it first.</p>${contact}
</body></html>`;
  }
}
