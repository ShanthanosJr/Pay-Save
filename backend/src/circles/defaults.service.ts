import { createHash } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { isUuid, toInt, withTransaction } from '../database/transaction';
import type { Db } from '../database/transaction';
import { LedgerService } from '../ledger/ledger.service';
import { NotificationsService } from '../notifications/notifications.service';
import { forbiddenRole } from './circle-role.guard';
import type { Membership } from './circle-role.guard';
import { CirclesRepository } from './circles.repository';
import { CirclesService } from './circles.service';
import type { CircleDetail } from './circles.types';
import { agreementTerms } from './domain/agreement';
import { renderEvidencePack } from './evidence-pack-render';

const conflict = (code: string, message: string) =>
  new AppException(409, code, message);
const memberNotFound = () =>
  new AppException(404, 'MEMBER_NOT_FOUND', 'Member not found');

/** Everything in a member's evidence pack, as plain data. */
export interface EvidencePack {
  generatedAt: string;
  generatedBy: string;
  circle: {
    name: string;
    publicCode: string;
    status: string;
    contributionMinor: number;
    interval: string;
    intervalDays: number | null;
    turnRule: string;
    collectionMode: string;
    plannedCycles: number;
    firstDueDate: string | null;
    graceDays: number;
    lateFeeMinor: number;
    organizer: string;
  };
  member: { name: string; joinedAt: string | null };
  agreement: {
    signedAt: string;
    reference: string;
    termsHash: string;
  } | null;
  cycles: {
    number: number;
    dueDate: string;
    dueMinor: number;
    status: string;
    reference: string | null;
    amountMinor: number | null;
    lateFeeMinor: number | null;
    recipient: boolean;
  }[];
  payoutsReceived: {
    cycleNumber: number;
    amountMinor: number;
    reference: string;
    confirmedAt: string | null;
  }[];
  reminders: { cycleNumber: number; sentAt: string; kind: string }[];
  defaults: {
    cycleNumber: number;
    amountMinor: number;
    note: string | null;
    markedBy: string;
    markedAt: string;
    reference: string;
  }[];
  totals: { paidMinor: number; receivedMinor: number; owedMinor: number };
  chainHead: { seq: number; hash: string };
}

/**
 * Default workflow (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-11). Missed →
 * reminders → overdue after the grace period → the organizer marks a
 * default with a note. The evidence pack gathers the signed agreement, the
 * member's record and every reminder sent, for a Mediation Board or police.
 */
@Injectable()
export class DefaultsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly repo: CirclesRepository,
    private readonly circles: CirclesService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
  ) {}

  /** Organizer: the member did not pay this cycle, after the grace period. */
  mark(
    m: Membership,
    numberParam: string,
    targetId: string,
    note: string,
  ): Promise<CircleDetail> {
    const userId = targetId.toLowerCase();
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.circles.lock(tx, m.circleId);
      if (circle.status !== 'active' && circle.status !== 'completed')
        throw conflict('CIRCLE_NOT_ACTIVE', 'This circle has not started');
      const cycle = /^\d+$/.test(numberParam)
        ? (await this.repo.cycles(tx, circle.id)).find(
            (c) => c.number === Number(numberParam),
          )
        : undefined;
      if (!cycle)
        throw new AppException(404, 'CYCLE_NOT_FOUND', 'Cycle not found');
      const { rows } = await tx.query<{
        status: string;
        contribution_id: string | null;
        due_minor: string;
      }>(
        `SELECT status, contribution_id, due_minor FROM v_cycle_member_status
         WHERE cycle_id = $1 AND user_id = $2`,
        [cycle.id, userId],
      );
      const s = rows[0];
      if (!s || toInt(s.due_minor) === 0)
        throw conflict('NOTHING_OWED', 'This member owed nothing this cycle');
      if (s.contribution_id)
        throw conflict(
          'MEMBER_HAS_PAYMENT',
          'A payment is recorded for this cycle; verify or reject it first',
        );
      // overdue = past the grace period; a closed cycle is past it too
      if (cycle.status === 'open' && s.status !== 'overdue')
        throw conflict(
          'NOT_OVERDUE',
          'A default can be marked once the grace period has passed',
        );
      if ((await this.liveDefaults(tx, circle.id, userId)).has(cycle.id))
        throw conflict('ALREADY_DEFAULTED', 'This default is already marked');
      const reminders = await this.remindersFor(tx, circle.id, userId);
      const owed = toInt(s.due_minor);
      await this.ledger.append(tx, {
        circleId: circle.id,
        cycleId: cycle.id,
        type: 'default_marked',
        subjectUserId: userId,
        actorUserId: m.userId,
        amountMinor: owed,
        note,
        payload: {
          dueDate: cycle.dueDate,
          graceDays: circle.graceDays,
          remindersSent: reminders.filter((r) => r.cycleNumber === cycle.number)
            .length,
        },
      });
      await this.notifications.notify(tx, [
        {
          userId,
          kind: 'default_marked',
          circleId: circle.id,
          payload: {
            cycleNumber: cycle.number,
            amountMinor: owed,
            reason: note,
          },
        },
      ]);
      return this.circles.detail(tx, circle.id, m.userId);
    });
  }

  /** Organizer: settled later, or marked by mistake. A correction, never an edit. */
  withdraw(
    m: Membership,
    entryId: string,
    reason: string,
  ): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      await this.circles.lock(tx, m.circleId);
      const { rows } = await tx.query<{
        id: string;
        cycle_id: string;
        subject_user_id: string;
        amount_minor: string;
        withdrawn: boolean;
      }>(
        `SELECT e.id, e.cycle_id, e.subject_user_id, e.amount_minor,
                EXISTS (SELECT 1 FROM ledger_entries c
                        WHERE c.entry_type = 'correction' AND c.target_entry_id = e.id) AS withdrawn
         FROM ledger_entries e
         WHERE e.circle_id = $1 AND e.id = $2 AND e.entry_type::text = 'default_marked'`,
        [m.circleId, isUuid(entryId) ? entryId : null],
      );
      const d = rows[0];
      if (!d) throw new AppException(404, 'ENTRY_NOT_FOUND', 'Entry not found');
      if (d.withdrawn)
        throw conflict('ENTRY_CORRECTED', 'This default was already withdrawn');
      await this.ledger.append(tx, {
        circleId: m.circleId,
        cycleId: d.cycle_id,
        type: 'correction',
        subjectUserId: d.subject_user_id,
        actorUserId: m.userId,
        targetEntryId: d.id,
        amountMinor: -toInt(d.amount_minor),
        note: reason,
        payload: { kind: 'default_withdrawn' },
      });
      return this.circles.detail(tx, m.circleId, m.userId);
    });
  }

  /**
   * The PDF for one member: the organizer for anyone, a member for
   * themself. Each issue is recorded with the file's SHA-256 and the member
   * is told, so nobody builds a case in secret.
   */
  async evidencePack(
    m: Membership,
    targetId: string,
  ): Promise<{ pdf: Buffer; fileName: string }> {
    const userId = targetId.toLowerCase();
    if (m.role !== 'organizer' && m.userId !== userId) throw forbiddenRole();
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.circles.lock(tx, m.circleId);
      if (circle.status === 'draft' || circle.status === 'cancelled')
        throw conflict('CIRCLE_NOT_ACTIVE', 'This circle has not started');
      const pack = await this.gather(tx, m, userId);
      const pdf = await renderEvidencePack(pack);
      const sha256 = createHash('sha256').update(pdf).digest('hex');
      await this.ledger.append(tx, {
        circleId: circle.id,
        type: 'evidence_pack_issued',
        subjectUserId: userId,
        actorUserId: m.userId,
        payload: { sha256, chainHead: pack.chainHead },
      });
      if (m.userId !== userId)
        await this.notifications.notify(tx, [
          {
            userId,
            kind: 'evidence_pack_issued',
            circleId: circle.id,
            payload: { sha256 },
          },
        ]);
      return {
        pdf,
        fileName: `pay-and-save-evidence-${circle.publicCode}-${pack.generatedAt.slice(0, 10)}.pdf`,
      };
    });
  }

  private async gather(
    tx: PoolClient,
    m: Membership,
    userId: string,
  ): Promise<EvidencePack> {
    const circle = (await this.repo.get(tx, m.circleId))!;
    const { rows: people } = await tx.query<{
      id: string;
      name: string;
      joined_at: Date | null;
      role: string;
    }>(
      `SELECT u.id, COALESCE(u.full_name, u.display_name) AS name, cm.joined_at, cm.role
       FROM circle_members cm JOIN users u ON u.id = cm.user_id
       WHERE cm.circle_id = $1 AND (cm.user_id IN ($2, $3) OR cm.role = 'organizer')`,
      [circle.id, userId, m.userId],
    );
    const member = people.find((p) => p.id === userId);
    if (!member) throw memberNotFound();
    const organizer = people.find((p) => p.role === 'organizer');
    const actor = people.find((p) => p.id === m.userId);

    const entries = (
      await this.ledger.listEntries(tx, circle.id, userId)
    ).reverse();
    const signed = entries
      .filter(
        (e) => e.type === 'agreement_signed' && e.subjectUserId === userId,
      )
      .at(-1);
    const { rows: terms } = signed
      ? await tx.query<{ terms_hash: string }>(
          `SELECT payload->>'termsHash' AS terms_hash FROM ledger_entries WHERE id = $1`,
          [signed.id],
        )
      : { rows: [] as { terms_hash: string }[] };

    const { rows: cycles } = await tx.query<{
      number: number;
      due_date: string;
      due_minor: string | null;
      status: string | null;
      reference: string | null;
      amount_minor: string | null;
      late_fee_minor: string | null;
      recipient: boolean;
    }>(
      `SELECT cy.number, cy.due_date::text AS due_date, s.due_minor, s.status, s.reference,
              s.amount_minor, s.late_fee_minor,
              (cy.payout_user_id = $2 OR cy.payout_partner_user_id = $2) AS recipient
       FROM cycles cy
       LEFT JOIN v_cycle_member_status s ON s.cycle_id = cy.id AND s.user_id = $2
       WHERE cy.circle_id = $1 ORDER BY cy.number`,
      [circle.id, userId],
    );
    const { rows: payouts } = await tx.query<{
      cycle_number: number;
      amount_minor: string;
      reference: string;
      confirmed_at: Date | null;
    }>(
      `SELECT cy.number AS cycle_number,
              CASE WHEN cy.payout_partner_user_id IS NOT NULL THEN e.amount_minor / 2
                   ELSE e.amount_minor END AS amount_minor,
              e.reference,
              (SELECT min(c.created_at) FROM ledger_entries c
               WHERE c.target_entry_id = e.id AND c.entry_type = 'payout_confirmed'
                 AND c.subject_user_id = $2) AS confirmed_at
       FROM ledger_entries e JOIN cycles cy ON cy.id = e.cycle_id
       WHERE e.circle_id = $1 AND e.entry_type = 'payout' AND e.amount_minor IS NOT NULL
         AND (cy.payout_user_id = $2 OR cy.payout_partner_user_id = $2)
       ORDER BY cy.number`,
      [circle.id, userId],
    );
    const defaults = entries.filter(
      (e) =>
        e.type === 'default_marked' &&
        !entries.some(
          (c) => c.type === 'correction' && c.targetEntryId === e.id,
        ),
    );
    const head = await tx.query<{ seq: string; hash: string }>(
      `SELECT seq, hash FROM ledger_entries WHERE circle_id = $1 ORDER BY seq DESC LIMIT 1`,
      [circle.id],
    );
    const paidMinor = cycles
      .filter((c) => c.status === 'verified')
      .reduce(
        (sum, c) =>
          sum + toInt(c.amount_minor ?? '0') + toInt(c.late_fee_minor ?? '0'),
        0,
      );
    const receivedMinor = payouts.reduce(
      (sum, p) => sum + toInt(p.amount_minor),
      0,
    );
    const owedMinor = defaults.reduce(
      (sum, d) => sum + (d.amountMinor ?? 0),
      0,
    );
    const t = agreementTerms(circle);
    return {
      generatedAt: this.clock.now().toISOString(),
      generatedBy: actor?.name ?? '',
      circle: {
        name: circle.name,
        publicCode: circle.publicCode,
        status: circle.status,
        contributionMinor: circle.contributionMinor,
        interval: t.interval,
        intervalDays: circle.intervalDays,
        turnRule: circle.turnRule,
        collectionMode: circle.collectionMode,
        plannedCycles: circle.plannedCycles,
        firstDueDate: circle.firstDueDate,
        graceDays: circle.graceDays,
        lateFeeMinor: circle.lateFeeMinor,
        organizer: organizer?.name ?? '',
      },
      member: {
        name: member.name,
        joinedAt: member.joined_at ? member.joined_at.toISOString() : null,
      },
      agreement: signed
        ? {
            signedAt: signed.createdAt,
            reference: signed.reference,
            termsHash: terms[0]?.terms_hash ?? '',
          }
        : null,
      cycles: cycles.map((c) => ({
        number: c.number,
        dueDate: c.due_date,
        dueMinor: c.due_minor === null ? 0 : toInt(c.due_minor),
        status:
          c.recipient && c.status === null ? 'receives' : (c.status ?? '—'),
        reference: c.reference,
        amountMinor: c.amount_minor === null ? null : toInt(c.amount_minor),
        lateFeeMinor:
          c.late_fee_minor === null ? null : toInt(c.late_fee_minor),
        recipient: c.recipient,
      })),
      payoutsReceived: payouts.map((p) => ({
        cycleNumber: p.cycle_number,
        amountMinor: toInt(p.amount_minor),
        reference: p.reference,
        confirmedAt: p.confirmed_at ? p.confirmed_at.toISOString() : null,
      })),
      reminders: await this.remindersFor(tx, circle.id, userId),
      defaults: defaults.map((d) => ({
        cycleNumber: d.cycleNumber ?? 0,
        amountMinor: d.amountMinor ?? 0,
        note: d.note,
        markedBy: d.actorName,
        markedAt: d.createdAt,
        reference: d.reference,
      })),
      totals: { paidMinor, receivedMinor, owedMinor },
      chainHead: { seq: toInt(head.rows[0].seq), hash: head.rows[0].hash },
    };
  }

  /** Automatic reminders and organizer nudges that reached the member. */
  private async remindersFor(
    db: Db,
    circleId: string,
    userId: string,
  ): Promise<EvidencePack['reminders']> {
    // every automatic reminder and organizer nudge leaves a notification
    const { rows } = await db.query<{
      cycle_number: number | null;
      created_at: Date;
      kind: string;
    }>(
      `SELECT (n.payload->>'cycleNumber')::int AS cycle_number, n.created_at, n.kind
       FROM notifications n
       WHERE n.circle_id = $1 AND n.user_id = $2
         AND n.kind IN ('reminder_due', 'reminder_overdue', 'organizer_nudge')
       ORDER BY n.created_at`,
      [circleId, userId],
    );
    return rows.map((r) => ({
      cycleNumber: r.cycle_number ?? 0,
      sentAt: r.created_at.toISOString(),
      kind: r.kind,
    }));
  }

  /** Cycle ids with a default still standing for the member. */
  private async liveDefaults(
    db: Db,
    circleId: string,
    userId: string,
  ): Promise<Set<string>> {
    const { rows } = await db.query<{ cycle_id: string }>(
      `SELECT e.cycle_id FROM ledger_entries e
       WHERE e.circle_id = $1 AND e.subject_user_id = $2
         AND e.entry_type::text = 'default_marked'
         AND NOT EXISTS (SELECT 1 FROM ledger_entries c
                         WHERE c.entry_type = 'correction' AND c.target_entry_id = e.id)`,
      [circleId, userId],
    );
    return new Set(rows.map((r) => r.cycle_id));
  }
}
