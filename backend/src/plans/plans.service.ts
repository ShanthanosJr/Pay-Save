import { Inject, Injectable } from '@nestjs/common';
import { Pool } from 'pg';
import { CIRCLE_TIME_ZONE, localDate } from '../circles/domain/schedule';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { Db, toIntOrNull, withTransaction } from '../database/transaction';
import { inRollout } from '../platform/platform.service';

export const PLAN_LIMITS_FLAG = 'plan_limits';
export const FREE_PLAN = 'free';

export interface Plan {
  code: string;
  name: string;
  rank: number;
  maxActiveCircles: number | null;
  maxMembersPerCircle: number | null;
  smsPerMonth: number;
  reports: boolean;
  bulkCash: boolean;
  badge: boolean;
  priceMonthMinor: number | null;
  priceYearMinor: number | null;
}

export interface Entitlements {
  plan: Plan;
  /** End of the paid period; null on Free. */
  until: string | null;
  source: 'free' | 'promo' | 'staff' | 'payment';
  /** False while the plan_limits flag is off for this person: limits are shown, not applied. */
  enforced: boolean;
  usage: {
    activeCircles: number;
    smsThisMonth: number;
    smsSkippedThisMonth: number;
  };
}

interface PlanRow {
  code: string;
  name: string;
  rank: number;
  max_active_circles: number | null;
  max_members_per_circle: number | null;
  sms_per_month: number;
  reports: boolean;
  bulk_cash: boolean;
  badge: boolean;
  price_month_minor: string | null;
  price_year_minor: string | null;
}

const PLAN_COLUMNS = `p.code, p.name, p.rank, p.max_active_circles, p.max_members_per_circle,
  p.sms_per_month, p.reports, p.bulk_cash, p.badge, p.price_month_minor, p.price_year_minor`;

const toPlan = (r: PlanRow): Plan => ({
  code: r.code,
  name: r.name,
  rank: r.rank,
  maxActiveCircles: r.max_active_circles,
  maxMembersPerCircle: r.max_members_per_circle,
  smsPerMonth: r.sms_per_month,
  reports: r.reports,
  bulkCash: r.bulk_cash,
  badge: r.badge,
  priceMonthMinor: toIntOrNull(r.price_month_minor),
  priceYearMinor: toIntOrNull(r.price_year_minor),
});

export const planLimit = (
  code: 'PLAN_LIMIT_CIRCLES' | 'PLAN_LIMIT_MEMBERS',
  limit: number,
  plan: string,
) =>
  new AppException(
    403,
    code,
    code === 'PLAN_LIMIT_CIRCLES'
      ? `Your plan lets you organize ${limit} circles at a time`
      : `Your plan allows up to ${limit} members per circle`,
    { limit, plan },
  );

/** First day of the Sri Lanka calendar month of `at`, as YYYY-MM-01. */
export const monthOf = (at: Date): string =>
  `${localDate(at, CIRCLE_TIME_ZONE).slice(0, 7)}-01`;

/**
 * What a person's plan lets them do (§7.1). Limits apply to organizing only:
 * joining and paying are always free, and Pay&Save never takes a share of a pot.
 */
@Injectable()
export class PlansService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async catalogue(): Promise<Plan[]> {
    const { rows } = await this.pool.query<PlanRow>(
      `SELECT ${PLAN_COLUMNS} FROM plans p WHERE p.active ORDER BY p.rank`,
    );
    return rows.map(toPlan);
  }

  mine(userId: string): Promise<Entitlements> {
    return this.entitlements(this.pool, userId);
  }

  async entitlements(db: Db, userId: string): Promise<Entitlements> {
    const now = this.clock.now();
    const { rows } = await db.query<
      PlanRow & { until: Date | null; source: Entitlements['source'] }
    >(
      `SELECT ${PLAN_COLUMNS}, g.ends_at AS until, g.source
       FROM plan_grants g JOIN plans p ON p.code = g.plan_code
       WHERE g.user_id = $1 AND g.starts_at <= $2 AND COALESCE(g.ended_at, g.ends_at) > $2
       ORDER BY p.rank DESC, g.ends_at DESC LIMIT 1`,
      [userId, now],
    );
    let plan: Plan;
    let until: string | null = null;
    let source: Entitlements['source'] = 'free';
    if (rows[0]) {
      plan = toPlan(rows[0]);
      // stacked grants (promo, then a payment) run back to back
      until = (await this.paidUntil(db, userId, plan.code)).toISOString();
      source = rows[0].source;
    } else {
      plan = await this.plan(db, FREE_PLAN);
    }
    const usage = await db.query<{
      circles: number;
      sent: number | null;
      skipped: number | null;
    }>(
      `SELECT (SELECT count(*)::int FROM circle_members m JOIN circles c ON c.id = m.circle_id
               WHERE m.user_id = $1 AND m.role = 'organizer' AND m.left_cycle IS NULL
                 AND c.status IN ('draft', 'active')) AS circles,
              s.sent, s.skipped
       FROM (SELECT 1) one LEFT JOIN sms_usage s ON s.user_id = $1 AND s.month = $2`,
      [userId, monthOf(now)],
    );
    const u = usage.rows[0];
    return {
      plan,
      until,
      source,
      enforced: await this.enforced(db, userId),
      usage: {
        activeCircles: u.circles,
        smsThisMonth: u.sent ?? 0,
        smsSkippedThisMonth: u.skipped ?? 0,
      },
    };
  }

  /** Called by circle creation, inside its transaction. */
  async assertCanOrganize(
    db: Db,
    userId: string,
    plannedCycles: number,
  ): Promise<void> {
    const e = await this.entitlements(db, userId);
    if (!e.enforced) return;
    const { maxActiveCircles, maxMembersPerCircle, code } = e.plan;
    if (maxActiveCircles !== null && e.usage.activeCircles >= maxActiveCircles)
      throw planLimit('PLAN_LIMIT_CIRCLES', maxActiveCircles, code);
    // one turn per member, so the planned turns are the member count
    if (maxMembersPerCircle !== null && plannedCycles > maxMembersPerCircle)
      throw planLimit('PLAN_LIMIT_MEMBERS', maxMembersPerCircle, code);
  }

  /**
   * Counts one reminder text against the circle organizer's monthly quota.
   * False = over quota: the member still gets push and the in-app notice.
   */
  async claimSms(organizerId: string): Promise<boolean> {
    const e = await this.entitlements(this.pool, organizerId);
    const month = monthOf(this.clock.now());
    const limit = e.enforced ? e.plan.smsPerMonth : 2_147_483_647;
    const { rowCount } = await this.pool.query(
      `INSERT INTO sms_usage (user_id, month, sent) VALUES ($1, $2, 1)
       ON CONFLICT (user_id, month) DO UPDATE SET sent = sms_usage.sent + 1
       WHERE sms_usage.sent < $3`,
      [organizerId, month, limit],
    );
    if (rowCount) return true;
    await this.pool.query(
      `UPDATE sms_usage SET skipped = skipped + 1 WHERE user_id = $1 AND month = $2`,
      [organizerId, month],
    );
    return false;
  }

  async redeemPromo(userId: string, rawCode: string): Promise<Entitlements> {
    const code = rawCode.trim().toUpperCase().replace(/[\s-]/g, '');
    const invalid = () =>
      new AppException(404, 'PROMO_INVALID', 'This code is not valid');
    if (!/^[A-Z0-9]{4,20}$/.test(code)) throw invalid();
    return withTransaction(this.pool, async (tx) => {
      const now = this.clock.now();
      const { rows } = await tx.query<{
        id: string;
        plan_code: string;
        days: number;
        max_redemptions: number | null;
        redeemed_count: number;
        expires_at: Date | null;
        disabled_at: Date | null;
      }>(
        `SELECT id, plan_code, days, max_redemptions, redeemed_count, expires_at, disabled_at
         FROM promo_codes WHERE code = $1 FOR UPDATE`,
        [code],
      );
      const p = rows[0];
      if (!p || p.disabled_at || (p.expires_at && p.expires_at <= now))
        throw invalid();
      if (p.max_redemptions !== null && p.redeemed_count >= p.max_redemptions)
        throw new AppException(
          409,
          'PROMO_USED_UP',
          'This code has been used up',
        );
      const used = await tx.query(
        'SELECT 1 FROM promo_redemptions WHERE promo_id = $1 AND user_id = $2',
        [p.id, userId],
      );
      if (used.rowCount)
        throw new AppException(
          409,
          'PROMO_ALREADY_REDEEMED',
          'You have already used this code',
        );
      const grantId = await this.grant(tx, {
        userId,
        planCode: p.plan_code,
        days: p.days,
        source: 'promo',
        sourceRef: p.id,
      });
      await tx.query(
        'INSERT INTO promo_redemptions (promo_id, user_id, grant_id) VALUES ($1, $2, $3)',
        [p.id, userId, grantId],
      );
      await tx.query(
        'UPDATE promo_codes SET redeemed_count = redeemed_count + 1 WHERE id = $1',
        [p.id],
      );
      return this.entitlements(tx, userId);
    });
  }

  /** Adds `days` of a plan, starting when the person's current period of it ends. */
  async grant(
    db: Db,
    g: {
      userId: string;
      planCode: string;
      /** Length in days, or in calendar months (paid periods). */
      days?: number;
      months?: number;
      source: 'promo' | 'staff' | 'payment';
      sourceRef: string | null;
    },
  ): Promise<string> {
    await this.plan(db, g.planCode);
    const start = await this.paidUntil(db, g.userId, g.planCode);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO plan_grants (user_id, plan_code, source, source_ref, starts_at, ends_at)
       VALUES ($1, $2, $3, $4, $5::timestamptz,
               $5::timestamptz + make_interval(months => $7::int, days => $6::int))
       RETURNING id`,
      [
        g.userId,
        g.planCode,
        g.source,
        g.sourceRef,
        start,
        g.days ?? 0,
        g.months ?? 0,
      ],
    );
    return rows[0].id;
  }

  /** Now, or the end of the person's last running or queued period of the plan. */
  private async paidUntil(
    db: Db,
    userId: string,
    planCode: string,
  ): Promise<Date> {
    const now = this.clock.now();
    const { rows } = await db.query<{ until: Date | null }>(
      `SELECT max(COALESCE(ended_at, ends_at)) AS until FROM plan_grants
       WHERE user_id = $1 AND plan_code = $2 AND COALESCE(ended_at, ends_at) > $3`,
      [userId, planCode, now],
    );
    const until = rows[0]?.until;
    return until && until > now ? until : now;
  }

  private async plan(db: Db, code: string): Promise<Plan> {
    const { rows } = await db.query<PlanRow>(
      `SELECT ${PLAN_COLUMNS} FROM plans p WHERE p.code = $1`,
      [code],
    );
    if (!rows[0])
      throw new AppException(404, 'PLAN_NOT_FOUND', 'Plan not found');
    return toPlan(rows[0]);
  }

  private async enforced(db: Db, userId: string): Promise<boolean> {
    const { rows } = await db.query<{
      enabled: boolean;
      rollout_percent: number;
    }>('SELECT enabled, rollout_percent FROM feature_flags WHERE key = $1', [
      PLAN_LIMITS_FLAG,
    ]);
    const f = rows[0];
    return (
      !!f && f.enabled && inRollout(PLAN_LIMITS_FLAG, userId, f.rollout_percent)
    );
  }
}
