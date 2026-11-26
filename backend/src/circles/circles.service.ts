import { Inject, Injectable } from '@nestjs/common';
import { Pool, PoolClient } from 'pg';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { AppException } from '../common/errors/app.exception';
import { PG_POOL } from '../database/database.module';
import { Db, withTransaction } from '../database/transaction';
import { LedgerService } from '../ledger/ledger.service';
import { NotificationsService } from '../notifications/notifications.service';
import { PlansService } from '../plans/plans.service';
import {
  PAYOUT_CHANGE_COOLING_HOURS,
  PayoutsService,
} from '../payouts/payouts.service';
import { avatarUrl } from '../users/image-type';
import { CircleInvitationsRepository } from './circle-invitations.repository';
import type { LedgerEntry } from '../ledger/ledger.types';
import { circleNotFound, forbiddenRole, Membership } from './circle-role.guard';
import {
  CircleRecord,
  CirclesRepository,
  CollectionMode,
  CycleRecord,
  MemberRecord,
  MemberStatusRecord,
} from './circles.repository';
import { CircleDetail, CircleSummary, PayTo, Total } from './circles.types';
import { generateJoinCode, normalizeJoinCode } from './domain/join-code';
import { newLotterySeed } from './domain/lottery';
import {
  canShareSlots,
  extraSlots,
  isValidTurnOrder,
  lotteryOrderSlots,
  pairToken,
  parseTurn,
  sharedPairs,
  totalSlots,
} from './domain/slots';
import { addDays, dueDateFor, isValidDate, localDate } from './domain/schedule';
import { CreateCircleDto } from './dto/circles.dto';
import { agreementHash, agreementTerms } from './domain/agreement';
import {
  isLargeCircle,
  mustBeVerifiedToStart,
  promisesReturns,
  VERIFIED_TIER,
} from './domain/trust-policy';

interface Loaded {
  circle: CircleRecord;
  members: MemberRecord[];
  cycles: CycleRecord[];
  current: CycleRecord | undefined;
  statuses: MemberStatusRecord[];
}

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);

const conflict = (code: string, message: string) =>
  new AppException(409, code, message);

export const kycRequired = (userIds?: string[]) =>
  new AppException(
    403,
    'KYC_REQUIRED',
    'Verify your identity to run a circle this large',
    { requiredTier: VERIFIED_TIER, ...(userIds ? { userIds } : {}) },
  );

export const notAPal = () =>
  new AppException(
    403,
    'NOT_A_PAL',
    "Only the organizer's pals can join this circle",
  );

@Injectable()
export class CirclesService {
  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly repo: CirclesRepository,
    private readonly ledger: LedgerService,
    private readonly payouts: PayoutsService,
    private readonly invitations: CircleInvitationsRepository,
    private readonly notifications: NotificationsService,
    private readonly plans: PlansService,
  ) {}

  async create(userId: string, dto: CreateCircleDto): Promise<CircleDetail> {
    const today = localDate(this.clock.now());
    if (
      !isValidDate(dto.firstDueDate) ||
      dto.firstDueDate < today ||
      dto.firstDueDate > addDays(today, 365)
    ) {
      throw new AppException(
        400,
        'INVALID_FIRST_DUE_DATE',
        'First due date must be between today and one year from today',
      );
    }
    assertLateFee(dto.lateFeeMinor ?? 0, dto.contributionMinor);
    if ((dto.interval === 'custom') !== (dto.intervalDays !== undefined))
      throw new AppException(
        400,
        'INVALID_INTERVAL_DAYS',
        'Give the number of days only for a custom interval',
      );
    if (promisesReturns(dto.name))
      throw new AppException(
        400,
        'CIRCLE_NAME_NOT_ALLOWED',
        'A seettu pot is only what members pay in. Remove words that promise profit or returns',
      );
    return withTransaction(this.pool, async (tx) => {
      await this.plans.assertCanOrganize(tx, userId, dto.plannedCycles);
      if (
        isLargeCircle(dto.contributionMinor, dto.plannedCycles) &&
        (await this.repo.kycTier(tx, userId)) < VERIFIED_TIER
      )
        throw kycRequired();
      let circleId: string | null = null;
      for (let attempt = 0; !circleId; attempt++) {
        if (attempt === 10) throw new Error('could not allocate a join code');
        circleId = await this.repo.insert(tx, {
          joinCode: generateJoinCode(),
          name: dto.name,
          contributionMinor: dto.contributionMinor,
          interval: dto.interval,
          intervalDays: dto.interval === 'custom' ? dto.intervalDays! : null,
          graceDays: dto.graceDays ?? 0,
          lateFeeMinor: dto.lateFeeMinor ?? 0,
          turnRule: dto.turnRule,
          plannedCycles: dto.plannedCycles,
          firstDueDate: dto.firstDueDate,
          collectionMode: dto.collectionMode ?? 'direct_to_recipient',
          createdBy: userId,
        });
      }
      await this.repo.addMember(tx, circleId, userId, 'organizer');
      await this.payouts.shareDefault(tx, circleId, userId);
      await this.ledger.append(tx, {
        circleId,
        type: 'member_added',
        subjectUserId: userId,
        actorUserId: userId,
        payload: { role: 'organizer' },
      });
      return this.detail(tx, circleId, userId);
    });
  }

  async list(userId: string): Promise<{ circles: CircleSummary[] }> {
    const ids = await this.repo.circleIdsFor(this.pool, userId);
    const circles: CircleSummary[] = [];
    for (const id of ids) {
      circles.push(this.toSummary(await this.load(this.pool, id), userId));
    }
    return { circles };
  }

  get(m: Membership): Promise<CircleDetail> {
    return this.detail(this.pool, m.circleId, m.userId);
  }

  async join(userId: string, rawCode: string): Promise<CircleDetail> {
    const code = normalizeJoinCode(rawCode);
    const invalid = () =>
      new AppException(404, 'INVALID_JOIN_CODE', 'Join code not recognised');
    if (!code) throw invalid();
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.repo.lockByJoinCode(tx, code);
      if (!circle) throw invalid();
      const members = await this.repo.members(tx, circle.id);
      if (members.some((x) => x.userId === userId))
        throw conflict('ALREADY_MEMBER', 'You are already in this circle');
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      if (totalSlots(members) >= circle.plannedCycles)
        throw conflict('CIRCLE_FULL', 'This circle is full');
      // Seettu is built on trust: only the organizer's pals may join.
      const organizer = members.find((x) => x.role === 'organizer');
      if (
        !organizer ||
        !(await this.invitations.arePals(tx, organizer.userId, userId))
      )
        throw notAPal();
      await this.repo.addMember(tx, circle.id, userId, 'member');
      await this.payouts.shareDefault(tx, circle.id, userId);
      await this.ledger.append(tx, {
        circleId: circle.id,
        type: 'member_added',
        subjectUserId: userId,
        actorUserId: userId,
        payload: { role: 'member', via: 'join_code' },
      });
      await this.notifications.notify(tx, [
        {
          userId: organizer.userId,
          kind: 'member_joined',
          circleId: circle.id,
          payload: { userId },
        },
      ]);
      return this.detail(tx, circle.id, userId);
    });
  }

  commitLottery(m: Membership): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      if (circle.turnRule !== 'lottery')
        throw conflict('WRONG_TURN_RULE', 'This circle does not use a lottery');
      const { seed, commitment } = newLotterySeed();
      await this.repo.setLotteryCommitment(
        tx,
        circle.id,
        seed,
        commitment,
        this.clock.now(),
      );
      return this.detail(tx, circle.id, m.userId);
    });
  }

  start(m: Membership, requested?: string[]): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      const members = await this.repo.members(tx, circle.id);
      if (members.length < 2)
        throw conflict('NOT_ENOUGH_MEMBERS', 'At least 2 members are needed');
      const ids = members.map((x) => x.userId);
      // Everyone receives the pot once, so everyone needs a way to be paid.
      const kinds = await this.payouts.kindsByMember(tx, circle.id);
      const missing = ids.filter((id) => !kinds.has(id));
      if (missing.length > 0)
        throw new AppException(
          409,
          'PAYOUT_DETAILS_MISSING',
          'Every member must share how they get paid before the circle starts',
          { userIds: missing },
        );

      const holdings = members;
      let order: string[];
      const payload: Record<string, unknown> = { rule: circle.turnRule };
      const slots = extraSlots(holdings);
      if (slots) payload.slots = slots;
      const shared = sharedPairs(holdings);
      if (shared.length > 0) payload.shared = shared;
      if (circle.turnRule === 'lottery') {
        if (!circle.lotterySeed || !circle.lotteryCommitment)
          throw conflict(
            'LOTTERY_NOT_COMMITTED',
            'Commit the lottery before starting',
          );
        order = lotteryOrderSlots(circle.lotterySeed, holdings);
        payload.seed = circle.lotterySeed;
        payload.commitment = circle.lotteryCommitment;
      } else {
        // a shared turn is "idA+idB", in either order
        order = (requested ?? []).map((t) => {
          const p = parseTurn(t.toLowerCase());
          return p.partnerId ? pairToken(p.userId, p.partnerId) : p.userId;
        });
        if (!isValidTurnOrder(order, holdings)) {
          throw new AppException(
            400,
            'INVALID_TURN_ORDER',
            'Order must list every member once for each slot they hold, and each shared slot once',
          );
        }
      }
      payload.order = order;

      // Everyone signs the same terms before money starts moving.
      const termsHash = agreementHash(agreementTerms(circle, holdings));
      const signatures = await this.repo.agreementSignatures(tx, circle.id);
      const unsigned = ids.filter(
        (id) => signatures.get(id)?.termsHash !== termsHash,
      );
      if (unsigned.length > 0)
        throw new AppException(
          409,
          'AGREEMENT_NOT_SIGNED',
          'Every member must sign the circle agreement before it starts',
          { userIds: unsigned },
        );
      payload.termsHash = termsHash;

      if (isLargeCircle(circle.contributionMinor, circle.plannedCycles)) {
        if ((await this.repo.kycTier(tx, m.userId)) < VERIFIED_TIER)
          throw kycRequired();
        const tiers = new Map(members.map((x) => [x.userId, x.kycTier]));
        const unverified = mustBeVerifiedToStart(
          order,
          circle.turnRule === 'lottery',
        )
          .flatMap((t) => {
            const p = parseTurn(t);
            return p.partnerId ? [p.userId, p.partnerId] : [p.userId];
          })
          .filter((id, i, all) => all.indexOf(id) === i)
          .filter((id) => (tiers.get(id) ?? 0) < VERIFIED_TIER);
        if (unverified.length > 0)
          throw new AppException(
            409,
            'KYC_REQUIRED_FOR_TURNS',
            'Members who take the pot early in a large circle must verify their identity',
            { requiredTier: VERIFIED_TIER, userIds: unverified },
          );
      }

      const now = this.clock.now();
      const first = circle.firstDueDate ?? localDate(now);
      if (first < localDate(now))
        throw conflict(
          'FIRST_DUE_DATE_PASSED',
          'The first due date has passed. Choose a new one before starting',
        );
      const dueDates = order.map((_, i) =>
        dueDateFor(first, circle.interval, i + 1, circle.intervalDays),
      );
      const turns = order.map(parseTurn);
      await this.repo.activate(
        tx,
        circle.id,
        turns,
        dueDates,
        now,
        circle.turnRule === 'lottery',
      );
      await this.invitations.cancelPending(tx, circle.id, now);
      await this.ledger.append(tx, {
        circleId: circle.id,
        type: 'turn_order_set',
        actorUserId: m.userId,
        payload,
      });
      await this.notifications.notify(
        tx,
        ids
          .filter((id) => id !== m.userId)
          .map((userId) => ({
            userId,
            kind: 'circle_started' as const,
            circleId: circle.id,
            payload: {
              turn: turns.findIndex((t) => isRecipient(t, userId)) + 1,
              turns: turns.flatMap((t, i) =>
                isRecipient(t, userId) ? [i + 1] : [],
              ),
              firstDueDate: first,
            },
          })),
      );
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /** Draft-only settings the organizer can still change. */
  updateSettings(
    m: Membership,
    mode: CollectionMode | undefined,
    firstDueDate?: string,
    late: { graceDays?: number; lateFeeMinor?: number } = {},
  ): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      if (mode) await this.repo.setCollectionMode(tx, circle.id, mode);
      if (firstDueDate !== undefined) {
        const today = localDate(this.clock.now());
        if (
          !isValidDate(firstDueDate) ||
          firstDueDate < today ||
          firstDueDate > addDays(today, 365)
        )
          throw new AppException(
            400,
            'INVALID_FIRST_DUE_DATE',
            'First due date must be between today and one year from today',
          );
        await this.repo.setFirstDueDate(tx, circle.id, firstDueDate);
      }
      if (late.graceDays !== undefined || late.lateFeeMinor !== undefined) {
        const graceDays = late.graceDays ?? circle.graceDays;
        const lateFeeMinor = late.lateFeeMinor ?? circle.lateFeeMinor;
        assertLateFee(lateFeeMinor, circle.contributionMinor);
        // part of the signed terms: changing them asks everyone to sign again
        await this.repo.setLateRules(tx, circle.id, graceDays, lateFeeMinor);
      }
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /** Which of my payment methods this circle may see. */
  sharePayout(
    m: Membership,
    methodIds: string[],
    preferredId: string,
  ): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status === 'completed')
        throw conflict('CIRCLE_COMPLETED', 'This circle has finished');
      const running = circle.status === 'active';
      const added = await this.payouts.share(
        tx,
        circle.id,
        m.userId,
        methodIds,
        preferredId,
        running,
      );
      if (running && added.length > 0) {
        // Everyone who may pay this member hears about it at once.
        const members = await this.repo.members(tx, circle.id);
        await this.notifications.notify(
          tx,
          members
            .filter((x) => x.userId !== m.userId)
            .map((x) => ({
              userId: x.userId,
              kind: 'payout_details_changed' as const,
              circleId: circle.id,
              payload: { userId: m.userId, added },
            })),
        );
      }
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /**
   * Who I pay this cycle and their details. Direct mode: the turn's
   * recipient. Via organizer: members pay the organizer, and the organizer
   * pays the recipient the verified pot. Each reveal is logged.
   */
  async payTo(m: Membership): Promise<PayTo> {
    const { circle, members, current, statuses } = await this.load(
      this.pool,
      m.circleId,
    );
    if (!current)
      throw conflict('NO_OPEN_CYCLE', 'There is no open cycle to pay');
    const organizer = members.find((x) => x.role === 'organizer');
    const recipient = members.find((x) => x.userId === current.payoutUserId);
    const partner = current.payoutPartnerUserId
      ? members.find((x) => x.userId === current.payoutPartnerUserId)
      : undefined;
    const me = members.find((x) => x.userId === m.userId);
    if (!organizer || !recipient || !me) throw circleNotFound();

    const unit = circle.contributionMinor;
    // one unit for each slot I hold, or half a unit for a shared slot
    let amount: Total = me.halfPartnerId
      ? { count: 1, unitMinor: unit / 2, totalMinor: unit / 2, entryIds: [] }
      : {
          count: me.slots,
          unitMinor: unit,
          totalMinor: unit * me.slots,
          entryIds: [],
        };
    const t = await this.repo.cycleTotals(this.pool, current.id);
    const verified: Total = {
      count: t.verifiedCount,
      unitMinor: t.unitMinor,
      totalMinor: t.verifiedTotalMinor,
      entryIds: t.verifiedIds,
    };
    const feesInPot: Total | null =
      t.lateFeesVerified.count > 0
        ? { ...t.lateFeesVerified, unitMinor: t.lateFeeMinor }
        : null;
    const mine = statuses.find((x) => x.userId === m.userId);
    // paying after the grace period: the late fee on top
    let lateFee: Total | null =
      mine &&
      !mine.contributionId &&
      lateFeeApplies(circle, current.dueDate, localDate(this.clock.now()))
        ? {
            count: 1,
            unitMinor: circle.lateFeeMinor,
            totalMinor: circle.lateFeeMinor,
            entryIds: [],
          }
        : null;
    let payee = recipient;
    // a shared turn: the money goes half to each partner
    let second: typeof recipient | undefined;
    let myShareMinor: number | null = null;
    if (receives(current, m.userId)) {
      // my turn: nothing to pay; show what has been verified for us so far
      payee = me;
      amount = verified;
      lateFee = feesInPot;
      if (partner)
        myShareMinor = (verified.totalMinor + (feesInPot?.totalMinor ?? 0)) / 2;
    } else if (
      circle.collectionMode === 'via_organizer' &&
      m.userId !== organizer.userId
    ) {
      payee = organizer;
    } else {
      // direct to the recipient, or the organizer handing over the pot
      if (
        m.userId === organizer.userId &&
        circle.collectionMode === 'via_organizer'
      ) {
        amount = verified;
        lateFee = feesInPot;
      }
      if (partner) second = partner;
    }
    const half = (x: Total): Total => ({
      count: x.count,
      unitMinor: x.unitMinor / 2,
      totalMinor: x.totalMinor / 2,
      entryIds: x.entryIds,
    });
    if (second) {
      amount = half(amount);
      if (lateFee) lateFee = half(lateFee);
    }
    const youReceive = payee.userId === m.userId;
    const firstName = me.displayName.trim().split(/\s+/)[0] ?? '';
    const now = this.clock.now();
    const reveal = async (ownerId: string) => {
      const change = await this.payouts.recentChange(
        this.pool,
        circle.id,
        ownerId,
        now,
      );
      const methods = (
        await this.payouts.revealFor(
          this.pool,
          {
            circleId: circle.id,
            viewerId: m.userId,
            ownerId,
            cycleId: current.id,
          },
          change
            ? new Date(now.getTime() - PAYOUT_CHANGE_COOLING_HOURS * 3_600_000)
            : null,
        )
      ).map((x) => ({
        ...x,
        recentlyAdded:
          x.recentlyAdded === true &&
          change !== null &&
          change.added.includes(x.summary),
      }));
      return { change, methods };
    };
    const person = (x: typeof recipient) => ({
      id: x.userId,
      fullName: x.displayName,
      username: null,
      avatarUrl: avatarUrl(x.userId, x.avatarUpdatedAt),
    });
    const first = youReceive ? null : await reveal(payee.userId);
    const other = second ? await reveal(second.userId) : null;
    return {
      cycleNumber: current.number,
      dueDate: current.dueDate,
      collectionMode: circle.collectionMode,
      youReceive,
      payee: person(payee),
      amount,
      reference: `${circle.publicCode} C${current.number} ${firstName}`.slice(
        0,
        30,
      ),
      methods: first?.methods ?? [],
      recentChange: first?.change ?? null,
      alsoPay:
        second && other
          ? {
              payee: person(second),
              amount,
              methods: other.methods,
              recentChange: other.change,
            }
          : null,
      myShareMinor,
      lateFee,
    };
  }

  closeCycle(
    m: Membership,
    numberParam: string,
    acknowledgeUnpaid: number,
  ): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      const cycles = await this.repo.cycles(tx, circle.id);
      const current = cycles.find((c) => c.status === 'open');
      if (
        circle.status !== 'active' ||
        !current ||
        !/^\d+$/.test(numberParam) ||
        current.number !== Number(numberParam)
      ) {
        throw conflict('CYCLE_NOT_OPEN', 'This cycle is not open');
      }
      const totals = await this.repo.cycleTotals(tx, current.id);
      if (totals.awaitingCount > 0)
        throw conflict(
          'PENDING_VERIFICATIONS',
          'Verify or reject recorded payments first',
        );
      if (acknowledgeUnpaid !== totals.unpaidCount)
        throw new AppException(
          409,
          'UNPAID_NOT_ACKNOWLEDGED',
          'Acknowledge the unpaid members to close',
          { unpaidCount: totals.unpaidCount },
        );

      const verified = {
        count: totals.verifiedCount,
        unitMinor: totals.unitMinor,
        totalMinor: totals.verifiedTotalMinor,
        entryIds: totals.verifiedIds,
      };
      const lateFees: Total = {
        count: totals.lateFeesVerified.count,
        unitMinor: totals.lateFeeMinor,
        totalMinor: totals.lateFeesVerified.totalMinor,
        entryIds: totals.lateFeesVerified.entryIds,
      };
      const potMinor = verified.totalMinor + lateFees.totalMinor;
      await this.ledger.append(tx, {
        circleId: circle.id,
        cycleId: current.id,
        type: 'payout',
        subjectUserId: current.payoutUserId,
        actorUserId: m.userId,
        // the pot: verified payments plus the late fees charged on them
        amountMinor: potMinor || null,
        // a shared turn: the pot is split equally between the two partners
        payload: {
          verified,
          ...(lateFees.count > 0 ? { lateFees } : {}),
          ...(current.payoutPartnerUserId
            ? {
                split: [current.payoutUserId, current.payoutPartnerUserId].map(
                  (userId) => ({ userId, amountMinor: potMinor / 2 }),
                ),
              }
            : {}),
        },
      });
      await this.ledger.append(tx, {
        circleId: circle.id,
        cycleId: current.id,
        type: 'cycle_closed',
        actorUserId: m.userId,
        payload: {
          verified,
          unpaid: { count: totals.unpaidCount, userIds: totals.unpaidUserIds },
          acknowledgeUnpaid,
        },
      });
      const members = await this.repo.members(tx, circle.id);
      await this.notifications.notify(
        tx,
        members
          .filter((x) => x.userId !== m.userId)
          .map((x) => ({
            userId: x.userId,
            kind: receives(current, x.userId)
              ? ('payout_due_to_you' as const)
              : ('cycle_closed' as const),
            circleId: circle.id,
            payload: {
              cycleNumber: current.number,
              count: verified.count,
              unitMinor: verified.unitMinor,
              totalMinor: verified.totalMinor,
              lateFeesMinor: lateFees.totalMinor,
            },
          })),
      );
      await this.repo.closeCycle(tx, current.id, this.clock.now());
      await this.repo.cancelSwapsForCycle(tx, current.id, this.clock.now());
      await this.repo.completeIfNoOpenCycles(tx, circle.id);
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /** A member steps out of a circle that has not started. */
  leave(m: Membership): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (m.role === 'organizer')
        throw conflict('ORGANIZER_CANNOT_LEAVE', 'The organizer cannot leave');
      if (circle.status !== 'draft')
        throw conflict(
          'CIRCLE_ALREADY_STARTED',
          'Ask the organizer to remove you from a running circle',
        );
      await this.repo.removeFromDraft(
        tx,
        circle.id,
        m.userId,
        this.clock.now(),
      );
      await this.ledger.append(tx, {
        circleId: circle.id,
        type: 'member_removed',
        subjectUserId: m.userId,
        actorUserId: m.userId,
        payload: { via: 'left' },
      });
      const organizer = (await this.repo.members(tx, circle.id)).find(
        (x) => x.role === 'organizer',
      );
      if (organizer)
        await this.notifications.notify(tx, [
          {
            userId: organizer.userId,
            kind: 'member_removed',
            circleId: circle.id,
            payload: { userId: m.userId, via: 'left' },
          },
        ]);
    });
  }

  /**
   * Organizer calls off a circle that has not started. Nothing was paid, so
   * nothing is owed; everyone is taken out, pending invitations are
   * withdrawn and the circle disappears from every list. Its ledger stays,
   * closed by a `circle_cancelled` entry.
   */
  cancel(m: Membership): Promise<void> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (m.role !== 'organizer') throw forbiddenRole();
      if (circle.status !== 'draft')
        throw conflict(
          'CIRCLE_ALREADY_STARTED',
          'Only a circle that has not started can be cancelled',
        );
      const now = this.clock.now();
      const members = await this.repo.members(tx, circle.id);
      await this.ledger.append(tx, {
        circleId: circle.id,
        type: 'circle_cancelled',
        actorUserId: m.userId,
        payload: { members: members.map((x) => x.userId) },
      });
      for (const x of members)
        await this.repo.removeFromDraft(tx, circle.id, x.userId, now);
      await this.invitations.cancelPending(tx, circle.id, now);
      await this.repo.markCancelled(tx, circle.id);
      await this.notifications.notify(
        tx,
        members
          .filter((x) => x.userId !== m.userId)
          .map((x) => ({
            userId: x.userId,
            kind: 'circle_cancelled' as const,
            circleId: circle.id,
            payload: {},
          })),
      );
    });
  }

  /**
   * Organizer removes a member (FR-05). In a running circle this is only
   * possible before the member's own payout and while they have nothing
   * recorded for the open cycle; the change is recorded against that cycle
   * with a reason, and what they already paid in stays on the record.
   */
  removeMember(
    m: Membership,
    targetId: string,
    reason: string | undefined,
  ): Promise<CircleDetail> {
    const userId = targetId.toLowerCase();
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      const members = await this.repo.members(tx, circle.id);
      const target = members.find((x) => x.userId === userId);
      if (!target)
        throw new AppException(404, 'MEMBER_NOT_FOUND', 'Member not found');
      if (target.role === 'organizer')
        throw conflict('ORGANIZER_CANNOT_LEAVE', 'The organizer cannot leave');
      if (circle.status === 'completed')
        throw conflict('CIRCLE_COMPLETED', 'This circle has finished');

      const now = this.clock.now();
      const payload: Record<string, unknown> = { via: 'removed' };
      let cycleId: string | null = null;
      if (circle.status === 'draft') {
        await this.repo.removeFromDraft(tx, circle.id, userId, now);
      } else {
        if (!reason)
          throw new AppException(
            400,
            'REASON_REQUIRED',
            'Give a reason for removing a member from a running circle',
          );
        const cycles = await this.repo.cycles(tx, circle.id);
        const current = cycles.find((c) => c.status === 'open');
        if (!current) throw conflict('CYCLE_NOT_OPEN', 'No open cycle');
        if (target.halfPartnerId)
          throw conflict(
            'SHARED_SLOT',
            'A member who shares a slot cannot be removed from a running circle',
          );
        const turns = cycles.filter((c) => c.payoutUserId === userId);
        if (turns.length === 0 || turns.some((c) => c.status === 'closed'))
          throw conflict(
            'MEMBER_ALREADY_PAID_OUT',
            'This member already received the pot and must keep contributing',
          );
        if (members.length <= 2)
          throw conflict('NOT_ENOUGH_MEMBERS', 'At least 2 members are needed');
        if (current.payoutUserId === userId) {
          const t = await this.repo.cycleTotals(tx, current.id);
          if (t.verifiedCount + t.awaitingCount > 0)
            throw conflict(
              'CYCLE_HAS_PAYMENTS',
              'Members already paid this cycle to this member; close the cycle first',
            );
        }
        const status = await this.repo.memberStatus(tx, current.id, userId);
        if (status?.contributionId)
          throw conflict(
            'MEMBER_HAS_PAYMENT',
            'Verify or reject this member’s payment for the open cycle first',
          );
        const paidIn = await this.repo.verifiedByMember(tx, circle.id, userId);
        payload.fromCycle = current.number;
        payload.paidIn = {
          count: paidIn.count,
          unitMinor: paidIn.unitMinor,
          totalMinor: paidIn.totalMinor,
          entryIds: paidIn.entryIds,
        };
        cycleId = current.id;
        await this.repo.cancelSwapsOf(tx, circle.id, userId, now);
        await this.repo.removeFromActive(
          tx,
          circle.id,
          userId,
          current.number,
          now,
        );
      }
      await this.ledger.append(tx, {
        circleId: circle.id,
        cycleId,
        type: 'member_removed',
        subjectUserId: userId,
        actorUserId: m.userId,
        note: reason ?? null,
        payload,
      });
      await this.notifications.notify(tx, [
        {
          userId,
          kind: 'member_removed',
          circleId: circle.id,
          payload: { ...payload, reason: reason ?? null },
        },
      ]);
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /**
   * Organizer makes two members share one slot ("half seettu", CF-CE-03),
   * draft only. Each then pays half a contribution every cycle and on their
   * turn the pot is split equally. Both must hold exactly one slot now.
   */
  shareSlot(m: Membership, ids: string[]): Promise<CircleDetail> {
    const [a, b] = ids.map((x) => x.toLowerCase());
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      if (a === b)
        throw new AppException(
          400,
          'INVALID_PAIR',
          'Choose two different members',
        );
      if (!canShareSlots(circle.contributionMinor))
        throw new AppException(
          409,
          'AMOUNT_CANNOT_SPLIT',
          'This contribution cannot be split into equal halves',
        );
      const members = await this.repo.members(tx, circle.id);
      const pair = [a, b].map((id) => members.find((x) => x.userId === id));
      if (pair.some((x) => !x))
        throw new AppException(404, 'MEMBER_NOT_FOUND', 'Member not found');
      if (pair.some((x) => x!.halfPartnerId || x!.slots !== 1))
        throw conflict(
          'SHARED_SLOT',
          'Only members holding exactly one slot can share it',
        );
      await this.repo.pair(tx, circle.id, a, b);
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /** A shared slot becomes one whole slot each again; needs a free seat. */
  stopSharing(m: Membership, targetId: string): Promise<CircleDetail> {
    const userId = targetId.toLowerCase();
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      const members = await this.repo.members(tx, circle.id);
      const target = members.find((x) => x.userId === userId);
      if (!target)
        throw new AppException(404, 'MEMBER_NOT_FOUND', 'Member not found');
      if (!target.halfPartnerId)
        throw conflict('NOT_SHARED', 'This member does not share a slot');
      if (totalSlots(members) + 1 > circle.plannedCycles)
        throw new AppException(
          409,
          'NOT_ENOUGH_SEATS',
          'The circle does not have that many free turns',
          { seatsTotal: circle.plannedCycles, seatsTaken: totalSlots(members) },
        );
      await this.repo.unpair(tx, circle.id, userId);
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /**
   * Organizer sets how many slots a member holds (CF-CE-03), draft only.
   * The pot and what that member pays change, so the agreement terms change
   * and everyone signs again before the circle can start.
   */
  setSlots(
    m: Membership,
    targetId: string,
    slots: number,
  ): Promise<CircleDetail> {
    const userId = targetId.toLowerCase();
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      const members = await this.repo.members(tx, circle.id);
      const target = members.find((x) => x.userId === userId);
      if (!target)
        throw new AppException(404, 'MEMBER_NOT_FOUND', 'Member not found');
      if (target.halfPartnerId)
        throw conflict(
          'SHARED_SLOT',
          'This member shares a slot. Stop sharing it first',
        );
      const taken = totalSlots(members) - target.slots + slots;
      if (taken > circle.plannedCycles)
        throw new AppException(
          409,
          'NOT_ENOUGH_SEATS',
          'The circle does not have that many free turns',
          { seatsTotal: circle.plannedCycles, seatsTaken: totalSlots(members) },
        );
      if (slots !== target.slots)
        await this.repo.setSlots(tx, circle.id, userId, slots);
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /** A member signs the circle's current terms (draft circles only). */
  signAgreement(m: Membership, termsHash: string): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      if (circle.status !== 'draft')
        throw conflict('CIRCLE_ALREADY_STARTED', 'This circle has started');
      const members = await this.repo.members(tx, circle.id);
      const terms = agreementTerms(circle, members);
      const current = agreementHash(terms);
      if (termsHash !== current)
        throw new AppException(
          409,
          'AGREEMENT_CHANGED',
          'The circle terms changed. Read them again before signing',
          { termsHash: current },
        );
      const signatures = await this.repo.agreementSignatures(tx, circle.id);
      if (signatures.get(m.userId)?.termsHash !== current) {
        await this.ledger.append(tx, {
          circleId: circle.id,
          type: 'agreement_signed',
          subjectUserId: m.userId,
          actorUserId: m.userId,
          payload: { termsHash: current, terms },
        });
        const organizer = members.find((x) => x.role === 'organizer');
        const signedNow = new Set(
          [...signatures]
            .filter(([, sig]) => sig.termsHash === current)
            .map(([id]) => id),
        ).add(m.userId);
        if (
          organizer &&
          organizer.userId !== m.userId &&
          members.every((x) => signedNow.has(x.userId))
        )
          await this.notifications.notify(tx, [
            {
              userId: organizer.userId,
              kind: 'agreement_ready',
              circleId: circle.id,
              payload: { members: members.length },
            },
          ]);
      }
      return this.detail(tx, circle.id, m.userId);
    });
  }

  /**
   * The recipient confirms the pot of a closed cycle reached them. This
   * closes the loop that most "I never got it" disputes start from.
   */
  confirmPayout(m: Membership, numberParam: string): Promise<CircleDetail> {
    return withTransaction(this.pool, async (tx) => {
      const circle = await this.lock(tx, m.circleId);
      const cycle = /^\d+$/.test(numberParam)
        ? (await this.repo.cycles(tx, circle.id)).find(
            (c) => c.number === Number(numberParam),
          )
        : undefined;
      if (!cycle)
        throw new AppException(404, 'CYCLE_NOT_FOUND', 'Cycle not found');
      if (!receives(cycle, m.userId)) throw forbiddenRole();
      const payout = (await this.repo.payoutEntries(tx, circle.id)).get(
        cycle.id,
      );
      if (cycle.status !== 'closed' || !payout)
        throw conflict(
          'CYCLE_NOT_CLOSED',
          'This cycle has not been paid out yet',
        );
      if (payout.confirmedBy.has(m.userId))
        throw conflict(
          'PAYOUT_ALREADY_CONFIRMED',
          'You already confirmed this',
        );
      // each partner of a shared turn confirms their own half
      const mineMinor =
        payout.amountMinor !== null && cycle.payoutPartnerUserId
          ? payout.amountMinor / 2
          : payout.amountMinor;
      await this.ledger.append(tx, {
        circleId: circle.id,
        cycleId: cycle.id,
        type: 'payout_confirmed',
        subjectUserId: m.userId,
        actorUserId: m.userId,
        targetEntryId: payout.entryId,
        amountMinor: mineMinor,
      });
      const members = await this.repo.members(tx, circle.id);
      await this.notifications.notify(
        tx,
        members
          .filter((x) => x.role === 'organizer' && x.userId !== m.userId)
          .map((x) => ({
            userId: x.userId,
            kind: 'payout_confirmed' as const,
            circleId: circle.id,
            payload: {
              cycleNumber: cycle.number,
              userId: m.userId,
              totalMinor: mineMinor,
            },
          })),
      );
      return this.detail(tx, circle.id, m.userId);
    });
  }

  async ledgerEntries(
    m: Membership,
    scope: 'mine' | 'all' = 'mine',
  ): Promise<{ entries: LedgerEntry[] }> {
    if (scope === 'all' && m.role !== 'organizer') throw forbiddenRole();
    return {
      entries: await this.ledger.listEntries(
        this.pool,
        m.circleId,
        scope === 'mine' ? m.userId : undefined,
      ),
    };
  }

  async lock(tx: PoolClient, circleId: string): Promise<CircleRecord> {
    const circle = await this.repo.lock(tx, circleId);
    if (!circle) throw circleNotFound();
    return circle;
  }

  async detail(
    db: Db,
    circleId: string,
    userId: string,
  ): Promise<CircleDetail> {
    const loaded = await this.load(db, circleId);
    const { circle, members, cycles, current, statuses } = loaded;
    const totals = current
      ? await this.repo.cycleTotals(db, current.id)
      : undefined;
    const revealed = circle.lotteryRevealedAt !== null;
    const kinds = await this.payouts.kindsByMember(db, circleId);
    const me = members.find((x) => x.userId === userId);
    const isOrganizer = me?.role === 'organizer';
    const pending =
      circle.status === 'draft'
        ? await this.invitations.pendingForCircle(db, circleId)
        : [];
    const missing = members
      .filter((x) => !kinds.has(x.userId))
      .map((x) => x.userId);
    const terms = agreementTerms(circle, members);
    const termsHash = agreementHash(terms);
    const signatures = await this.repo.agreementSignatures(db, circleId);
    const signed = members
      .filter((x) => signatures.get(x.userId)?.termsHash === termsHash)
      .map((x) => x.userId);
    const unsigned = members
      .map((x) => x.userId)
      .filter((id) => !signed.includes(id));
    const mine = signatures.get(userId);
    const large = isLargeCircle(circle.contributionMinor, circle.plannedCycles);
    // fixed order: the early turns are only known when the organizer starts
    const needVerification = large
      ? members
          .filter(
            (x) =>
              x.kycTier < VERIFIED_TIER &&
              (circle.turnRule === 'lottery' || x.role === 'organizer'),
          )
          .map((x) => x.userId)
      : [];
    const payouts = await this.repo.payoutEntries(db, circleId);
    const defaults = await this.repo.liveDefaults(db, circleId);
    // open swap requests: only the two members and the organizer see one
    const swaps = (await this.repo.openSwaps(db, circleId)).filter(
      (x) => isOrganizer || x.requestedBy === userId || x.toUserId === userId,
    );
    return {
      ...this.toSummary(loaded, userId),
      myPayout: await this.payouts.mySharedSummaries(db, circleId, userId),
      setup: {
        seatsTotal: circle.plannedCycles,
        seatsTaken: totalSlots(members),
        pendingInvitations: pending.length,
        membersMissingPayout: missing,
        membersMissingAgreement: circle.status === 'draft' ? unsigned : [],
        membersNeedingVerification:
          circle.status === 'draft' ? needVerification : [],
        canStart:
          circle.status === 'draft' &&
          members.length >= 2 &&
          missing.length === 0 &&
          unsigned.length === 0 &&
          needVerification.length === 0,
      },
      agreement: {
        terms,
        termsHash,
        signedUserIds: signed,
        signedByMe: mine?.termsHash === termsHash,
        mySignedAt: mine ? mine.signedAt.toISOString() : null,
      },
      largeCircle: large,
      invitations: isOrganizer
        ? pending.map((p) => ({
            id: p.invitation_id,
            invitedAt: p.created_at.toISOString(),
            person: {
              id: p.id,
              fullName: p.name,
              username: p.username,
              avatarUrl: avatarUrl(p.id, p.avatar_updated_at),
            },
          }))
        : [],
      members: members.map((x) => ({
        userId: x.userId,
        displayName: x.displayName,
        avatarUrl: avatarUrl(x.userId, x.avatarUpdatedAt),
        payout: {
          ready: kinds.has(x.userId),
          kinds: kinds.get(x.userId) ?? [],
        },
        role: x.role,
        payoutPosition: x.payoutPosition,
        slots: x.slots,
        halfPartnerId: x.halfPartnerId,
        turns: turnsOf(cycles, x.userId),
        defaults: defaults
          .filter((d) => d.userId === x.userId)
          .map(({ entryId, cycleNumber, amountMinor }) => ({
            entryId,
            cycleNumber,
            amountMinor,
          })),
        isYou: x.userId === userId,
        joinedCycle: x.joinedCycle,
        kycTier: x.kycTier,
      })),
      cycles: cycles.map((c) => ({
        number: c.number,
        dueDate: c.dueDate,
        status: c.status,
        recipientUserId: c.payoutUserId,
        recipientPartnerUserId: c.payoutPartnerUserId,
        closedAt: iso(c.closedAt),
        payoutConfirmedAt: iso(confirmedByAll(c, payouts.get(c.id))),
        payoutConfirmedBy: [...(payouts.get(c.id)?.confirmedBy.keys() ?? [])],
      })),
      swaps: swaps.map((x) => ({
        id: x.id,
        requestedBy: x.requestedBy,
        fromCycle: x.fromCycle,
        toUserId: x.toUserId,
        toCycle: x.toCycle,
        status: x.status as 'requested' | 'accepted',
        createdAt: x.createdAt.toISOString(),
      })),
      lottery: {
        commitment: circle.lotteryCommitment,
        seed: revealed ? circle.lotterySeed : null,
        committedAt: iso(circle.lotteryCommittedAt),
        revealedAt: iso(circle.lotteryRevealedAt),
      },
      current:
        current && totals
          ? {
              number: current.number,
              dueDate: current.dueDate,
              members: statuses.map((s) => ({
                userId: s.userId,
                displayName: s.displayName,
                status: s.status,
                contributionEntryId: s.contributionId,
                reference: s.reference,
                method: s.method,
                recordedAt: iso(s.recordedAt),
                verifiedAt: iso(s.verifiedAt),
                dueMinor: s.dueMinor,
                lateFeeMinor: s.lateFeeMinor,
                lateFeeEntryId: s.lateFeeEntryId,
              })),
              totals: {
                verified: {
                  count: totals.verifiedCount,
                  unitMinor: totals.unitMinor,
                  totalMinor: totals.verifiedTotalMinor,
                  entryIds: totals.verifiedIds,
                },
                awaiting: {
                  count: totals.awaitingCount,
                  unitMinor: totals.unitMinor,
                  totalMinor: totals.awaitingTotalMinor,
                  entryIds: totals.awaitingIds,
                },
                unpaid: {
                  count: totals.unpaidCount,
                  userIds: totals.unpaidUserIds,
                },
                membersDue: totals.membersDue,
                sharesDue: totals.sharesDue,
                expectedMinor: totals.expectedMinor,
                lateFees: {
                  verified: {
                    ...totals.lateFeesVerified,
                    unitMinor: totals.lateFeeMinor,
                  },
                  awaiting: {
                    ...totals.lateFeesAwaiting,
                    unitMinor: totals.lateFeeMinor,
                  },
                },
              },
            }
          : null,
    };
  }

  private async load(db: Db, circleId: string): Promise<Loaded> {
    const circle = await this.repo.get(db, circleId);
    if (!circle) throw circleNotFound();
    const members = await this.repo.members(db, circleId);
    const cycles = await this.repo.cycles(db, circleId);
    const current =
      circle.status === 'active'
        ? cycles.find((c) => c.status === 'open')
        : undefined;
    const statuses = current
      ? await this.repo.memberStatuses(db, current.id)
      : [];
    return { circle, members, cycles, current, statuses };
  }

  private toSummary(l: Loaded, userId: string): CircleSummary {
    const { circle, members, cycles, current, statuses } = l;
    const me = members.find((x) => x.userId === userId);
    if (!me) throw circleNotFound();
    const mine = statuses.find((s) => s.userId === userId);
    const recipient = current?.payoutUserId
      ? members.find((x) => x.userId === current.payoutUserId)
      : undefined;
    const partner = current?.payoutPartnerUserId
      ? members.find((x) => x.userId === current.payoutPartnerUserId)
      : undefined;
    return {
      id: circle.id,
      name: circle.name,
      publicCode: circle.publicCode,
      joinCode: circle.joinCode,
      role: me.role,
      status: circle.status,
      collectionMode: circle.collectionMode,
      contributionMinor: circle.contributionMinor,
      interval: circle.interval,
      intervalDays: circle.intervalDays,
      graceDays: circle.graceDays,
      lateFeeMinor: circle.lateFeeMinor,
      turnRule: circle.turnRule,
      plannedCycles: circle.plannedCycles,
      memberCount: members.length,
      firstDueDate: circle.firstDueDate,
      myTurn: me.payoutPosition,
      myTurns: turnsOf(cycles, userId),
      mySlots: me.slots,
      currentCycle: current
        ? {
            number: current.number,
            dueDate: current.dueDate,
            myStatus: mine?.status ?? null,
            myDueMinor: mine?.dueMinor ?? 0,
            graceUntil: addDays(current.dueDate, circle.graceDays),
            myLateFeeMinor: !mine
              ? 0
              : (mine.lateFeeMinor ??
                (!mine.contributionId &&
                lateFeeApplies(
                  circle,
                  current.dueDate,
                  localDate(this.clock.now()),
                )
                  ? circle.lateFeeMinor
                  : 0)),
            myContribution: mine?.contributionId
              ? {
                  entryId: mine.contributionId,
                  reference: mine.reference,
                  method: mine.method,
                  recordedAt: iso(mine.recordedAt),
                  verifiedAt: iso(mine.verifiedAt),
                }
              : null,
            recipient: recipient
              ? {
                  userId: recipient.userId,
                  displayName: recipient.displayName,
                  isYou: recipient.userId === userId,
                }
              : null,
            recipientPartner: partner
              ? {
                  userId: partner.userId,
                  displayName: partner.displayName,
                  isYou: partner.userId === userId,
                }
              : null,
          }
        : null,
    };
  }
}

/** A payment made on [day] owes the late fee: the grace period has passed. */
export function lateFeeApplies(
  circle: { graceDays: number; lateFeeMinor: number },
  dueDate: string,
  day: string,
): boolean {
  return circle.lateFeeMinor > 0 && day > addDays(dueDate, circle.graceDays);
}

/** Whole rupees and at most one contribution (CF-CE-04). */
function assertLateFee(feeMinor: number, unitMinor: number): void {
  if (feeMinor % 100 !== 0 || feeMinor > unitMinor)
    throw new AppException(
      400,
      'INVALID_LATE_FEE',
      'A late fee is whole rupees and at most one contribution',
    );
}

/** When every recipient of the cycle has confirmed (both partners if shared). */
function confirmedByAll(
  c: CycleRecord,
  payout:
    { confirmedAt: Date | null; confirmedBy: Map<string, Date> } | undefined,
): Date | null {
  if (!payout) return null;
  if (!c.payoutPartnerUserId) return payout.confirmedAt;
  const a = payout.confirmedBy.get(c.payoutUserId ?? '');
  const b = payout.confirmedBy.get(c.payoutPartnerUserId);
  return a && b ? (a > b ? a : b) : null;
}

/** True when [userId] receives this turn (alone or as a partner). */
function isRecipient(
  t: { userId: string | null; partnerId: string | null },
  userId: string,
): boolean {
  return t.userId === userId || t.partnerId === userId;
}

/** Cycle numbers a member receives, one per slot. */
function turnsOf(cycles: CycleRecord[], userId: string): number[] {
  return cycles.filter((c) => receives(c, userId)).map((c) => c.number);
}

/** The member receives this cycle's pot, alone or as one of two partners. */
function receives(c: CycleRecord, userId: string): boolean {
  return isRecipient(
    { userId: c.payoutUserId, partnerId: c.payoutPartnerUserId },
    userId,
  );
}
