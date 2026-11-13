import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CryptoService } from '../common/crypto/crypto.service';
import { PG_POOL } from '../database/database.module';
import type { StaffRole } from './staff-auth';
import { newTotpSecret, otpauthUri } from './totp';

/** Creating staff happens from the command line (create-staff), never over HTTP. */
@Injectable()
export class StaffAccountsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly crypto: CryptoService,
  ) {}

  async create(s: {
    email: string;
    name: string;
    role: StaffRole;
    password: string;
  }): Promise<{ id: string; otpauthUri: string; secret: string }> {
    if (s.password.length < 12)
      throw new Error('staff passwords need at least 12 characters');
    const email = s.email.trim().toLowerCase();
    const secret = newTotpSecret();
    const { rows } = await this.pool.query<{ id: string }>(
      `INSERT INTO staff_accounts (email, name, role, password_hash, totp_secret_enc)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [
        email,
        s.name.trim(),
        s.role,
        await this.crypto.hashPassword(s.password),
        this.crypto.encryptPii(secret, 'staff_totp'),
      ],
    );
    return { id: rows[0].id, secret, otpauthUri: otpauthUri(secret, email) };
  }

  async disable(email: string): Promise<boolean> {
    const { rowCount } = await this.pool.query(
      `UPDATE staff_accounts SET disabled_at = now()
       WHERE email = $1 AND disabled_at IS NULL`,
      [email.trim().toLowerCase()],
    );
    return (rowCount ?? 0) > 0;
  }
}
