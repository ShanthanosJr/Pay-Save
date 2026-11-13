import {
  applyDecorators,
  CanActivate,
  createParamDecorator,
  ExecutionContext,
  Inject,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { Pool } from 'pg';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { matchTotp } from './totp';

export const STAFF_ROLES = ['support', 'reviewer', 'admin'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
const RANK: Record<StaffRole, number> = { support: 1, reviewer: 2, admin: 3 };

/** Short: a forgotten browser tab should not stay signed in for long. */
export const STAFF_SESSION_SECONDS = 30 * 60;
const MAX_FAILED_LOGINS = 5;
const LOCK_MINUTES = 15;
/** Staff tokens use their own audience, so an app token can never pass as one. */
const AUDIENCE = 'payandsave-staff';

export interface Staff {
  id: string;
  email: string;
  name: string;
  role: StaffRole;
}

type StaffRequest = Request & { staff?: Staff; id?: string };

const badLogin = () =>
  new AppException(
    401,
    'STAFF_LOGIN_FAILED',
    'Email, password or code is wrong',
  );

@Injectable()
export class StaffAuthService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly jwt: JwtService,
    private readonly crypto: CryptoService,
  ) {}

  /** Password and a fresh authenticator code, every time. */
  async login(
    email: string,
    password: string,
    code: string,
  ): Promise<{ token: string; expiresIn: number; staff: Staff }> {
    const now = this.clock.now();
    const { rows } = await this.pool.query<{
      id: string;
      email: string;
      name: string;
      role: StaffRole;
      password_hash: string;
      totp_secret_enc: Buffer;
      totp_last_step: string;
      locked_until: Date | null;
      disabled_at: Date | null;
    }>(
      `SELECT id, email, name, role, password_hash, totp_secret_enc, totp_last_step,
              locked_until, disabled_at
       FROM staff_accounts WHERE email = $1`,
      [email.trim().toLowerCase()],
    );
    const s = rows[0];
    if (!s || s.disabled_at) throw badLogin();
    if (s.locked_until && s.locked_until > now)
      throw new AppException(
        423,
        'STAFF_LOCKED',
        'Too many attempts. Try again later',
      );
    const passwordOk = await this.crypto.verifyPassword(
      password,
      s.password_hash,
    );
    const secret = this.crypto.decryptPii(s.totp_secret_enc, 'staff_totp');
    const step = passwordOk ? matchTotp(secret, code, now) : null;
    if (step === null || step <= Number(s.totp_last_step)) {
      await this.pool.query(
        `UPDATE staff_accounts
         SET failed_logins = failed_logins + 1,
             locked_until = CASE WHEN failed_logins + 1 >= $2
                                 THEN $3::timestamptz + make_interval(mins => $4) END
         WHERE id = $1`,
        [s.id, MAX_FAILED_LOGINS, now, LOCK_MINUTES],
      );
      throw badLogin();
    }
    // the same code cannot be replayed, even inside its 30 seconds
    await this.pool.query(
      `UPDATE staff_accounts
       SET failed_logins = 0, locked_until = NULL, totp_last_step = $2, last_login_at = $3
       WHERE id = $1`,
      [s.id, step, now],
    );
    const staff: Staff = {
      id: s.id,
      email: s.email,
      name: s.name,
      role: s.role,
    };
    const token = await this.jwt.signAsync(
      { sub: s.id, typ: 'staff' },
      {
        secret: this.cfg.jwtAccessSecret,
        audience: AUDIENCE,
        expiresIn: STAFF_SESSION_SECONDS,
      },
    );
    return { token, expiresIn: STAFF_SESSION_SECONDS, staff };
  }

  async verify(token: string): Promise<Staff | null> {
    let sub: string | undefined;
    try {
      const p = await this.jwt.verifyAsync<{ sub?: string; typ?: string }>(
        token,
        {
          secret: this.cfg.jwtAccessSecret,
          audience: AUDIENCE,
        },
      );
      sub = p.typ === 'staff' ? p.sub : undefined;
    } catch {
      return null;
    }
    if (!sub) return null;
    // re-read every request: disabling an account ends its sessions at once
    const { rows } = await this.pool.query<Staff>(
      `SELECT id, email, name, role FROM staff_accounts WHERE id = $1 AND disabled_at IS NULL`,
      [sub],
    );
    return rows[0] ?? null;
  }
}

const STAFF_ROLE = 'staffRole';

@Injectable()
export class StaffGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly auth: StaffAuthService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const required = this.reflector.get<StaffRole | undefined>(
      STAFF_ROLE,
      context.getHandler(),
    );
    if (!required) throw new Error('StaffGuard used without @StaffRole');
    const req = context.switchToHttp().getRequest<StaffRequest>();
    const [scheme, token] = (req.headers.authorization ?? '').split(' ');
    const staff =
      scheme === 'Bearer' && token ? await this.auth.verify(token) : null;
    if (!staff) throw new AppException(401, 'UNAUTHORIZED', 'Unauthorized');
    if (RANK[staff.role] < RANK[required])
      throw new AppException(403, 'FORBIDDEN_ROLE', 'Your role cannot do this');
    req.staff = staff;
    return true;
  }
}

/** Minimum staff role for a route: support < reviewer < admin. */
export const StaffRole = (role: StaffRole) =>
  applyDecorators(SetMetadata(STAFF_ROLE, role), UseGuards(StaffGuard));

export interface StaffContext {
  staff: Staff;
  requestId: string | null;
}

export const CurrentStaff = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): StaffContext => {
    const req = ctx.switchToHttp().getRequest<StaffRequest>();
    if (!req.staff) throw new Error('CurrentStaff used without @StaffRole');
    return { staff: req.staff, requestId: req.id ? String(req.id) : null };
  },
);
