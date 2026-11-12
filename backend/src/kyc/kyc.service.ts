import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { withTransaction } from '../database/transaction';
import { sniffImageType } from '../users/image-type';
import { UsersService } from '../users/users.service';
import { decideKyc, KycReason, KycStatus } from './kyc-decision';
import { KYC_PROVIDER } from './kyc-provider';
import type { KycImages, KycProvider } from './kyc-provider';
import { kycUnavailable } from './kyc.providers';

/** Attempts per rolling day, so the check cannot be brute-forced with other faces. */
export const KYC_ATTEMPTS_PER_DAY = 3;
export const MAX_KYC_IMAGE_BYTES = 8 * 1024 * 1024;

export interface KycCheckView {
  status: KycStatus;
  reasons: KycReason[];
  createdAt: string;
}

export interface KycState {
  tier: number;
  verifiedAt: string | null;
  /** False until an identity vendor is configured. */
  available: boolean;
  attemptsLeft: number;
  lastCheck: KycCheckView | null;
}

@Injectable()
export class KycService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(KYC_PROVIDER) private readonly provider: KycProvider,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly users: UsersService,
    private readonly crypto: CryptoService,
  ) {}

  async state(userId: string): Promise<KycState> {
    const user = await this.users.getOrThrow(userId);
    const { rows } = await this.pool.query<{
      status: KycStatus;
      reasons: KycReason[];
      created_at: Date;
    }>(
      `SELECT status, reasons, created_at FROM kyc_checks
       WHERE user_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [userId],
    );
    const last = rows[0];
    return {
      tier: user.kycTier,
      verifiedAt: user.kycVerifiedAt ? user.kycVerifiedAt.toISOString() : null,
      available: this.provider.available,
      attemptsLeft: Math.max(
        0,
        KYC_ATTEMPTS_PER_DAY - (await this.attemptsToday(userId)),
      ),
      lastCheck: last
        ? {
            status: last.status,
            reasons: last.reasons,
            createdAt: last.created_at.toISOString(),
          }
        : null,
    };
  }

  /** Tier 1: NIC front and back plus a live selfie, matched to the account. */
  async verify(userId: string, images: Partial<KycImages>): Promise<KycState> {
    if (!this.provider.available) throw kycUnavailable();
    const user = await this.users.getOrThrow(userId);
    if (user.kycTier >= 1)
      throw new AppException(
        409,
        'ALREADY_VERIFIED',
        'You are already verified',
      );
    if (!user.nicEncrypted)
      throw new AppException(409, 'NIC_REQUIRED', 'Add your NIC first');
    const { nicFront, nicBack, selfie } = images;
    if (!nicFront || !nicBack || !selfie)
      throw new AppException(
        400,
        'IMAGE_REQUIRED',
        'Send photos of both sides of the NIC and a selfie',
      );
    for (const img of [nicFront, nicBack, selfie])
      if (!sniffImageType(img))
        throw new AppException(
          415,
          'UNSUPPORTED_IMAGE',
          'Photos must be JPEG, PNG or WebP',
        );
    if ((await this.attemptsToday(userId)) >= KYC_ATTEMPTS_PER_DAY)
      throw new AppException(
        429,
        'KYC_ATTEMPTS_EXCEEDED',
        'Too many attempts today. Try again tomorrow',
      );

    const expected = {
      nic: this.crypto.decryptPii(user.nicEncrypted, 'nic'),
      fullName: user.fullName,
      birthDate: user.birthDate,
    };
    const reading = await this.provider.read(
      { nicFront, nicBack, selfie },
      expected,
    );
    const decision = decideKyc(expected, reading);
    const now = this.clock.now();
    await withTransaction(this.pool, async (tx) => {
      await tx.query(
        `INSERT INTO kyc_checks (user_id, tier, provider, provider_ref, status, reasons,
                                 nic_matches, name_matches, liveness_passed, face_match_bp,
                                 decided_at)
         VALUES ($1, 1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
        [
          userId,
          this.provider.name,
          reading.providerRef,
          decision.status,
          decision.reasons,
          decision.nicMatches,
          decision.nameMatches,
          reading.livenessPassed,
          reading.faceMatchBp,
          decision.status === 'needs_review' ? null : now,
        ],
      );
      if (decision.status === 'approved')
        await tx.query(
          `UPDATE users SET kyc_tier = GREATEST(kyc_tier, 1), kyc_verified_at = $2, updated_at = now()
           WHERE id = $1`,
          [userId, now],
        );
    });
    return this.state(userId);
  }

  private async attemptsToday(userId: string): Promise<number> {
    const { rows } = await this.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM kyc_checks
       WHERE user_id = $1 AND created_at > $2::timestamptz - interval '1 day'`,
      [userId, this.clock.now()],
    );
    return rows[0].n;
  }
}
