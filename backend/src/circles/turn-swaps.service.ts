import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { isUuid, withTransaction } from '../database/transaction';
import { LedgerService } from '../ledger/ledger.service';
import { NotificationsService } from '../notifications/notifications.service';
import { forbiddenRole } from './circle-role.guard';
import type { Membership } from './circle-role.guard';
import { CirclesRepository } from './circles.repository';
import type {
  CircleRecord,
  CycleRecord,
  SwapRecord,
} from './circles.repository';
import { CirclesService } from './circles.service';
import type { CircleDetail } from './circles.types';
import {
  earlyTurnCount,
  isLargeCircle,
  VERIFIED_TIER,
} from './domain/trust-policy';

const conflict = (code: string, message: string, extra = {}) =>
  new AppException(409, code, message, extra);
const swapNotFound = () =>
  new AppException(404, 'SWAP_NOT_FOUND', 'Swap request not found');

/**
 * Turn swaps (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-05). A member asks to
 * trade one of their open turns for another member's; the other member
 * consents; the organizer approves. When the organizer is one of the two,
 * both consenting is enough. Only then do the two cycles trade recipients,
 * recorded as a `turn_swapped` ledger entry. Turns that already have
 * payments, and shared half-slot turns, cannot be swapped.
 */
@Injectable()
export class TurnSwapsService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly repo: CirclesRepository,
    private readonly circles: CirclesService,
    private readonly ledger: LedgerService,
    private readonly notifications: NotificationsService,
  ) {}

  request(
    m: Membership,
    myCycle: number,
    theirCycle: number,
  ): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.circles.lock(tx, m.circleId);
      const cycles = await this.repo.cycles(tx, circle.id);
      const from = cycles.find((c) => c.number === myCycle);
      const to = cycles.find((c) => c.number === theirCycle);
      if (!from || !to || from.id === to.id)
        throw new AppException(404, 'CYCLE_NOT_FOUND', 'Cycle not found');
      if (from.payoutUserId !== m.userId) throw forbiddenRole();
      const other = to.payoutUserId;
      if (!other || other === m.userId)
        throw new AppException(
          400,
          'INVALID_SWAP',
          'Choose a turn held by another member',
        );
      await this.assertSwappable(tx, circle, from, to);
      const open = await this.repo.openSwaps(tx, circle.id);
      if (
        open.some((s) =>
          [s.fromCycleId, s.toCycleId].some(
            (id) => id === from.id || id === to.id,
          ),
        )
      )
        throw conflict(
          'SWAP_PENDING',
          'One of these turns already has a swap request waiting',
        );
      const id = await this.repo.insertSwap(tx, {
        circleId: circle.id,
        requestedBy: m.userId,
        fromCycleId: from.id,
        toUserId: other,
        toCycleId: to.id,
      });
      await this.notifications.notify(tx, [
        {
          userId: other,
          kind: 'swap_requested',
          circleId: circle.id,
          payload: {
            swapId: id,
            userId: m.userId,
            cycleNumber: to.number,
            offeredCycle: from.number,
          },
        },
      ]);
      return this.circles.detail(tx, circle.id, m.userId);
    });
  }

  /** The other member agrees; with the organizer as a party that settles it. */
  accept(m: Membership, swapId: string): Promise<CircleDetail> {
    return this.act(m, swapId, async (tx, circle, s) => {
      if (s.toUserId !== m.userId) throw forbiddenRole();
      if (s.status !== 'requested')
        throw conflict('SWAP_NOT_OPEN', 'This swap is no longer waiting');
      const organizer = await this.organizerId(tx, circle.id);
      if (organizer === s.requestedBy || organizer === s.toUserId) {
        await this.apply(tx, circle, s, m.userId);
        return;
      }
      await this.repo.setSwapStatus(
        tx,
        s.id,
        'accepted',
        this.clock.now(),
        m.userId,
      );
      if (organizer)
        await this.notifications.notify(tx, [
          {
            userId: organizer,
            kind: 'swap_accepted',
            circleId: circle.id,
            payload: {
              swapId: s.id,
              cycleNumber: s.fromCycle,
              otherCycle: s.toCycle,
            },
          },
        ]);
    });
  }

  decline(
    m: Membership,
    swapId: string,
    reason?: string,
  ): Promise<CircleDetail> {
    return this.act(m, swapId, async (tx, circle, s) => {
      if (s.toUserId !== m.userId) throw forbiddenRole();
      if (s.status !== 'requested')
        throw conflict('SWAP_NOT_OPEN', 'This swap is no longer waiting');
      await this.end(tx, circle, s, 'declined', m.userId, reason);
    });
  }

  approve(m: Membership, swapId: string): Promise<CircleDetail> {
    return this.act(m, swapId, async (tx, circle, s) => {
      if (m.role !== 'organizer') throw forbiddenRole();
      if (s.status !== 'accepted')
        throw conflict(
          'SWAP_NOT_ACCEPTED',
          'The other member has not agreed to this swap yet',
        );
      await this.apply(tx, circle, s, m.userId);
    });
  }

  reject(
    m: Membership,
    swapId: string,
    reason?: string,
  ): Promise<CircleDetail> {
    return this.act(m, swapId, async (tx, circle, s) => {
      if (m.role !== 'organizer') throw forbiddenRole();
      await this.end(tx, circle, s, 'rejected', m.userId, reason);
    });
  }

  cancel(m: Membership, swapId: string): Promise<CircleDetail> {
    return this.act(m, swapId, async (tx, _circle, s) => {
      if (s.requestedBy !== m.userId) throw forbiddenRole();
      await this.repo.setSwapStatus(
        tx,
        s.id,
        'cancelled',
        this.clock.now(),
        m.userId,
      );
    });
  }

  private act(
    m: Membership,
    swapId: string,
    fn: (tx: PoolClient, circle: CircleRecord, s: SwapRecord) => Promise<void>,
  ): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.circles.lock(tx, m.circleId);
      const s = isUuid(swapId)
        ? await this.repo.lockSwap(tx, circle.id, swapId)
        : null;
      if (!s) throw swapNotFound();
      if (s.status !== 'requested' && s.status !== 'accepted')
        throw conflict('SWAP_NOT_OPEN', 'This swap is no longer waiting');
      await fn(tx, circle, s);
      return this.circles.detail(tx, circle.id, m.userId);
    });
  }

  /** Re-checks everything, then the two cycles trade recipients. */
  private async apply(
    tx: PoolClient,
    circle: CircleRecord,
    s: SwapRecord,
    actorId: string,
  ): Promise<void> {
    const cycles = await this.repo.cycles(tx, circle.id);
    const from = cycles.find((c) => c.id === s.fromCycleId);
    const to = cycles.find((c) => c.id === s.toCycleId);
    if (
      !from ||
      !to ||
      from.payoutUserId !== s.requestedBy ||
      to.payoutUserId !== s.toUserId
    )
      throw conflict(
        'SWAP_OUT_OF_DATE',
        'These turns changed since the swap was asked for',
      );
    await this.assertSwappable(tx, circle, from, to);
    await this.assertEarlyTurnsVerified(tx, circle, cycles, from, to);
    await this.repo.swapRecipients(tx, circle.id, from.id, to.id);
    await this.repo.setSwapStatus(
      tx,
      s.id,
      'approved',
      this.clock.now(),
      actorId,
    );
    await this.ledger.append(tx, {
      circleId: circle.id,
      type: 'turn_swapped',
      actorUserId: actorId,
      payload: {
        swapId: s.id,
        // after the swap: who receives which cycle
        turns: [
          { cycleNumber: from.number, userId: s.toUserId },
          { cycleNumber: to.number, userId: s.requestedBy },
        ],
      },
    });
    await this.notifications.notify(
      tx,
      [s.requestedBy, s.toUserId].map((userId) => ({
        userId,
        kind: 'swap_approved' as const,
        circleId: circle.id,
        payload: {
          swapId: s.id,
          // your turn is now this cycle
          cycleNumber: userId === s.requestedBy ? to.number : from.number,
        },
      })),
    );
  }

  private async end(
    tx: PoolClient,
    circle: CircleRecord,
    s: SwapRecord,
    status: 'declined' | 'rejected',
    actorId: string,
    reason?: string,
  ): Promise<void> {
    await this.repo.setSwapStatus(
      tx,
      s.id,
      status,
      this.clock.now(),
      actorId,
      reason ?? null,
    );
    await this.notifications.notify(tx, [
      {
        userId: s.requestedBy,
        kind: 'swap_declined',
        circleId: circle.id,
        payload: {
          swapId: s.id,
          status,
          cycleNumber: s.toCycle,
          ...(reason ? { reason } : {}),
        },
      },
    ]);
  }

  private async assertSwappable(
    tx: PoolClient,
    circle: CircleRecord,
    from: CycleRecord,
    to: CycleRecord,
  ): Promise<void> {
    if (circle.status !== 'active')
      throw conflict('CIRCLE_NOT_ACTIVE', 'This circle is not running');
    if (from.status !== 'open' || to.status !== 'open')
      throw conflict('CYCLE_CLOSED', 'Only turns still to come can be swapped');
    if (from.payoutPartnerUserId || to.payoutPartnerUserId)
      throw conflict('SHARED_SLOT', 'A shared turn cannot be swapped');
    if (
      (await this.repo.cycleHasPayments(tx, from.id)) ||
      (await this.repo.cycleHasPayments(tx, to.id))
    )
      throw conflict(
        'CYCLE_HAS_PAYMENTS',
        'Members already paid for one of these turns',
      );
  }

  /** Large circles: an unverified member may not move into the first third. */
  private async assertEarlyTurnsVerified(
    tx: PoolClient,
    circle: CircleRecord,
    cycles: CycleRecord[],
    from: CycleRecord,
    to: CycleRecord,
  ): Promise<void> {
    if (!isLargeCircle(circle.contributionMinor, circle.plannedCycles)) return;
    const early = earlyTurnCount(cycles.length);
    const movers = [
      { userId: to.payoutUserId!, cycle: from.number },
      { userId: from.payoutUserId!, cycle: to.number },
    ].filter((x) => x.cycle <= early);
    const unverified: string[] = [];
    for (const x of movers)
      if ((await this.repo.kycTier(tx, x.userId)) < VERIFIED_TIER)
        unverified.push(x.userId);
    if (unverified.length > 0)
      throw new AppException(
        409,
        'KYC_REQUIRED_FOR_TURNS',
        'Members who take the pot early in a large circle must verify their identity',
        { requiredTier: VERIFIED_TIER, userIds: unverified },
      );
  }

  private async organizerId(
    tx: PoolClient,
    circleId: string,
  ): Promise<string | null> {
    const members = await this.repo.members(tx, circleId);
    return members.find((x) => x.role === 'organizer')?.userId ?? null;
  }
}
