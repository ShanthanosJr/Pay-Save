import { Inject, Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Pool } from 'pg';
import { LARGE_POT_MINOR } from '../circles/domain/trust-policy';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { PG_POOL } from '../database/database.module';

export type RiskRule =
  | 'new_organizer_big_pot'
  | 'payout_change_active'
  | 'many_reports'
  | 'organizer_velocity'
  | 'reused_receipt_reference';

/** An account younger than this organizing a large pot is a signal. */
export const NEW_ACCOUNT_DAYS = 30;
/** How far back a payout-detail change in a running circle is looked at. */
export const PAYOUT_CHANGE_DAYS = 7;
/** Distinct people reporting one target within REPORT_WINDOW_DAYS. */
export const REPORT_THRESHOLD = 3;
export const REPORT_WINDOW_DAYS = 30;
/** Circles one person creates within VELOCITY_WINDOW_DAYS. */
export const VELOCITY_THRESHOLD = 3;
export const VELOCITY_WINDOW_DAYS = 7;
/** Bank references shorter than this are too common to compare. */
export const MIN_REFERENCE_LENGTH = 6;
export const REFERENCE_WINDOW_DAYS = 90;

/**
 * Each finder returns rows of (severity, subject_type, subject_id,
 * evidence_at, details) using $1 = now. Details hold numbers and ids only.
 */
const FINDERS: Record<RiskRule, string> = {
  // The fake-organizer pattern: new account, large pot (§5.2 row 1).
  new_organizer_big_pot: `
    SELECT CASE WHEN u.kyc_tier < 1 THEN 'high' ELSE 'medium' END AS severity,
           'circle' AS subject_type, c.id AS subject_id, c.created_at AS evidence_at,
           jsonb_build_object(
             'organizerId', u.id,
             'organizerKycTier', u.kyc_tier,
             'accountAgeDays', floor(extract(epoch FROM c.created_at - u.created_at) / 86400)::int,
             'potPerTurn', jsonb_build_object(
               'count', c.planned_cycles,
               'unitMinor', c.contribution_minor,
               'totalMinor', c.contribution_minor * c.planned_cycles)) AS details
    FROM circles c JOIN users u ON u.id = c.created_by
    WHERE c.status::text IN ('draft', 'active')
      AND c.created_at > $1::timestamptz - interval '${NEW_ACCOUNT_DAYS} days'
      AND c.created_at - u.created_at < interval '${NEW_ACCOUNT_DAYS} days'
      AND c.contribution_minor * c.planned_cycles > ${LARGE_POT_MINOR}`,

  // "Pay my new account" (§5.2 row 3). High when the person is the
  // recipient of an open cycle, so the change could redirect a pot now.
  payout_change_active: `
    SELECT CASE WHEN bool_or(receiving) THEN 'high' ELSE 'medium' END AS severity,
           'user' AS subject_type, user_id AS subject_id, max(changed_at) AS evidence_at,
           jsonb_build_object(
             'changes', count(*)::int,
             'circleIds', jsonb_agg(DISTINCT circle_id),
             'receivesOpenCycle', bool_or(receiving)) AS details
    FROM (
      SELECT ch.user_id, ch.circle_id, ch.changed_at,
             EXISTS (SELECT 1 FROM cycles y
                     WHERE y.circle_id = ch.circle_id AND y.status = 'open'
                       AND (y.payout_user_id = ch.user_id
                            OR y.payout_partner_user_id = ch.user_id)) AS receiving
      FROM payout_share_changes ch JOIN circles c ON c.id = ch.circle_id
      WHERE c.status = 'active'
        AND ch.changed_at > $1::timestamptz - interval '${PAYOUT_CHANGE_DAYS} days'
    ) x
    GROUP BY user_id`,

  // Several different people saying the same thing.
  many_reports: `
    SELECT 'high' AS severity,
           CASE WHEN target_user_id IS NOT NULL THEN 'user' ELSE 'circle' END AS subject_type,
           COALESCE(target_user_id, target_circle_id) AS subject_id,
           max(created_at) AS evidence_at,
           jsonb_build_object(
             'reporters', count(DISTINCT reporter_id)::int,
             'reasons', jsonb_agg(DISTINCT reason)) AS details
    FROM user_reports
    WHERE status = 'open'
      AND created_at > $1::timestamptz - interval '${REPORT_WINDOW_DAYS} days'
    GROUP BY target_user_id, target_circle_id
    HAVING count(DISTINCT reporter_id) >= ${REPORT_THRESHOLD}`,

  // Collect from many groups at once, then vanish.
  organizer_velocity: `
    SELECT 'medium' AS severity, 'user' AS subject_type, created_by AS subject_id,
           max(created_at) AS evidence_at,
           jsonb_build_object(
             'circles', count(*)::int,
             'windowDays', ${VELOCITY_WINDOW_DAYS}) AS details
    FROM circles
    WHERE created_at > $1::timestamptz - interval '${VELOCITY_WINDOW_DAYS} days'
    GROUP BY created_by
    HAVING count(*) >= ${VELOCITY_THRESHOLD}`,

  // One slip shown for two payments (§5.2 row 5). High when the earlier
  // payment was someone else's.
  reused_receipt_reference: `
    WITH recorded AS (
      SELECT id, circle_id, cycle_id, subject_user_id, created_at,
             upper(regexp_replace(receipt_reference, '[^A-Za-z0-9]', '', 'g')) AS ref
      FROM ledger_entries
      WHERE entry_type = 'contribution_recorded' AND receipt_reference IS NOT NULL
        AND created_at > $1::timestamptz - interval '${REFERENCE_WINDOW_DAYS} days'
    )
    SELECT CASE WHEN bool_or(o.subject_user_id IS DISTINCT FROM e.subject_user_id)
                THEN 'high' ELSE 'medium' END AS severity,
           'user' AS subject_type, e.subject_user_id AS subject_id,
           max(e.created_at) AS evidence_at,
           jsonb_build_object(
             'entryIds', jsonb_agg(DISTINCT e.id),
             'earlierEntryIds', jsonb_agg(DISTINCT o.id),
             'otherPeople', bool_or(o.subject_user_id IS DISTINCT FROM e.subject_user_id)) AS details
    FROM recorded e
    JOIN recorded o ON o.ref = e.ref AND o.created_at < e.created_at
     AND (o.circle_id <> e.circle_id
          OR o.subject_user_id IS DISTINCT FROM e.subject_user_id
          OR o.cycle_id IS DISTINCT FROM e.cycle_id)
    WHERE char_length(e.ref) >= ${MIN_REFERENCE_LENGTH} AND e.subject_user_id IS NOT NULL
    GROUP BY e.subject_user_id`,
};

export const RISK_RULES = Object.keys(FINDERS) as RiskRule[];

/**
 * Fraud rules v1 (CF-OP-02). Every 15 minutes each rule looks for its
 * pattern and raises a signal for the safety team. Signals inform staff;
 * they never block or notify the person, so a false alarm costs nobody
 * anything. Safe to run on several containers at once: a subject has at
 * most one open signal per rule, and evidence already covered by an
 * earlier signal (open or handled) is not raised again.
 */
@Injectable()
export class RiskService {
  private readonly logger = new Logger('Risk');

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  @Cron('*/15 * * * *')
  async scheduled(): Promise<void> {
    try {
      await this.scan();
    } catch (err) {
      this.logger.error(`risk_scan_failed ${(err as Error).message}`);
    }
  }

  /** New signals per rule. */
  async scan(): Promise<Record<RiskRule, number>> {
    const now = this.clock.now();
    const raised = {} as Record<RiskRule, number>;
    for (const rule of RISK_RULES) {
      const { rowCount } = await this.pool.query(
        `INSERT INTO risk_signals (rule, severity, subject_type, subject_id, evidence_at, details)
         SELECT $2, f.severity, f.subject_type, f.subject_id, f.evidence_at, f.details
         FROM (${FINDERS[rule]}) f
         WHERE NOT EXISTS (
           SELECT 1 FROM risk_signals s
           WHERE s.rule = $2 AND s.subject_type = f.subject_type
             AND s.subject_id = f.subject_id AND s.evidence_at >= f.evidence_at)
         ON CONFLICT DO NOTHING`,
        [now, rule],
      );
      raised[rule] = rowCount ?? 0;
      if (raised[rule] > 0)
        this.logger.warn(`risk_signals_raised rule=${rule} n=${raised[rule]}`);
    }
    return raised;
  }
}
