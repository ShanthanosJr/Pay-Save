import { Injectable } from '@nestjs/common';
import { PoolClient } from 'pg';
import { Db, toInt } from '../database/transaction';
import type { PaymentMethod } from '../ledger/ledger.types';
import type { MemberRole } from './circle-role.guard';
import type { CircleInterval } from './domain/schedule';
import type { Turn } from './domain/slots';
import type { TurnRule } from './dto/circles.dto';

export type CircleStatus = 'draft' | 'active' | 'completed' | 'cancelled';
export type MemberCycleStatus = 'due' | 'overdue' | 'recorded' | 'verified';

export interface CircleRecord {
  id: string;
  publicCode: string;
  joinCode: string | null;
  name: string;
  contributionMinor: number;
  interval: CircleInterval;
  /** Days between due dates; set only when interval is 'custom'. */
  intervalDays: number | null;
  /** Days after the due date before a payment is overdue (CF-CE-04). */
  graceDays: number;
  /** Flat fee for a payment recorded after the grace period; 0 = none. */
  lateFeeMinor: number;
  turnRule: TurnRule;
  plannedCycles: number;
  status: CircleStatus;
  collectionMode: CollectionMode;
  firstDueDate: string | null;
  lotteryCommitment: string | null;
  lotterySeed: string | null;
  lotteryCommittedAt: Date | null;
  lotteryRevealedAt: Date | null;
  createdAt: Date;
}

/** Who members pay each cycle: the turn's recipient, or the organizer. */
export type CollectionMode = 'direct_to_recipient' | 'via_organizer';

export interface MemberRecord {
  userId: string;
  displayName: string;
  avatarUpdatedAt: Date | null;
  role: MemberRole;
  /** First turn once started; see cycles for every turn. */
  payoutPosition: number | null;
  /** Turns held (CF-CE-03): pays unit × slots, receives once per slot. */
  slots: number;
  /** The other half of a shared slot; then slots is 0. */
  halfPartnerId: string | null;
  joinedCycle: number;
  kycTier: number;
}

export interface CycleRecord {
  id: string;
  number: number;
  dueDate: string;
  status: 'open' | 'closed';
  payoutUserId: string | null;
  /** Second recipient of a shared turn: the pot is split equally. */
  payoutPartnerUserId: string | null;
  closedAt: Date | null;
}

export interface MemberStatusRecord {
  userId: string;
  displayName: string;
  status: MemberCycleStatus;
  contributionId: string | null;
  reference: string | null;
  method: PaymentMethod | null;
  recordedAt: Date | null;
  verifiedAt: Date | null;
  /** What they owe this cycle: unit × slots, or 0 while they receive. */
  dueMinor: number;
  /** Late fee charged on their payment, if any (not waived). */
  lateFeeEntryId: string | null;
  lateFeeMinor: number | null;
}

/**
 * Counts in the money totals are slots (shares of one unit each), so
 * count × unit = total even when someone pays for several slots. unpaidCount
 * and membersDue count people.
 */
export interface CycleTotalsRecord {
  membersDue: number;
  unitMinor: number;
  /** Slots that pay this cycle; sharesDue × unit = expectedMinor. */
  sharesDue: number;
  expectedMinor: number;
  /** Late fees on verified / recorded payments: count × fee = total. */
  lateFeesVerified: { count: number; totalMinor: number; entryIds: string[] };
  lateFeesAwaiting: { count: number; totalMinor: number; entryIds: string[] };
  lateFeeMinor: number;
  verifiedCount: number;
  verifiedTotalMinor: number;
  verifiedIds: string[];
  awaitingCount: number;
  awaitingTotalMinor: number;
  awaitingIds: string[];
  unpaidCount: number;
  unpaidUserIds: string[];
}

interface CircleRow {
  id: string;
  public_code: string;
  join_code: string | null;
  name: string;
  contribution_minor: string;
  interval: CircleInterval;
  interval_days: number | null;
  grace_days: number;
  late_fee_minor: string;
  turn_rule: TurnRule;
  planned_cycles: number;
  status: CircleStatus;
  collection_mode: CollectionMode;
  first_due_date: string | null;
  lottery_commitment: string | null;
  lottery_seed: string | null;
  lottery_committed_at: Date | null;
  lottery_revealed_at: Date | null;
  created_at: Date;
}

const CIRCLE_COLUMNS = `id, public_code, join_code, name, contribution_minor, interval, interval_days, grace_days, late_fee_minor, turn_rule,
  planned_cycles, status, collection_mode, first_due_date::text AS first_due_date, lottery_commitment, lottery_seed,
  lottery_committed_at, lottery_revealed_at, created_at`;

const toCircle = (r: CircleRow): CircleRecord => ({
  id: r.id,
  publicCode: r.public_code,
  joinCode: r.join_code,
  name: r.name,
  contributionMinor: toInt(r.contribution_minor),
  interval: r.interval,
  intervalDays: r.interval_days,
  graceDays: r.grace_days,
  lateFeeMinor: toInt(r.late_fee_minor),
  turnRule: r.turn_rule,
  plannedCycles: r.planned_cycles,
  status: r.status,
  collectionMode: r.collection_mode,
  firstDueDate: r.first_due_date,
  lotteryCommitment: r.lottery_commitment,
  lotterySeed: r.lottery_seed,
  lotteryCommittedAt: r.lottery_committed_at,
  lotteryRevealedAt: r.lottery_revealed_at,
  createdAt: r.created_at,
});

export interface NewCircle {
  joinCode: string;
  name: string;
  contributionMinor: number;
  interval: CircleInterval;
  intervalDays: number | null;
  graceDays: number;
  lateFeeMinor: number;
  turnRule: TurnRule;
  plannedCycles: number;
  firstDueDate: string;
  collectionMode: CollectionMode;
  createdBy: string;
}

@Injectable()
export class CirclesRepository {
  async get(db: Db, id: string): Promise<CircleRecord | null> {
    const { rows } = await db.query<CircleRow>(
      `SELECT ${CIRCLE_COLUMNS} FROM circles WHERE id = $1`,
      [id],
    );
    return rows[0] ? toCircle(rows[0]) : null;
  }

  /** Row lock that serialises every write to one circle. */
  async lock(tx: PoolClient, id: string): Promise<CircleRecord | null> {
    const { rows } = await tx.query<CircleRow>(
      `SELECT ${CIRCLE_COLUMNS} FROM circles WHERE id = $1 FOR UPDATE`,
      [id],
    );
    return rows[0] ? toCircle(rows[0]) : null;
  }

  async lockByJoinCode(
    tx: PoolClient,
    joinCode: string,
  ): Promise<CircleRecord | null> {
    const { rows } = await tx.query<CircleRow>(
      `SELECT ${CIRCLE_COLUMNS} FROM circles WHERE join_code = $1 FOR UPDATE`,
      [joinCode],
    );
    return rows[0] ? toCircle(rows[0]) : null;
  }

  /** Returns null when the join code is already taken. */
  async insert(tx: PoolClient, c: NewCircle): Promise<string | null> {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO circles (public_code, join_code, name, contribution_minor, interval, turn_rule,
                            planned_cycles, first_due_date, created_by, collection_mode, interval_days,
                            grace_days, late_fee_minor)
       VALUES ('RC-' || nextval('circle_public_code_seq'), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)
       ON CONFLICT (join_code) DO NOTHING
       RETURNING id`,
      [
        c.joinCode,
        c.name,
        c.contributionMinor,
        c.interval,
        c.turnRule,
        c.plannedCycles,
        c.firstDueDate,
        c.createdBy,
        c.collectionMode,
        c.intervalDays,
        c.graceDays,
        c.lateFeeMinor,
      ],
    );
    return rows[0]?.id ?? null;
  }

  async addMember(
    tx: PoolClient,
    circleId: string,
    userId: string,
    role: MemberRole,
  ): Promise<void> {
    await tx.query(
      // someone who left a draft circle may come back
      `INSERT INTO circle_members (circle_id, user_id, role, joined_cycle)
       VALUES ($1, $2, $3, 1)
       ON CONFLICT (circle_id, user_id) DO UPDATE
         SET left_cycle = NULL, left_at = NULL, joined_at = clock_timestamp(), slots = 1,
             half_partner_id = NULL
         WHERE circle_members.left_cycle IS NOT NULL`,
      [circleId, userId, role],
    );
    await this.syncCommunityConsent(tx, circleId);
  }

  /**
   * A circle is shared with the community tier only while every current
   * member agrees, so each membership change re-checks it.
   */
  async syncCommunityConsent(tx: PoolClient, circleId: string): Promise<void> {
    await tx.query(
      `UPDATE circles c SET community_consent = NOT EXISTS (
         SELECT 1 FROM circle_members m
         WHERE m.circle_id = c.id AND m.left_cycle IS NULL AND NOT EXISTS (
           SELECT 1 FROM consents k WHERE k.circle_id = c.id AND k.user_id = m.user_id
             AND k.scope = 'community_aggregates' AND k.revoked_at IS NULL))
       WHERE c.id = $1`,
      [circleId],
    );
  }

  /** Draft only: two single-slot members now share one slot. */
  async pair(
    tx: PoolClient,
    circleId: string,
    a: string,
    b: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE circle_members SET slots = 0,
              half_partner_id = CASE user_id WHEN $2::uuid THEN $3::uuid ELSE $2::uuid END
       WHERE circle_id = $1 AND user_id IN ($2, $3) AND left_cycle IS NULL`,
      [circleId, a, b],
    );
  }

  /** Draft only: a shared slot becomes one whole slot each. */
  async unpair(
    tx: PoolClient,
    circleId: string,
    userId: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE circle_members SET slots = 1, half_partner_id = NULL
       WHERE circle_id = $1 AND left_cycle IS NULL
         AND (user_id = $2 OR half_partner_id = $2)`,
      [circleId, userId],
    );
  }

  /** Draft only. */
  async setSlots(
    tx: PoolClient,
    circleId: string,
    userId: string,
    slots: number,
  ): Promise<void> {
    await tx.query(
      `UPDATE circle_members SET slots = $3
       WHERE circle_id = $1 AND user_id = $2 AND left_cycle IS NULL`,
      [circleId, userId, slots],
    );
  }

  async setCollectionMode(
    tx: PoolClient,
    circleId: string,
    mode: CollectionMode,
  ): Promise<void> {
    await tx.query('UPDATE circles SET collection_mode = $2 WHERE id = $1', [
      circleId,
      mode,
    ]);
  }

  /** Draft circles have no cycles yet, so the member simply never took part. */
  async removeFromDraft(
    tx: PoolClient,
    circleId: string,
    userId: string,
    at: Date,
  ): Promise<void> {
    // a partner who stays keeps the slot alone
    await this.unpair(tx, circleId, userId);
    await tx.query(
      `UPDATE circle_members SET left_cycle = 1, left_at = $3
       WHERE circle_id = $1 AND user_id = $2`,
      [circleId, userId, at],
    );
    await tx.query(
      'DELETE FROM circle_payout_shares WHERE circle_id = $1 AND user_id = $2',
      [circleId, userId],
    );
    await this.revokeConsents(tx, circleId, userId, at);
  }

  private async revokeConsents(
    tx: PoolClient,
    circleId: string,
    userId: string,
    at: Date,
  ): Promise<void> {
    await tx.query(
      `UPDATE consents SET revoked_at = $3
       WHERE circle_id = $1 AND user_id = $2 AND scope = 'community_aggregates'
         AND revoked_at IS NULL`,
      [circleId, userId, at],
    );
    await this.syncCommunityConsent(tx, circleId);
  }

  /**
   * Takes a member who has not yet received the pot out of a running circle
   * from `fromCycle` on. Each of their slots was one turn, so as many cycles
   * as they held are dropped from the end and the remaining turns move up.
   */
  async removeFromActive(
    tx: PoolClient,
    circleId: string,
    userId: string,
    fromCycle: number,
    at: Date,
  ): Promise<void> {
    await tx.query(
      `UPDATE circle_members SET left_cycle = $3, left_at = $4, payout_position = NULL
       WHERE circle_id = $1 AND user_id = $2`,
      [circleId, userId, fromCycle, at],
    );
    const { rows: theirs } = await tx.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM cycles
       WHERE circle_id = $1 AND status = 'open' AND payout_user_id = $2`,
      [circleId, userId],
    );
    const dropped = theirs[0].n;
    // the remaining recipients of the open cycles, in their existing order
    const { rows } = await tx.query<{
      user_id: string;
      partner_id: string | null;
    }>(
      `SELECT cy.payout_user_id AS user_id, cy.payout_partner_user_id AS partner_id
       FROM cycles cy
       WHERE cy.circle_id = $1 AND cy.status = 'open' AND cy.payout_user_id <> $2
       ORDER BY cy.number`,
      [circleId, userId],
    );
    const { rows: open } = await tx.query<{ id: string; number: number }>(
      `SELECT id, number FROM cycles WHERE circle_id = $1 AND status = 'open' ORDER BY number`,
      [circleId],
    );
    await tx.query('DELETE FROM cycles WHERE id = ANY($1::uuid[])', [
      open.slice(open.length - dropped).map((c) => c.id),
    ]);
    for (let i = 0; i < rows.length; i++) {
      await tx.query(
        'UPDATE cycles SET payout_user_id = $2, payout_partner_user_id = $3 WHERE id = $1',
        [open[i].id, rows[i].user_id, rows[i].partner_id],
      );
    }
    await this.syncFirstTurns(tx, circleId);
    await tx.query(
      'UPDATE circles SET planned_cycles = planned_cycles - $2 WHERE id = $1',
      [circleId, dropped],
    );
    await this.revokeConsents(tx, circleId, userId, at);
  }

  /** A member's verified contributions so far, with their parts. */
  async verifiedByMember(
    db: Db,
    circleId: string,
    userId: string,
  ): Promise<{
    count: number;
    unitMinor: number;
    totalMinor: number;
    entryIds: string[];
  }> {
    const { rows } = await db.query<{
      count: number;
      unit_minor: string;
      total: string;
      ids: string[];
    }>(
      `SELECT (COALESCE(sum(s.amount_minor), 0) / su.unit)::int AS count,
              su.unit AS unit_minor,
              COALESCE(sum(s.amount_minor), 0)::bigint AS total,
              COALESCE(array_agg(s.contribution_id::text ORDER BY s.cycle_number)
                FILTER (WHERE s.contribution_id IS NOT NULL), '{}') AS ids
       FROM circles c
       CROSS JOIN LATERAL (
         SELECT CASE WHEN EXISTS (SELECT 1 FROM circle_members h
                                  WHERE h.circle_id = c.id AND h.half_partner_id IS NOT NULL)
                     THEN c.contribution_minor / 2 ELSE c.contribution_minor END AS unit
       ) su
       LEFT JOIN v_cycle_member_status s
         ON s.circle_id = c.id AND s.user_id = $2 AND s.status = 'verified'
       WHERE c.id = $1
       GROUP BY su.unit`,
      [circleId, userId],
    );
    return {
      count: rows[0].count,
      unitMinor: toInt(rows[0].unit_minor),
      totalMinor: toInt(rows[0].total),
      entryIds: rows[0].ids,
    };
  }

  /** Draft only: grace period and late fee (CF-CE-04). */
  async setLateRules(
    tx: PoolClient,
    circleId: string,
    graceDays: number,
    lateFeeMinor: number,
  ): Promise<void> {
    await tx.query(
      'UPDATE circles SET grace_days = $2, late_fee_minor = $3 WHERE id = $1',
      [circleId, graceDays, lateFeeMinor],
    );
  }

  async setFirstDueDate(
    tx: PoolClient,
    circleId: string,
    date: string,
  ): Promise<void> {
    await tx.query('UPDATE circles SET first_due_date = $2 WHERE id = $1', [
      circleId,
      date,
    ]);
  }

  async circleIdsFor(db: Db, userId: string): Promise<string[]> {
    const { rows } = await db.query<{ id: string }>(
      `SELECT c.id FROM circles c
       JOIN circle_members m ON m.circle_id = c.id
       WHERE m.user_id = $1 AND m.left_cycle IS NULL
       ORDER BY CASE c.status WHEN 'active' THEN 0 WHEN 'draft' THEN 1 ELSE 2 END,
                c.created_at DESC, c.id`,
      [userId],
    );
    return rows.map((r) => r.id);
  }

  /** Sorted by payout position (nulls last), then join order. */
  async members(db: Db, circleId: string): Promise<MemberRecord[]> {
    const { rows } = await db.query<{
      user_id: string;
      display_name: string;
      avatar_updated_at: Date | null;
      role: MemberRole;
      payout_position: number | null;
      slots: number;
      half_partner_id: string | null;
      joined_cycle: number;
      kyc_tier: number;
    }>(
      `SELECT m.user_id, u.display_name, u.avatar_updated_at, m.role, m.payout_position, m.slots, m.half_partner_id, m.joined_cycle,
              u.kyc_tier
       FROM circle_members m JOIN users u ON u.id = m.user_id
       WHERE m.circle_id = $1 AND m.left_cycle IS NULL
       ORDER BY m.payout_position NULLS LAST, m.joined_at, m.user_id`,
      [circleId],
    );
    return rows.map((r) => ({
      userId: r.user_id,
      displayName: r.display_name,
      avatarUpdatedAt: r.avatar_updated_at,
      role: r.role,
      payoutPosition: r.payout_position,
      slots: r.slots,
      halfPartnerId: r.half_partner_id,
      joinedCycle: r.joined_cycle,
      kycTier: r.kyc_tier,
    }));
  }

  async cycles(db: Db, circleId: string): Promise<CycleRecord[]> {
    const { rows } = await db.query<{
      id: string;
      number: number;
      due_date: string;
      status: 'open' | 'closed';
      payout_user_id: string | null;
      payout_partner_user_id: string | null;
      closed_at: Date | null;
    }>(
      `SELECT id, number, due_date::text AS due_date, status, payout_user_id,
              payout_partner_user_id, closed_at
       FROM cycles WHERE circle_id = $1 ORDER BY number`,
      [circleId],
    );
    return rows.map((r) => ({
      id: r.id,
      number: r.number,
      dueDate: r.due_date,
      status: r.status,
      payoutUserId: r.payout_user_id,
      payoutPartnerUserId: r.payout_partner_user_id,
      closedAt: r.closed_at,
    }));
  }

  async setLotteryCommitment(
    tx: PoolClient,
    circleId: string,
    seed: string,
    commitment: string,
    at: Date,
  ): Promise<void> {
    await tx.query(
      `UPDATE circles SET lottery_seed = $2, lottery_commitment = $3, lottery_committed_at = $4
       WHERE id = $1`,
      [circleId, seed, commitment, at],
    );
  }

  async activate(
    tx: PoolClient,
    circleId: string,
    order: Turn[],
    dueDates: string[],
    at: Date,
    revealLottery: boolean,
  ): Promise<void> {
    await tx.query(
      `UPDATE circles SET status = 'active', planned_cycles = $2, started_at = $3,
              lottery_revealed_at = CASE WHEN $4 THEN $3 ELSE lottery_revealed_at END
       WHERE id = $1`,
      [circleId, order.length, at, revealLottery],
    );
    await tx.query(
      `INSERT INTO cycles (circle_id, number, due_date, payout_user_id, payout_partner_user_id)
       SELECT $1, o.pos, d.due, o.user_id, p.partner_id
       FROM unnest($2::uuid[]) WITH ORDINALITY AS o(user_id, pos)
       JOIN unnest($3::uuid[]) WITH ORDINALITY AS p(partner_id, pos) ON p.pos = o.pos
       JOIN unnest($4::date[]) WITH ORDINALITY AS d(due, pos) ON d.pos = o.pos`,
      [
        circleId,
        order.map((t) => t.userId),
        order.map((t) => t.partnerId),
        dueDates,
      ],
    );
    await this.syncFirstTurns(tx, circleId);
  }

  /**
   * Each member's first turn, from the cycles (a member with several slots
   * receives more than once; both partners of a shared slot share a turn).
   */
  async syncFirstTurns(tx: PoolClient, circleId: string): Promise<void> {
    await tx.query(
      `UPDATE circle_members SET payout_position = NULL
       WHERE circle_id = $1 AND left_cycle IS NULL`,
      [circleId],
    );
    await tx.query(
      `UPDATE circle_members m SET payout_position = f.first
       FROM (SELECT r.user_id, min(cy.number) AS first FROM cycles cy
             CROSS JOIN LATERAL (VALUES (cy.payout_user_id), (cy.payout_partner_user_id)) r(user_id)
             WHERE cy.circle_id = $1 AND r.user_id IS NOT NULL GROUP BY r.user_id) f
       WHERE m.circle_id = $1 AND m.user_id = f.user_id AND m.left_cycle IS NULL`,
      [circleId],
    );
  }

  async closeCycle(tx: PoolClient, cycleId: string, at: Date): Promise<void> {
    await tx.query(
      `UPDATE cycles SET status = 'closed', closed_at = $2 WHERE id = $1`,
      [cycleId, at],
    );
  }

  /** Draft only; members are taken out separately with removeFromDraft. */
  async markCancelled(tx: PoolClient, circleId: string): Promise<void> {
    await tx.query(
      `UPDATE circles SET status = 'cancelled' WHERE id = $1 AND status = 'draft'`,
      [circleId],
    );
  }

  async completeIfNoOpenCycles(
    tx: PoolClient,
    circleId: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE circles SET status = 'completed'
       WHERE id = $1 AND NOT EXISTS (
         SELECT 1 FROM cycles WHERE circle_id = $1 AND status = 'open')`,
      [circleId],
    );
  }

  /** Per-member status for one cycle; ONLY from v_cycle_member_status (AGENTS rule 7). */
  async memberStatuses(db: Db, cycleId: string): Promise<MemberStatusRecord[]> {
    const { rows } = await db.query<{
      user_id: string;
      display_name: string;
      status: MemberCycleStatus;
      contribution_id: string | null;
      reference: string | null;
      method: PaymentMethod | null;
      recorded_at: Date | null;
      verified_at: Date | null;
      due_minor: string;
      late_fee_entry_id: string | null;
      late_fee_minor: string | null;
    }>(
      `SELECT s.user_id, u.display_name, s.status, s.contribution_id, s.reference, e.method,
              s.recorded_at, s.verified_at, s.due_minor, s.late_fee_entry_id, s.late_fee_minor
       FROM v_cycle_member_status s
       JOIN users u ON u.id = s.user_id
       JOIN circle_members m ON m.circle_id = s.circle_id AND m.user_id = s.user_id
       LEFT JOIN ledger_entries e ON e.id = s.contribution_id
       WHERE s.cycle_id = $1
       ORDER BY m.payout_position NULLS LAST, m.joined_at, m.user_id`,
      [cycleId],
    );
    return rows.map((r) => ({
      userId: r.user_id,
      displayName: r.display_name,
      status: r.status,
      contributionId: r.contribution_id,
      reference: r.reference,
      method: r.method,
      recordedAt: r.recorded_at,
      verifiedAt: r.verified_at,
      dueMinor: toInt(r.due_minor),
      lateFeeEntryId: r.late_fee_entry_id,
      lateFeeMinor: r.late_fee_minor === null ? null : toInt(r.late_fee_minor),
    }));
  }

  async memberStatus(
    db: Db,
    cycleId: string,
    userId: string,
  ): Promise<{
    status: MemberCycleStatus;
    contributionId: string | null;
    dueMinor: number;
  } | null> {
    const { rows } = await db.query<{
      status: MemberCycleStatus;
      contribution_id: string | null;
      due_minor: string;
    }>(
      `SELECT status, contribution_id, due_minor FROM v_cycle_member_status
       WHERE cycle_id = $1 AND user_id = $2`,
      [cycleId, userId],
    );
    return rows[0]
      ? {
          status: rows[0].status,
          contributionId: rows[0].contribution_id,
          dueMinor: toInt(rows[0].due_minor),
        }
      : null;
  }

  /** Totals with their parts, aggregated in SQL from v_cycle_member_status. */
  async cycleTotals(db: Db, cycleId: string): Promise<CycleTotalsRecord> {
    const { rows } = await db.query<{
      members_due: number;
      unit_minor: string;
      shares_due: number;
      expected_minor: string;
      verified_count: number;
      verified_total_minor: string;
      verified_ids: string[];
      awaiting_count: number;
      awaiting_total_minor: string;
      awaiting_ids: string[];
      unpaid_count: number;
      unpaid_user_ids: string[];
      late_fee_minor: string;
      fees_verified_count: number;
      fees_verified_total: string;
      fees_verified_ids: string[];
      fees_awaiting_count: number;
      fees_awaiting_total: string;
      fees_awaiting_ids: string[];
    }>(
      `SELECT count(s.user_id)::int AS members_due,
              su.unit AS unit_minor,
              (COALESCE(sum(s.due_minor), 0) / su.unit)::int AS shares_due,
              COALESCE(sum(s.due_minor), 0)::bigint AS expected_minor,
              (COALESCE(sum(s.amount_minor) FILTER (WHERE s.status = 'verified'), 0)
                / su.unit)::int AS verified_count,
              COALESCE(sum(s.amount_minor) FILTER (WHERE s.status = 'verified'), 0)::bigint
                AS verified_total_minor,
              COALESCE(array_agg(s.contribution_id::text ORDER BY s.recorded_at)
                FILTER (WHERE s.status = 'verified'), '{}') AS verified_ids,
              (COALESCE(sum(s.amount_minor) FILTER (WHERE s.status = 'recorded'), 0)
                / su.unit)::int AS awaiting_count,
              COALESCE(sum(s.amount_minor) FILTER (WHERE s.status = 'recorded'), 0)::bigint
                AS awaiting_total_minor,
              COALESCE(array_agg(s.contribution_id::text ORDER BY s.recorded_at)
                FILTER (WHERE s.status = 'recorded'), '{}') AS awaiting_ids,
              c.late_fee_minor,
              count(s.late_fee_entry_id) FILTER (WHERE s.status = 'verified')::int AS fees_verified_count,
              COALESCE(sum(s.late_fee_minor) FILTER (WHERE s.status = 'verified'), 0)::bigint
                AS fees_verified_total,
              COALESCE(array_agg(s.late_fee_entry_id::text ORDER BY s.recorded_at)
                FILTER (WHERE s.status = 'verified' AND s.late_fee_entry_id IS NOT NULL), '{}')
                AS fees_verified_ids,
              count(s.late_fee_entry_id) FILTER (WHERE s.status = 'recorded')::int AS fees_awaiting_count,
              COALESCE(sum(s.late_fee_minor) FILTER (WHERE s.status = 'recorded'), 0)::bigint
                AS fees_awaiting_total,
              COALESCE(array_agg(s.late_fee_entry_id::text ORDER BY s.recorded_at)
                FILTER (WHERE s.status = 'recorded' AND s.late_fee_entry_id IS NOT NULL), '{}')
                AS fees_awaiting_ids,
              count(*) FILTER (WHERE s.status IN ('due', 'overdue'))::int AS unpaid_count,
              COALESCE(array_agg(s.user_id::text ORDER BY s.user_id)
                FILTER (WHERE s.status IN ('due', 'overdue')), '{}') AS unpaid_user_ids
       FROM cycles cy
       JOIN circles c ON c.id = cy.circle_id
       CROSS JOIN LATERAL (
         SELECT CASE WHEN EXISTS (SELECT 1 FROM circle_members h
                                  WHERE h.circle_id = c.id AND h.half_partner_id IS NOT NULL)
                     THEN c.contribution_minor / 2 ELSE c.contribution_minor END AS unit
       ) su
       LEFT JOIN v_cycle_member_status s ON s.cycle_id = cy.id
       WHERE cy.id = $1
       GROUP BY su.unit, c.late_fee_minor`,
      [cycleId],
    );
    const r = rows[0];
    return {
      membersDue: r.members_due,
      unitMinor: toInt(r.unit_minor),
      sharesDue: r.shares_due,
      expectedMinor: toInt(r.expected_minor),
      lateFeeMinor: toInt(r.late_fee_minor),
      lateFeesVerified: {
        count: r.fees_verified_count,
        totalMinor: toInt(r.fees_verified_total),
        entryIds: r.fees_verified_ids,
      },
      lateFeesAwaiting: {
        count: r.fees_awaiting_count,
        totalMinor: toInt(r.fees_awaiting_total),
        entryIds: r.fees_awaiting_ids,
      },
      verifiedCount: r.verified_count,
      verifiedTotalMinor: toInt(r.verified_total_minor),
      verifiedIds: r.verified_ids,
      awaitingCount: r.awaiting_count,
      awaitingTotalMinor: toInt(r.awaiting_total_minor),
      awaitingIds: r.awaiting_ids,
      unpaidCount: r.unpaid_count,
      unpaidUserIds: r.unpaid_user_ids,
    };
  }

  async kycTier(db: Db, userId: string): Promise<number> {
    const { rows } = await db.query<{ kyc_tier: number }>(
      'SELECT kyc_tier FROM users WHERE id = $1',
      [userId],
    );
    return rows[0]?.kyc_tier ?? 0;
  }

  /** Each member's latest signed agreement hash. */
  async agreementSignatures(
    db: Db,
    circleId: string,
  ): Promise<Map<string, { termsHash: string; signedAt: Date }>> {
    const { rows } = await db.query<{
      user_id: string;
      terms_hash: string;
      created_at: Date;
    }>(
      `SELECT DISTINCT ON (subject_user_id) subject_user_id AS user_id,
              payload->>'termsHash' AS terms_hash, created_at
       FROM ledger_entries
       WHERE circle_id = $1 AND entry_type = 'agreement_signed'
       ORDER BY subject_user_id, seq DESC`,
      [circleId],
    );
    return new Map(
      rows.map((r) => [
        r.user_id,
        { termsHash: r.terms_hash, signedAt: r.created_at },
      ]),
    );
  }

  /** The payout entry of a closed cycle, and its recipient's confirmation if any. */
  async payoutEntries(
    db: Db,
    circleId: string,
  ): Promise<
    Map<
      string,
      {
        entryId: string;
        amountMinor: number | null;
        confirmedAt: Date | null;
        /** Who confirmed, and when: each partner of a shared turn confirms. */
        confirmedBy: Map<string, Date>;
      }
    >
  > {
    const { rows } = await db.query<{
      cycle_id: string;
      id: string;
      amount_minor: string | null;
      confirmed_at: Date | null;
      confirmed_by: { userId: string; at: string }[] | null;
    }>(
      `SELECT p.cycle_id, p.id, p.amount_minor,
              (SELECT min(c.created_at) FROM ledger_entries c
               WHERE c.target_entry_id = p.id AND c.entry_type = 'payout_confirmed') AS confirmed_at,
              (SELECT json_agg(json_build_object('userId', c.subject_user_id, 'at', c.created_at))
               FROM ledger_entries c
               WHERE c.target_entry_id = p.id AND c.entry_type = 'payout_confirmed') AS confirmed_by
       FROM ledger_entries p
       WHERE p.circle_id = $1 AND p.entry_type = 'payout'`,
      [circleId],
    );
    return new Map(
      rows.map((r) => [
        r.cycle_id,
        {
          entryId: r.id,
          amountMinor: r.amount_minor === null ? null : Number(r.amount_minor),
          confirmedAt: r.confirmed_at,
          confirmedBy: new Map(
            (r.confirmed_by ?? []).map((x) => [x.userId, new Date(x.at)]),
          ),
        },
      ]),
    );
  }

  // ---------------------------------------------------------- turn swaps

  /** Requested or accepted swaps, oldest first, with cycle numbers. */
  async openSwaps(db: Db, circleId: string): Promise<SwapRecord[]> {
    const { rows } = await db.query<SwapRow>(
      `${SWAP_SELECT} WHERE s.circle_id = $1 AND s.status IN ('requested', 'accepted')
       ORDER BY s.created_at`,
      [circleId],
    );
    return rows.map(toSwap);
  }

  async lockSwap(
    tx: PoolClient,
    circleId: string,
    id: string,
  ): Promise<SwapRecord | null> {
    const { rows } = await tx.query<SwapRow>(
      `${SWAP_SELECT} WHERE s.circle_id = $1 AND s.id = $2 FOR UPDATE OF s`,
      [circleId, id],
    );
    return rows[0] ? toSwap(rows[0]) : null;
  }

  async insertSwap(
    tx: PoolClient,
    s: {
      circleId: string;
      requestedBy: string;
      fromCycleId: string;
      toUserId: string;
      toCycleId: string;
    },
  ): Promise<string> {
    const { rows } = await tx.query<{ id: string }>(
      `INSERT INTO turn_swaps (circle_id, requested_by, from_cycle_id, to_user_id, to_cycle_id)
       VALUES ($1, $2, $3, $4, $5) RETURNING id`,
      [s.circleId, s.requestedBy, s.fromCycleId, s.toUserId, s.toCycleId],
    );
    return rows[0].id;
  }

  /**
   * accepted / declined: the other member's answer (responded_at).
   * approved / rejected / cancelled (and declined): the end (decided_at).
   */
  async setSwapStatus(
    tx: PoolClient,
    id: string,
    status: SwapStatus,
    at: Date,
    by: string,
    note: string | null = null,
  ): Promise<void> {
    await tx.query(
      `UPDATE turn_swaps SET status = $2::text, note = COALESCE($5, note),
              responded_at = CASE WHEN $2::text IN ('accepted', 'declined') THEN $3 ELSE responded_at END,
              decided_at = CASE WHEN $2::text = 'accepted' THEN decided_at ELSE $3 END,
              decided_by = CASE WHEN $2::text = 'accepted' THEN decided_by ELSE $4::uuid END
       WHERE id = $1`,
      [id, status, at, by, note],
    );
  }

  /** Any live payment (recorded or verified) in the cycle. */
  async cycleHasPayments(db: Db, cycleId: string): Promise<boolean> {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM v_cycle_member_status
       WHERE cycle_id = $1 AND contribution_id IS NOT NULL`,
      [cycleId],
    );
    return rows[0].n > 0;
  }

  /** The two cycles trade recipients; first turns follow. */
  async swapRecipients(
    tx: PoolClient,
    circleId: string,
    a: string,
    b: string,
  ): Promise<void> {
    await tx.query(
      `UPDATE cycles c SET payout_user_id = o.payout_user_id
       FROM cycles o
       WHERE c.circle_id = $1 AND o.circle_id = $1
         AND ((c.id = $2 AND o.id = $3) OR (c.id = $3 AND o.id = $2))`,
      [circleId, a, b],
    );
    await this.syncFirstTurns(tx, circleId);
  }

  /** Defaults still standing (not withdrawn), per member (CF-CE-11). */
  async liveDefaults(
    db: Db,
    circleId: string,
  ): Promise<
    {
      userId: string;
      entryId: string;
      cycleNumber: number;
      amountMinor: number;
    }[]
  > {
    const { rows } = await db.query<{
      subject_user_id: string;
      id: string;
      number: number;
      amount_minor: string;
    }>(
      `SELECT e.subject_user_id, e.id, cy.number, e.amount_minor
       FROM ledger_entries e JOIN cycles cy ON cy.id = e.cycle_id
       WHERE e.circle_id = $1 AND e.entry_type::text = 'default_marked'
         AND NOT EXISTS (SELECT 1 FROM ledger_entries c
                         WHERE c.entry_type = 'correction' AND c.target_entry_id = e.id)
       ORDER BY cy.number`,
      [circleId],
    );
    return rows.map((r) => ({
      userId: r.subject_user_id,
      entryId: r.id,
      cycleNumber: r.number,
      amountMinor: toInt(r.amount_minor),
    }));
  }

  /** A turn that closed can no longer be swapped. */
  async cancelSwapsForCycle(
    tx: PoolClient,
    cycleId: string,
    at: Date,
  ): Promise<void> {
    await tx.query(
      `UPDATE turn_swaps SET status = 'cancelled', decided_at = $2
       WHERE status IN ('requested', 'accepted')
         AND (from_cycle_id = $1 OR to_cycle_id = $1)`,
      [cycleId, at],
    );
  }

  /** Open swaps touching a member are cancelled when they leave. */
  async cancelSwapsOf(
    tx: PoolClient,
    circleId: string,
    userId: string,
    at: Date,
  ): Promise<void> {
    await tx.query(
      `UPDATE turn_swaps SET status = 'cancelled', decided_at = $3
       WHERE circle_id = $1 AND status IN ('requested', 'accepted')
         AND (requested_by = $2 OR to_user_id = $2)`,
      [circleId, userId, at],
    );
  }
}

export type SwapStatus =
  'requested' | 'accepted' | 'approved' | 'declined' | 'rejected' | 'cancelled';

export interface SwapRecord {
  id: string;
  requestedBy: string;
  fromCycleId: string;
  fromCycle: number;
  toUserId: string;
  toCycleId: string;
  toCycle: number;
  status: SwapStatus;
  createdAt: Date;
  respondedAt: Date | null;
}

interface SwapRow {
  id: string;
  requested_by: string;
  from_cycle_id: string;
  from_cycle: number;
  to_user_id: string;
  to_cycle_id: string;
  to_cycle: number;
  status: SwapStatus;
  created_at: Date;
  responded_at: Date | null;
}

const SWAP_SELECT = `SELECT s.id, s.requested_by, s.from_cycle_id, f.number AS from_cycle, s.to_user_id,
  s.to_cycle_id, t.number AS to_cycle, s.status, s.created_at, s.responded_at
  FROM turn_swaps s
  JOIN cycles f ON f.id = s.from_cycle_id
  JOIN cycles t ON t.id = s.to_cycle_id`;

const toSwap = (r: SwapRow): SwapRecord => ({
  id: r.id,
  requestedBy: r.requested_by,
  fromCycleId: r.from_cycle_id,
  fromCycle: r.from_cycle,
  toUserId: r.to_user_id,
  toCycleId: r.to_cycle_id,
  toCycle: r.to_cycle,
  status: r.status,
  createdAt: r.created_at,
  respondedAt: r.responded_at,
});
