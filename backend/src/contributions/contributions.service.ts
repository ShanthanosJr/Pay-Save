import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { AppException } from '../common/errors/app.exception';
import { forbiddenRole } from '../circles/circle-role.guard';
import type { Membership } from '../circles/circle-role.guard';
import { CirclesRepository } from '../circles/circles.repository';
import { CirclesService, lateFeeApplies } from '../circles/circles.service';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { localDate } from '../circles/domain/schedule';
import { NotificationsService } from '../notifications/notifications.service';
import { PG_POOL } from '../database/database.module';
import { isUuid, toInt, withTransaction } from '../database/transaction';
import { LedgerService } from '../ledger/ledger.service';
import type {
  ContributionRef,
  LedgerEntry,
  PaymentMethod,
} from '../ledger/ledger.types';
import { RecordContributionDto } from './dto/contributions.dto';

export interface VerifyQueueItem {
  entryId: string;
  reference: string;
  cycleNumber: number;
  subjectUserId: string;
  subjectName: string;
  amountMinor: number;
  method: PaymentMethod | null;
  provider: string | null;
  receiptReference: string | null;
  recordedAt: string;
  actorName: string;
  /** Late fee paid with it (CF-CE-04); verifying the payment verifies both. */
  lateFeeMinor: number | null;
  /** The fee's own entry, for the organizer to waive it. */
  lateFeeEntryId: string | null;
}

/** A device may have saved a payment offline; its time counts only if recent. */
const OFFLINE_GRACE_MS = 72 * 3_600_000;

const conflict = (code: string, message: string) =>
  new AppException(409, code, message);

@Injectable()
export class ContributionsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    private readonly circles: CirclesService,
    private readonly repo: CirclesRepository,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Idempotent on (circle, clientEntryId): a replay returns the original with created=false. */
  record(
    m: Membership,
    dto: RecordContributionDto,
  ): Promise<{ entry: LedgerEntry; created: boolean }> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.circles.lock(tx, m.circleId);
      const existing = await this.ledger.findByClientEntryId(
        tx,
        circle.id,
        dto.clientEntryId,
      );
      if (existing) {
        if (
          existing.type !== 'contribution_recorded' ||
          existing.actorUserId !== m.userId
        )
          throw conflict('ALREADY_RECORDED', 'This entry id is already used');
        return {
          entry: await this.ledger.getEntry(tx, circle.id, existing.id),
          created: false,
        };
      }

      const subjectUserId = (dto.subjectUserId ?? m.userId).toLowerCase();
      if (subjectUserId !== m.userId && m.role !== 'organizer')
        throw forbiddenRole();
      const members = await this.repo.members(tx, circle.id);
      if (!members.some((x) => x.userId === subjectUserId))
        throw new AppException(404, 'MEMBER_NOT_FOUND', 'Member not found');
      if (circle.status !== 'active')
        throw conflict('CIRCLE_NOT_ACTIVE', 'This circle is not active');

      const cycle = (await this.repo.cycles(tx, circle.id)).find(
        (c) => c.number === dto.cycleNumber,
      );
      const status =
        cycle?.status === 'open'
          ? await this.repo.memberStatus(tx, cycle.id, subjectUserId)
          : null;
      if (
        cycle?.status === 'open' &&
        (cycle.payoutUserId === subjectUserId ||
          cycle.payoutPartnerUserId === subjectUserId)
      )
        throw conflict(
          'OWN_TURN',
          'The member receiving this cycle does not contribute to it',
        );
      if (!cycle || !status)
        throw conflict('CYCLE_NOT_OPEN', 'This cycle is not open');
      if (status.contributionId)
        throw conflict(
          'ALREADY_RECORDED',
          'A payment is already recorded for this cycle',
        );
      // one payment covers every slot the member holds: unit × slots
      const amountMinor = status.dueMinor;

      const id = await this.ledger.append(tx, {
        circleId: circle.id,
        cycleId: cycle.id,
        type: 'contribution_recorded',
        subjectUserId,
        actorUserId: m.userId,
        amountMinor,
        method: dto.method,
        provider: dto.provider || null,
        receiptReference: dto.receiptReference || null,
        clientEntryId: dto.clientEntryId,
        deviceCreatedAt: dto.deviceCreatedAt ?? null,
      });
      // After the grace period a flat late fee goes into this cycle's pot.
      // A payment saved offline counts from when the phone saved it, if
      // that is within the last 72 hours; otherwise from now.
      const now = this.clock.now();
      const device = dto.deviceCreatedAt ? new Date(dto.deviceCreatedAt) : null;
      const paidAt =
        device &&
        device <= now &&
        now.getTime() - device.getTime() <= OFFLINE_GRACE_MS
          ? device
          : now;
      let lateFeeMinor: number | null = null;
      if (lateFeeApplies(circle, cycle.dueDate, localDate(paidAt))) {
        lateFeeMinor = circle.lateFeeMinor;
        await this.ledger.append(tx, {
          circleId: circle.id,
          cycleId: cycle.id,
          type: 'late_fee',
          subjectUserId,
          actorUserId: m.userId,
          amountMinor: lateFeeMinor,
          targetEntryId: id,
          payload: {
            dueDate: cycle.dueDate,
            graceDays: circle.graceDays,
            paidOn: localDate(paidAt),
          },
        });
      }
      const entry = await this.ledger.getEntry(tx, circle.id, id);
      const about = {
        entryId: id,
        reference: entry.reference,
        cycleNumber: cycle.number,
        amountMinor,
        lateFeeMinor,
        subjectUserId,
      };
      await this.notifications.notify(
        tx,
        subjectUserId === m.userId
          ? members
              .filter((x) => x.role === 'organizer' && x.userId !== m.userId)
              .map((x) => ({
                userId: x.userId,
                kind: 'payment_recorded' as const,
                circleId: circle.id,
                payload: about,
              }))
          : [
              {
                userId: subjectUserId,
                kind: 'payment_recorded_for_you',
                circleId: circle.id,
                payload: about,
              },
            ],
      );
      return {
        entry,
        created: true,
      };
    });
  }

  verify(m: Membership, entryId: string): Promise<{ entry: LedgerEntry }> {
    return withTransaction(this.pool, async (tx) => {
      const c = await this.pending(tx, m.circleId, entryId);
      const id = await this.ledger.append(tx, {
        circleId: m.circleId,
        cycleId: c.cycleId,
        type: 'contribution_verified',
        subjectUserId: c.subjectUserId,
        actorUserId: m.userId,
        targetEntryId: c.id,
      });
      await this.tell(tx, m, c, 'payment_verified');
      return { entry: await this.ledger.getEntry(tx, m.circleId, id) };
    });
  }

  reject(
    m: Membership,
    entryId: string,
    reason: string,
  ): Promise<{ entry: LedgerEntry }> {
    return this.correct(m, entryId, reason, false);
  }

  /**
   * Undoes a verification made by mistake. Only while the cycle is open:
   * once it is closed the payout has been calculated from it.
   */
  reverse(
    m: Membership,
    entryId: string,
    reason: string,
  ): Promise<{ entry: LedgerEntry }> {
    return this.correct(m, entryId, reason, true);
  }

  /** Never edits: appends a correction that points at the original (FR-08). */
  private correct(
    m: Membership,
    entryId: string,
    reason: string,
    verified: boolean,
  ): Promise<{ entry: LedgerEntry }> {
    return withTransaction(this.pool, async (tx) => {
      const c = await this.pending(tx, m.circleId, entryId, verified);
      if (verified && !c.verified)
        throw conflict('NOT_VERIFIED', 'This entry has not been verified');
      const id = await this.ledger.append(tx, {
        circleId: m.circleId,
        cycleId: c.cycleId,
        type: 'correction',
        subjectUserId: c.subjectUserId,
        actorUserId: m.userId,
        targetEntryId: c.id,
        amountMinor: -c.amountMinor,
        note: reason,
        payload: { kind: verified ? 'verification_reversed' : 'rejected' },
      });
      await this.tell(tx, m, c, 'payment_rejected', reason);
      return { entry: await this.ledger.getEntry(tx, m.circleId, id) };
    });
  }

  /**
   * Organizer waives a late fee with a reason while the cycle is open. A
   * correction entry points at the fee; the fee entry itself never changes.
   */
  waiveLateFee(
    m: Membership,
    entryId: string,
    reason: string,
  ): Promise<{ entry: LedgerEntry }> {
    return withTransaction(this.pool, async (tx) => {
      await this.circles.lock(tx, m.circleId);
      const fee = isUuid(entryId)
        ? await this.ledger.getEntry(tx, m.circleId, entryId).catch(() => null)
        : null;
      if (!fee || fee.type !== 'late_fee')
        throw new AppException(404, 'ENTRY_NOT_FOUND', 'Entry not found');
      const { rows } = await tx.query<{
        waived: boolean;
        open: boolean;
        cycle_id: string;
      }>(
        `SELECT (SELECT cycle_id FROM ledger_entries WHERE id = $1) AS cycle_id,
                EXISTS (SELECT 1 FROM ledger_entries
                        WHERE entry_type = 'correction' AND target_entry_id = $1) AS waived,
                EXISTS (SELECT 1 FROM ledger_entries e JOIN cycles cy ON cy.id = e.cycle_id
                        WHERE e.id = $1 AND cy.status = 'open') AS open`,
        [fee.id],
      );
      if (rows[0].waived)
        throw conflict('ENTRY_CORRECTED', 'This fee was already waived');
      if (!rows[0].open) throw conflict('CYCLE_CLOSED', 'This cycle is closed');
      const id = await this.ledger.append(tx, {
        circleId: m.circleId,
        cycleId: rows[0].cycle_id,
        type: 'correction',
        subjectUserId: fee.subjectUserId,
        actorUserId: m.userId,
        targetEntryId: fee.id,
        amountMinor: -(fee.amountMinor ?? 0),
        note: reason,
        payload: { kind: 'late_fee_waived' },
      });
      return { entry: await this.ledger.getEntry(tx, m.circleId, id) };
    });
  }

  async verifyQueue(m: Membership): Promise<{ items: VerifyQueueItem[] }> {
    const { rows } = await this.pool.query<{
      id: string;
      reference: string;
      cycle_number: number;
      subject_user_id: string;
      subject_name: string;
      amount_minor: string;
      method: PaymentMethod | null;
      method_provider: string | null;
      receipt_reference: string | null;
      created_at: Date;
      actor_name: string;
      late_fee_minor: string | null;
      late_fee_entry_id: string | null;
    }>(
      `SELECT e.id, e.reference, s.cycle_number, e.subject_user_id, su.display_name AS subject_name,
              e.amount_minor, e.method, e.method_provider, e.receipt_reference, e.created_at,
              au.display_name AS actor_name, s.late_fee_minor, s.late_fee_entry_id
       FROM v_cycle_member_status s
       JOIN ledger_entries e ON e.id = s.contribution_id
       JOIN users su ON su.id = e.subject_user_id
       JOIN users au ON au.id = e.actor_user_id
       WHERE s.circle_id = $1 AND s.status = 'recorded'
       ORDER BY e.seq`,
      [m.circleId],
    );
    return {
      items: rows.map((r) => ({
        entryId: r.id,
        reference: r.reference,
        cycleNumber: r.cycle_number,
        subjectUserId: r.subject_user_id,
        subjectName: r.subject_name,
        amountMinor: toInt(r.amount_minor),
        method: r.method,
        provider: r.method_provider,
        receiptReference: r.receipt_reference,
        recordedAt: r.created_at.toISOString(),
        actorName: r.actor_name,
        lateFeeMinor:
          r.late_fee_minor === null ? null : toInt(r.late_fee_minor),
        lateFeeEntryId: r.late_fee_entry_id,
      })),
    };
  }

  /** Every entry about you reaches your inbox. */
  private async tell(
    tx: PoolClient,
    m: Membership,
    c: ContributionRef,
    kind: 'payment_verified' | 'payment_rejected',
    reason?: string,
  ): Promise<void> {
    if (c.subjectUserId === m.userId) return;
    const original = await this.ledger.getEntry(tx, m.circleId, c.id);
    await this.notifications.notify(tx, [
      {
        userId: c.subjectUserId,
        kind,
        circleId: m.circleId,
        payload: {
          entryId: c.id,
          reference: original.reference,
          cycleNumber: original.cycleNumber,
          amountMinor: c.amountMinor,
          ...(reason ? { reason } : {}),
        },
      },
    ]);
  }

  private async pending(
    tx: PoolClient,
    circleId: string,
    entryId: string,
    allowVerified = false,
  ): Promise<ContributionRef> {
    await this.circles.lock(tx, circleId);
    const c = isUuid(entryId)
      ? await this.ledger.findContribution(tx, circleId, entryId)
      : null;
    if (!c) throw new AppException(404, 'ENTRY_NOT_FOUND', 'Entry not found');
    if (c.corrected)
      throw conflict('ENTRY_CORRECTED', 'This entry was already rejected');
    if (c.verified && !allowVerified)
      throw conflict('ALREADY_VERIFIED', 'This entry is already verified');
    if (c.verified) {
      const cycle = (await this.repo.cycles(tx, circleId)).find(
        (x) => x.id === c.cycleId,
      );
      if (cycle?.status !== 'open')
        throw conflict(
          'CYCLE_CLOSED',
          'This cycle is closed and paid out; its records can no longer change',
        );
    }
    return c;
  }
}
