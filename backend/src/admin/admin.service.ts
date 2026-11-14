import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException } from '../common/errors/app.exception';
import { maskNic, normalizeNic } from '../common/normalize/nic';
import { tryNormalizePhone } from '../common/normalize/phone';
import { PG_POOL } from '../database/database.module';
import { Db, isUuid, withTransaction } from '../database/transaction';
import { PlansService } from '../plans/plans.service';
import type { StaffContext } from './staff-auth';

export type AuditTarget =
  | 'user'
  | 'circle'
  | 'kyc_check'
  | 'report'
  | 'promo'
  | 'grant'
  | 'staff'
  | 'risk_signal';

export type SignalStatus = 'open' | 'actioned' | 'dismissed';

const notFound = (what: string) =>
  new AppException(404, 'NOT_FOUND', `${what} not found`);

export interface UserHit {
  id: string;
  fullName: string | null;
  displayName: string;
  kycTier: number;
  suspendedAt: string | null;
  deletedAt: string | null;
  createdAt: string;
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

/**
 * The back office (CF-OP-01). Every read or change of a person's data writes
 * admin_access_log in the same transaction, so nothing a staff member sees
 * goes unrecorded (CNFR-10).
 */
@Injectable()
export class AdminService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly crypto: CryptoService,
    private readonly plans: PlansService,
  ) {}

  private async log(
    db: Db,
    ctx: StaffContext,
    action: string,
    targetType: AuditTarget | null,
    targetIds: (string | null)[],
    reason: string | null = null,
  ): Promise<void> {
    if (targetIds.length === 0) targetIds = [null];
    await db.query(
      `INSERT INTO admin_access_log (staff_id, action, target_type, target_id, reason, request_id)
       SELECT $1, $2, $3, t, $5, $6 FROM unnest($4::text[]) AS t`,
      [ctx.staff.id, action, targetType, targetIds, reason, ctx.requestId],
    );
  }

  // ---------- people ----------

  /** By phone, NIC, email or id. Each person found is logged, not the query. */
  searchUsers(ctx: StaffContext, q: string): Promise<{ users: UserHit[] }> {
    const term = q.trim();
    const hashes: string[] = [];
    const phone = tryNormalizePhone(term);
    if (phone) hashes.push(this.crypto.lookupHash(phone));
    let nicHash: string | null = null;
    try {
      nicHash = this.crypto.lookupHash(`nic:${normalizeNic(term)}`);
    } catch {
      nicHash = null;
    }
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        full_name: string | null;
        display_name: string;
        kyc_tier: number;
        suspended_at: Date | null;
        deleted_at: Date | null;
        created_at: Date;
      }>(
        `SELECT id, full_name, display_name, kyc_tier, suspended_at, deleted_at, created_at
         FROM users
         WHERE phone_hash = ANY($1::text[]) OR nic_hash = $2 OR email = lower($3)
            OR ($4::uuid IS NOT NULL AND id = $4::uuid)
         ORDER BY created_at LIMIT 20`,
        [hashes, nicHash, term, isUuid(term) ? term : null],
      );
      await this.log(
        tx,
        ctx,
        'user.search',
        'user',
        rows.map((r) => r.id),
      );
      return {
        users: rows.map((r) => ({
          id: r.id,
          fullName: r.full_name,
          displayName: r.display_name,
          kycTier: r.kyc_tier,
          suspendedAt: iso(r.suspended_at),
          deletedAt: iso(r.deleted_at),
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  /** Everything support needs for one person. NIC stays masked. */
  getUser(ctx: StaffContext, userId: string) {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        full_name: string | null;
        display_name: string;
        phone_encrypted: Buffer;
        nic_encrypted: Buffer | null;
        email: string | null;
        kyc_tier: number;
        birth_date: string | null;
        suspended_at: Date | null;
        deleted_at: Date | null;
        created_at: Date;
        banned_reason: string | null;
      }>(
        `SELECT u.id, u.full_name, u.display_name, u.phone_encrypted, u.nic_encrypted, u.email,
                u.kyc_tier, u.birth_date::text AS birth_date, u.suspended_at, u.deleted_at,
                u.created_at, b.reason AS banned_reason
         FROM users u LEFT JOIN banned_identities b ON b.nic_hash = u.nic_hash
         WHERE u.id = $1`,
        [userId],
      );
      const u = rows[0];
      if (!u) throw notFound('Person');
      const q = async <T extends object>(sql: string): Promise<T[]> =>
        (await tx.query<T>(sql, [userId])).rows;
      const circles = await q<{
        id: string;
        name: string;
        status: string;
        role: string;
        members: number;
      }>(
        `SELECT c.id, c.name, c.status::text AS status, m.role,
                (SELECT count(*)::int FROM circle_members x
                 WHERE x.circle_id = c.id AND x.left_cycle IS NULL) AS members
         FROM circle_members m JOIN circles c ON c.id = m.circle_id
         WHERE m.user_id = $1 AND m.left_cycle IS NULL ORDER BY c.created_at DESC`,
      );
      const kyc = await q<{
        id: string;
        status: string;
        reasons: string[];
        created_at: Date;
      }>(
        `SELECT id, status, reasons, created_at FROM kyc_checks
         WHERE user_id = $1 ORDER BY created_at DESC LIMIT 10`,
      );
      const reports = await q<{ against: number; made: number }>(
        `SELECT (SELECT count(*)::int FROM user_reports WHERE target_user_id = $1) AS against,
                (SELECT count(*)::int FROM user_reports WHERE reporter_id = $1) AS made`,
      );
      const grants = await q<{
        id: string;
        plan_code: string;
        source: string;
        starts_at: Date;
        ends_at: Date;
        ended_at: Date | null;
        end_reason: string | null;
      }>(
        `SELECT id, plan_code, source, starts_at, ends_at, ended_at, end_reason
         FROM plan_grants WHERE user_id = $1 ORDER BY starts_at DESC LIMIT 20`,
      );
      await this.log(tx, ctx, 'user.view', 'user', [userId]);
      return {
        id: u.id,
        fullName: u.full_name,
        displayName: u.display_name,
        phone: u.deleted_at
          ? null
          : this.crypto.decryptPii(u.phone_encrypted, 'phone'),
        nic: u.nic_encrypted
          ? maskNic(this.crypto.decryptPii(u.nic_encrypted, 'nic'))
          : null,
        email: u.email,
        birthDate: u.birth_date,
        kycTier: u.kyc_tier,
        suspendedAt: iso(u.suspended_at),
        bannedReason: u.banned_reason,
        deletedAt: iso(u.deleted_at),
        createdAt: u.created_at.toISOString(),
        plan: await this.plans.entitlements(tx, userId),
        circles,
        kycChecks: kyc.map((k) => ({
          id: k.id,
          status: k.status,
          reasons: k.reasons,
          createdAt: k.created_at.toISOString(),
        })),
        reports: reports[0],
        grants: grants.map((g) => ({
          id: g.id,
          planCode: g.plan_code,
          source: g.source,
          startsAt: g.starts_at.toISOString(),
          endsAt: g.ends_at.toISOString(),
          endedAt: iso(g.ended_at),
          endReason: g.end_reason,
        })),
      };
    });
  }

  /** Ends every session and bans the NIC, so a new phone number does not help. */
  suspend(ctx: StaffContext, userId: string, reason: string): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{ nic_hash: string | null }>(
        'SELECT nic_hash FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      if (!rows[0]) throw notFound('Person');
      await tx.query(
        `UPDATE users SET suspended_at = COALESCE(suspended_at, $2), refresh_token_hash = NULL,
                updated_at = now() WHERE id = $1`,
        [userId, this.clock.now()],
      );
      if (rows[0].nic_hash)
        await tx.query(
          `INSERT INTO banned_identities (nic_hash, user_id, reason, banned_by_staff)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (nic_hash) DO UPDATE
             SET reason = EXCLUDED.reason, banned_by_staff = EXCLUDED.banned_by_staff, banned_at = now()`,
          [rows[0].nic_hash, userId, reason, ctx.staff.id],
        );
      await this.log(tx, ctx, 'user.suspend', 'user', [userId], reason);
    });
  }

  unsuspend(ctx: StaffContext, userId: string, reason: string): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{ nic_hash: string | null }>(
        'SELECT nic_hash FROM users WHERE id = $1 FOR UPDATE',
        [userId],
      );
      if (!rows[0]) throw notFound('Person');
      await tx.query(
        'UPDATE users SET suspended_at = NULL, updated_at = now() WHERE id = $1',
        [userId],
      );
      if (rows[0].nic_hash)
        await tx.query('DELETE FROM banned_identities WHERE nic_hash = $1', [
          rows[0].nic_hash,
        ]);
      await this.log(tx, ctx, 'user.unsuspend', 'user', [userId], reason);
    });
  }

  // ---------- identity checks ----------

  kycQueue(ctx: StaffContext) {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        user_id: string;
        full_name: string | null;
        provider: string;
        provider_ref: string | null;
        reasons: string[];
        nic_matches: boolean | null;
        name_matches: boolean | null;
        liveness_passed: boolean | null;
        face_match_bp: number | null;
        created_at: Date;
      }>(
        `SELECT k.id, k.user_id, u.full_name, k.provider, k.provider_ref, k.reasons, k.nic_matches,
                k.name_matches, k.liveness_passed, k.face_match_bp, k.created_at
         FROM kyc_checks k JOIN users u ON u.id = k.user_id
         WHERE k.status = 'needs_review' ORDER BY k.created_at LIMIT 50`,
      );
      await this.log(
        tx,
        ctx,
        'kyc.queue',
        'kyc_check',
        rows.map((r) => r.id),
      );
      return {
        checks: rows.map((r) => ({
          id: r.id,
          userId: r.user_id,
          fullName: r.full_name,
          provider: r.provider,
          providerRef: r.provider_ref,
          reasons: r.reasons,
          nicMatches: r.nic_matches,
          nameMatches: r.name_matches,
          livenessPassed: r.liveness_passed,
          faceMatchBp: r.face_match_bp,
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  decideKyc(
    ctx: StaffContext,
    checkId: string,
    decision: 'approved' | 'rejected',
    note: string,
  ): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const now = this.clock.now();
      const { rows } = await tx.query<{ user_id: string }>(
        `UPDATE kyc_checks
         SET status = $2, decided_at = $3, reviewed_by_staff = $4, review_note = $5
         WHERE id = $1 AND status = 'needs_review'
         RETURNING user_id`,
        [checkId, decision, now, ctx.staff.id, note],
      );
      if (!rows[0])
        throw new AppException(
          409,
          'KYC_NOT_PENDING',
          'This check is not waiting for review',
        );
      if (decision === 'approved')
        await tx.query(
          `UPDATE users SET kyc_tier = GREATEST(kyc_tier, 1), kyc_verified_at = $2, updated_at = now()
           WHERE id = $1`,
          [rows[0].user_id, now],
        );
      await this.log(
        tx,
        ctx,
        `kyc.${decision === 'approved' ? 'approve' : 'reject'}`,
        'kyc_check',
        [checkId],
        note,
      );
    });
  }

  // ---------- reports ----------

  reportsQueue(ctx: StaffContext, status: 'open' | 'actioned' | 'dismissed') {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        reason: string;
        details: string | null;
        status: string;
        created_at: Date;
        reporter_id: string;
        reporter_name: string;
        target_user_id: string | null;
        target_user_name: string | null;
        target_circle_id: string | null;
        target_circle_name: string | null;
        reports_on_target: number;
        resolution: string | null;
      }>(
        `SELECT r.id, r.reason, r.details, r.status, r.created_at, r.resolution,
                r.reporter_id, rp.display_name AS reporter_name,
                r.target_user_id, tu.display_name AS target_user_name,
                r.target_circle_id, tc.name AS target_circle_name,
                (SELECT count(*)::int FROM user_reports o
                 WHERE o.target_user_id IS NOT DISTINCT FROM r.target_user_id
                   AND o.target_circle_id IS NOT DISTINCT FROM r.target_circle_id) AS reports_on_target
         FROM user_reports r
         JOIN users rp ON rp.id = r.reporter_id
         LEFT JOIN users tu ON tu.id = r.target_user_id
         LEFT JOIN circles tc ON tc.id = r.target_circle_id
         WHERE r.status = $1
         ORDER BY reports_on_target DESC, r.created_at LIMIT 50`,
        [status],
      );
      await this.log(
        tx,
        ctx,
        'report.queue',
        'report',
        rows.map((r) => r.id),
      );
      return {
        reports: rows.map((r) => ({
          id: r.id,
          reason: r.reason,
          details: r.details,
          status: r.status,
          resolution: r.resolution,
          createdAt: r.created_at.toISOString(),
          reporter: { id: r.reporter_id, name: r.reporter_name },
          targetUser: r.target_user_id
            ? { id: r.target_user_id, name: r.target_user_name }
            : null,
          targetCircle: r.target_circle_id
            ? { id: r.target_circle_id, name: r.target_circle_name }
            : null,
          reportsOnTarget: r.reports_on_target,
        })),
      };
    });
  }

  resolveReport(
    ctx: StaffContext,
    reportId: string,
    status: 'actioned' | 'dismissed',
    resolution: string,
  ): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE user_reports
         SET status = $2, resolution = $3, handled_by_staff = $4, handled_at = $5
         WHERE id = $1 AND status = 'open'`,
        [reportId, status, resolution, ctx.staff.id, this.clock.now()],
      );
      if (!rowCount)
        throw new AppException(
          409,
          'REPORT_NOT_OPEN',
          'This report is already handled',
        );
      await this.log(
        tx,
        ctx,
        `report.${status === 'actioned' ? 'action' : 'dismiss'}`,
        'report',
        [reportId],
        resolution,
      );
    });
  }

  // ---------- risk signals (fraud rules v1) ----------

  /** Highest severity first, then oldest. Counts cover every open signal. */
  riskQueue(ctx: StaffContext, status: SignalStatus) {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{
        id: string;
        rule: string;
        severity: string;
        subject_type: 'user' | 'circle';
        subject_id: string;
        subject_name: string | null;
        details: Record<string, unknown>;
        status: string;
        resolution: string | null;
        evidence_at: Date;
        created_at: Date;
      }>(
        `SELECT s.id, s.rule, s.severity, s.subject_type, s.subject_id, s.details, s.status,
                s.resolution, s.evidence_at, s.created_at,
                CASE s.subject_type WHEN 'user' THEN u.display_name ELSE c.name END AS subject_name
         FROM risk_signals s
         LEFT JOIN users u ON s.subject_type = 'user' AND u.id = s.subject_id
         LEFT JOIN circles c ON s.subject_type = 'circle' AND c.id = s.subject_id
         WHERE s.status = $1
         ORDER BY CASE s.severity WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
                  s.created_at
         LIMIT 100`,
        [status],
      );
      const counts = await tx.query<{ severity: string; n: number }>(
        `SELECT severity, count(*)::int AS n FROM risk_signals
         WHERE status = 'open' GROUP BY severity`,
      );
      await this.log(
        tx,
        ctx,
        'risk.queue',
        'risk_signal',
        rows.map((r) => r.id),
      );
      const open = { high: 0, medium: 0, low: 0 };
      for (const c of counts.rows) open[c.severity as keyof typeof open] = c.n;
      return {
        open,
        signals: rows.map((r) => ({
          id: r.id,
          rule: r.rule,
          severity: r.severity,
          subject: {
            type: r.subject_type,
            id: r.subject_id,
            name: r.subject_name,
          },
          details: r.details,
          status: r.status,
          resolution: r.resolution,
          evidenceAt: r.evidence_at.toISOString(),
          createdAt: r.created_at.toISOString(),
        })),
      };
    });
  }

  resolveRisk(
    ctx: StaffContext,
    signalId: string,
    status: 'actioned' | 'dismissed',
    resolution: string,
  ): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE risk_signals
         SET status = $2, resolution = $3, handled_by_staff = $4, handled_at = $5
         WHERE id = $1 AND status = 'open'`,
        [signalId, status, resolution, ctx.staff.id, this.clock.now()],
      );
      if (!rowCount)
        throw new AppException(
          409,
          'SIGNAL_NOT_OPEN',
          'This signal is already handled',
        );
      await this.log(
        tx,
        ctx,
        `risk.${status === 'actioned' ? 'action' : 'dismiss'}`,
        'risk_signal',
        [signalId],
        resolution,
      );
    });
  }

  /** Records that a staff member ran the rules by hand. */
  logRiskScan(ctx: StaffContext, raised: Record<string, number>) {
    return this.log(
      this.pool,
      ctx,
      'risk.scan',
      null,
      [],
      Object.entries(raised)
        .map(([k, v]) => `${k}=${v}`)
        .join(' '),
    );
  }

  // ---------- plans ----------

  grantPlan(
    ctx: StaffContext,
    userId: string,
    planCode: string,
    days: number,
    reason: string,
  ) {
    return withTransaction(this.pool, async (tx) => {
      const exists = await tx.query('SELECT 1 FROM users WHERE id = $1', [
        userId,
      ]);
      if (!exists.rowCount) throw notFound('Person');
      const grantId = await this.plans.grant(tx, {
        userId,
        planCode,
        days,
        source: 'staff',
        sourceRef: ctx.staff.id,
      });
      await this.log(
        tx,
        ctx,
        'plan.grant',
        'user',
        [userId],
        `${planCode} +${days}d: ${reason}`,
      );
      return { grantId, plan: await this.plans.entitlements(tx, userId) };
    });
  }

  /** Refund or revoke: the period stops now; the row stays. */
  endGrant(ctx: StaffContext, grantId: string, reason: string): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const { rowCount } = await tx.query(
        `UPDATE plan_grants SET ended_at = GREATEST(starts_at, $2), end_reason = $3
         WHERE id = $1 AND ended_at IS NULL AND ends_at > $2`,
        [grantId, this.clock.now(), reason],
      );
      if (!rowCount)
        throw new AppException(
          409,
          'GRANT_NOT_RUNNING',
          'This plan period has already ended',
        );
      await this.log(tx, ctx, 'plan.end', 'grant', [grantId], reason);
    });
  }

  createPromo(
    ctx: StaffContext,
    p: {
      code: string;
      planCode: string;
      days: number;
      maxRedemptions?: number;
      expiresAt?: string;
      note?: string;
    },
  ) {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{ id: string }>(
        `INSERT INTO promo_codes (code, plan_code, days, max_redemptions, expires_at, note, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (code) DO NOTHING RETURNING id`,
        [
          p.code.toUpperCase(),
          p.planCode,
          p.days,
          p.maxRedemptions ?? null,
          p.expiresAt ?? null,
          p.note ?? null,
          ctx.staff.id,
        ],
      );
      if (!rows[0])
        throw new AppException(409, 'PROMO_EXISTS', 'That code already exists');
      await this.log(
        tx,
        ctx,
        'promo.create',
        'promo',
        [rows[0].id],
        p.note ?? null,
      );
      return { id: rows[0].id };
    });
  }

  async listPromos() {
    const { rows } = await this.pool.query<{
      id: string;
      code: string;
      plan_code: string;
      days: number;
      max_redemptions: number | null;
      redeemed_count: number;
      expires_at: Date | null;
      disabled_at: Date | null;
      note: string | null;
    }>(
      `SELECT id, code, plan_code, days, max_redemptions, redeemed_count, expires_at, disabled_at, note
       FROM promo_codes ORDER BY created_at DESC LIMIT 200`,
    );
    return {
      promos: rows.map((r) => ({
        id: r.id,
        code: r.code,
        planCode: r.plan_code,
        days: r.days,
        maxRedemptions: r.max_redemptions,
        redeemed: r.redeemed_count,
        expiresAt: iso(r.expires_at),
        disabledAt: iso(r.disabled_at),
        note: r.note,
      })),
    };
  }

  // ---------- audit ----------

  /** Who looked at or changed this, newest first. Reading the log is logged too. */
  audit(ctx: StaffContext, targetType: AuditTarget, targetId: string) {
    return withTransaction(this.pool, async (tx) => {
      const { rows } = await tx.query<{
        action: string;
        reason: string | null;
        at: Date;
        staff_name: string;
        staff_email: string;
      }>(
        `SELECT l.action, l.reason, l.at, s.name AS staff_name, s.email AS staff_email
         FROM admin_access_log l JOIN staff_accounts s ON s.id = l.staff_id
         WHERE l.target_type = $1 AND l.target_id = $2
         ORDER BY l.at DESC LIMIT 200`,
        [targetType, targetId],
      );
      await this.log(tx, ctx, 'audit.view', targetType, [targetId]);
      return {
        entries: rows.map((r) => ({
          action: r.action,
          reason: r.reason,
          at: r.at.toISOString(),
          staff: { name: r.staff_name, email: r.staff_email },
        })),
      };
    });
  }
}
