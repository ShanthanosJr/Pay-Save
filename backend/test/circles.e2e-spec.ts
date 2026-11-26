import { ageForNic, signAgreement, listenOnLoopback, api } from './support/app';
import { createHash, randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import type request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { configureApp } from './../src/app.setup';
import type {
  CircleDetail,
  CircleSummary,
} from './../src/circles/circles.types';
import {
  addDays,
  dueDateFor,
  localDate,
} from './../src/circles/domain/schedule';
import { CLOCK, Clock } from './../src/common/clock/clock';
import type { LedgerEntry } from './../src/ledger/ledger.types';
import { OTP_SENDER, OtpPurpose, OtpSender } from './../src/otp/otp-sender';
import { createTestDatabase, TestDatabase } from './support/test-db';

class RecordingSender implements OtpSender {
  sent: { purpose: OtpPurpose; target: string; code: string }[] = [];
  send(m: { purpose: OtpPurpose; target: string; code: string }) {
    this.sent.push(m);
    return Promise.resolve();
  }
  last(purpose: OtpPurpose): string {
    const m = [...this.sent].reverse().find((s) => s.purpose === purpose);
    if (!m) throw new Error(`no ${purpose} otp sent`);
    return m.code;
  }
}

class TestClock implements Clock {
  now(): Date {
    return new Date();
  }
}

interface User {
  id: string;
  name: string;
  token: string;
}

interface QueueItem {
  entryId: string;
  reference: string;
  cycleNumber: number;
  subjectUserId: string;
  subjectName: string;
  amountMinor: number;
  method: string;
  provider: string | null;
  receiptReference: string | null;
  recordedAt: string;
  actorName: string;
}

interface ErrorBody {
  statusCode: number;
  code: string;
  message: string;
}

const UNIT = 500_000;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const HEX64 = /^[0-9a-f]{64}$/;

describe('Circles & ledger (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let pool: Pool;
  let sender: RecordingSender;
  const savedUrl = process.env.DATABASE_URL;
  const http = () => api(app);
  const today = localDate(new Date());
  const firstDue = addDays(today, 20);

  const authOf = (u: User) => ({ Authorization: `Bearer ${u.token}` });
  const as = (u: User) => {
    const auth = { Authorization: `Bearer ${u.token}` };
    return {
      get: (p: string) => http().get(p).set(auth),
      post: (p: string, body: object = {}) =>
        http().post(p).set(auth).send(body),
      put: (p: string, body: object = {}) => http().put(p).set(auth).send(body),
      delete: (p: string) => http().delete(p).set(auth),
      patch: (p: string, body: object = {}) =>
        http().patch(p).set(auth).send(body),
    };
  };

  async function expectError(
    res: Promise<request.Response> | request.Test,
    status: number,
    code: string,
  ): Promise<void> {
    const r = await res;
    expect({ status: r.status, code: (r.body as ErrorBody).code }).toEqual({
      status,
      code,
    });
  }

  let seq = 0;
  async function registerUser(name: string): Promise<User> {
    seq += 1;
    const n = String(seq).padStart(4, '0');
    const phone = `07710${n}0`;
    await http().post('/auth/otp/request').send({ phone }).expect(200);
    const verify = await http()
      .post('/auth/otp/verify')
      .send({ phone, code: sender.last('phone_register') })
      .expect(200);
    const res = await http()
      .post('/auth/register')
      .send({
        fullName: name,
        age: ageForNic(`85100${n}V`),
        nic: `85100${n}V`,
        phone,
        email: `user${n}@circles.e2e.test`,
        password: 'Passw0rdTest',
        phoneVerificationToken: (
          verify.body as { phoneVerificationToken: string }
        ).phoneVerificationToken,
      })
      .expect(201);
    const body = res.body as { accessToken: string; user: { id: string } };
    return { id: body.user.id, name, token: body.accessToken };
  }

  const createBody = (over: Record<string, unknown> = {}) => ({
    name: 'Friends Seettu',
    contributionMinor: UNIT,
    interval: 'monthly',
    turnRule: 'fixed',
    plannedCycles: 3,
    firstDueDate: firstDue,
    ...over,
  });

  async function createCircle(
    u: User,
    over: Record<string, unknown> = {},
  ): Promise<CircleDetail> {
    const res = await as(u).post('/circles', createBody(over)).expect(201);
    return res.body as CircleDetail;
  }

  async function detail(u: User, id: string): Promise<CircleDetail> {
    return (await as(u).get(`/circles/${id}`).expect(200)).body as CircleDetail;
  }

  function record(
    u: User,
    circleId: string,
    over: Record<string, unknown> = {},
  ): request.Test {
    return as(u).post(`/circles/${circleId}/contributions`, {
      cycleNumber: 1,
      method: 'bank_transfer',
      clientEntryId: randomUUID(),
      ...over,
    });
  }

  let org: User;
  let m1: User;
  let m2: User;
  let outsider: User;

  beforeAll(async () => {
    db = await createTestDatabase(savedUrl as string);
    process.env.DATABASE_URL = db.url;
    pool = new Pool({ connectionString: db.url });
    sender = new RecordingSender();
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(OTP_SENDER)
      .useValue(sender)
      .overrideProvider(CLOCK)
      .useValue(new TestClock())
      .compile();
    app = moduleRef.createNestApplication<INestApplication<App>>();
    configureApp(app);
    await listenOnLoopback(app);
    org = await registerUser('Kamala Silva');
    m1 = await registerUser('Nimal Perera');
    m2 = await registerUser('Sunil Fernando');
    outsider = await registerUser('Ruwan Outsider');
    // Only the organizer's pals may join, and everyone needs a way to be paid.
    for (const u of [m1, m2])
      await pool.query(
        `INSERT INTO pals (user_low, user_high)
         VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid))`,
        [org.id, u.id],
      );
    for (const u of [org, m1, m2, outsider])
      await http()
        .post('/users/me/payout-methods')
        .set({ Authorization: `Bearer ${u.token}` })
        .send({ kind: 'cash' })
        .expect(201);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    process.env.DATABASE_URL = savedUrl;
    await db?.drop();
  });

  describe('fixed-order circle lifecycle', () => {
    let circle: CircleDetail;
    let m1Entry: LedgerEntry;
    let m2Entry: LedgerEntry;

    it('requires authentication', async () => {
      await expectError(http().get('/circles'), 401, 'UNAUTHORIZED');
    });

    it('validates the create body', async () => {
      const bad: Record<string, unknown>[] = [
        { name: 'A' },
        { name: 'x'.repeat(61) },
        { contributionMinor: 99 },
        { contributionMinor: 100_000_001 },
        { contributionMinor: 1000.5 },
        { contributionMinor: '500000' },
        { interval: 'yearly' },
        { turnRule: 'auction' },
        { plannedCycles: 1 },
        { plannedCycles: 61 },
        { firstDueDate: '30/10/2026' },
        { extra: true },
      ];
      for (const over of bad) {
        const res = await as(org).post('/circles', createBody(over));
        expect([over, res.status]).toEqual([over, 400]);
      }
      for (const firstDueDate of [
        addDays(today, -1),
        addDays(today, 366),
        '2026-02-30',
      ]) {
        await expectError(
          as(org).post('/circles', createBody({ firstDueDate })),
          400,
          'INVALID_FIRST_DUE_DATE',
        );
      }
    });

    it('creates a draft circle with the creator as organizer', async () => {
      circle = await createCircle(org);
      expect(circle).toMatchObject({
        name: 'Friends Seettu',
        role: 'organizer',
        status: 'draft',
        contributionMinor: UNIT,
        interval: 'monthly',
        turnRule: 'fixed',
        plannedCycles: 3,
        memberCount: 1,
        firstDueDate: firstDue,
        myTurn: null,
        currentCycle: null,
        current: null,
        cycles: [],
        lottery: {
          commitment: null,
          seed: null,
          committedAt: null,
          revealedAt: null,
        },
        members: [
          {
            userId: org.id,
            displayName: 'Kamala Silva',
            role: 'organizer',
            payoutPosition: null,
            isYou: true,
            joinedCycle: 1,
          },
        ],
      });
      expect(circle.publicCode).toMatch(/^RC-\d{3,}$/);
      expect(circle.joinCode).toMatch(/^[ABCDEFGHJKMNPQRSTUVWXYZ23456789]{8}$/);
      const ledger = (
        await as(org).get(`/circles/${circle.id}/ledger?scope=all`).expect(200)
      ).body as { entries: LedgerEntry[] };
      expect(ledger.entries).toHaveLength(1);
      expect(ledger.entries[0]).toMatchObject({
        type: 'member_added',
        subjectUserId: org.id,
        actorUserId: org.id,
        status: null,
      });
    });

    it('joins by code (case/dash-insensitive) and enforces join rules', async () => {
      const code = circle.joinCode as string;
      const messy = ` ${code.slice(0, 4).toLowerCase()}-${code.slice(4)} `;
      const joined = (
        await as(m1).post('/circles/join', { code: messy }).expect(200)
      ).body as CircleDetail;
      expect(joined).toMatchObject({
        id: circle.id,
        role: 'member',
        memberCount: 2,
      });
      expect(joined.members.find((x) => x.isYou)?.userId).toBe(m1.id);

      await expectError(
        as(m1).post('/circles/join', { code }),
        409,
        'ALREADY_MEMBER',
      );
      await expectError(
        as(m2).post('/circles/join', { code: 'ZZZ' }),
        404,
        'INVALID_JOIN_CODE',
      );
      await expectError(
        as(m2).post('/circles/join', {
          code: code === 'AAAAAAAA' ? 'BBBBBBBB' : 'AAAAAAAA',
        }),
        404,
        'INVALID_JOIN_CODE',
      );
      await expectError(
        as(outsider).post('/circles/join', { code }),
        403,
        'NOT_A_PAL',
      );
      await as(m2).post('/circles/join', { code }).expect(200);
      await expectError(
        as(outsider).post('/circles/join', { code }),
        409,
        'CIRCLE_FULL',
      );
    });

    it('hides the circle from non-members and checks roles', async () => {
      await expectError(
        as(outsider).get(`/circles/${circle.id}`),
        404,
        'CIRCLE_NOT_FOUND',
      );
      await expectError(
        as(outsider).get(`/circles/${randomUUID()}`),
        404,
        'CIRCLE_NOT_FOUND',
      );
      await expectError(
        as(org).get('/circles/not-a-uuid'),
        404,
        'CIRCLE_NOT_FOUND',
      );
      await expectError(
        as(outsider).post(`/circles/${circle.id}/start`, {}),
        404,
        'CIRCLE_NOT_FOUND',
      );
      await expectError(
        as(m1).post(`/circles/${circle.id}/start`, {
          order: [m1.id, org.id, m2.id],
        }),
        403,
        'FORBIDDEN_ROLE',
      );
      await expectError(record(m1, circle.id), 409, 'CIRCLE_NOT_ACTIVE');
    });

    it('rejects an invalid turn order', async () => {
      for (const order of [
        undefined,
        [m1.id, org.id],
        [m1.id, org.id, org.id],
        [m1.id, org.id, outsider.id],
        [m1.id, org.id, m2.id, outsider.id],
        ['nope', org.id, m2.id],
      ]) {
        await expectError(
          as(org).post(`/circles/${circle.id}/start`, order ? { order } : {}),
          400,
          'INVALID_TURN_ORDER',
        );
      }
    });

    it('starts with an explicit order and schedules every cycle', async () => {
      const order = [org.id.toUpperCase(), m1.id, m2.id];
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      circle = (
        await as(org).post(`/circles/${circle.id}/start`, { order }).expect(200)
      ).body as CircleDetail;
      expect(circle.status).toBe('active');
      expect(circle.plannedCycles).toBe(3);
      expect(circle.myTurn).toBe(1);
      expect(circle.members.map((x) => [x.userId, x.payoutPosition])).toEqual([
        [org.id, 1],
        [m1.id, 2],
        [m2.id, 3],
      ]);
      expect(circle.cycles).toEqual(
        [org.id, m1.id, m2.id].map((id, i) => ({
          number: i + 1,
          dueDate: dueDateFor(firstDue, 'monthly', i + 1),
          status: 'open',
          recipientUserId: id,
          recipientPartnerUserId: null,
          closedAt: null,
          payoutConfirmedAt: null,
          payoutConfirmedBy: [],
        })),
      );
      expect(circle.currentCycle).toEqual({
        number: 1,
        dueDate: firstDue,
        // the receiver of a cycle owes nothing in it
        myStatus: null,
        myDueMinor: 0,
        graceUntil: firstDue,
        myLateFeeMinor: 0,
        myContribution: null,
        recipient: { userId: org.id, displayName: 'Kamala Silva', isYou: true },
        recipientPartner: null,
      });
      expect(circle.current?.members.map((x) => [x.userId, x.status])).toEqual([
        [m1.id, 'due'],
        [m2.id, 'due'],
      ]);
      expect(circle.current?.totals).toEqual({
        verified: { count: 0, unitMinor: UNIT, totalMinor: 0, entryIds: [] },
        awaiting: { count: 0, unitMinor: UNIT, totalMinor: 0, entryIds: [] },
        unpaid: {
          count: 2,
          userIds: [m1.id, m2.id].sort(),
        },
        membersDue: 2,
        sharesDue: 2,
        expectedMinor: 2 * UNIT,
        lateFees: {
          verified: { count: 0, unitMinor: 0, totalMinor: 0, entryIds: [] },
          awaiting: { count: 0, unitMinor: 0, totalMinor: 0, entryIds: [] },
        },
      });
      await expectError(
        as(org).post(`/circles/${circle.id}/start`, { order }),
        409,
        'CIRCLE_ALREADY_STARTED',
      );
      const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM ledger_entries WHERE circle_id = $1 AND entry_type = 'turn_order_set'`,
        [circle.id],
      );
      expect(rows).toEqual([
        {
          payload: {
            rule: 'fixed',
            order: [org.id, m1.id, m2.id],
            termsHash: circle.agreement.termsHash,
          },
        },
      ]);
    });

    it('records a contribution idempotently', async () => {
      const clientEntryId = randomUUID();
      const body = {
        cycleNumber: 1,
        method: 'bank_transfer',
        provider: 'BOC',
        receiptReference: 'TX-778812',
        clientEntryId,
        deviceCreatedAt: new Date().toISOString(),
      };
      const first = await as(m1)
        .post(`/circles/${circle.id}/contributions`, body)
        .expect(201);
      m1Entry = (first.body as { entry: LedgerEntry }).entry;
      expect(m1Entry).toMatchObject({
        type: 'contribution_recorded',
        cycleNumber: 1,
        subjectUserId: m1.id,
        subjectName: 'Nimal Perera',
        actorUserId: m1.id,
        actorName: 'Nimal Perera',
        amountMinor: UNIT,
        method: 'bank_transfer',
        provider: 'BOC',
        receiptReference: 'TX-778812',
        targetEntryId: null,
        note: null,
        status: 'recorded',
      });
      expect(m1Entry.reference).toMatch(/^PS-\d{4,}$/);
      expect(m1Entry.hash).toMatch(HEX64);
      expect(m1Entry.prevHash).toMatch(HEX64);
      expect(Object.keys(m1Entry).sort()).toEqual(
        [
          'id',
          'seq',
          'type',
          'reference',
          'cycleNumber',
          'subjectUserId',
          'subjectName',
          'actorUserId',
          'actorName',
          'amountMinor',
          'method',
          'provider',
          'receiptReference',
          'targetEntryId',
          'note',
          'createdAt',
          'prevHash',
          'hash',
          'status',
        ].sort(),
      );

      const replay = await as(m1)
        .post(`/circles/${circle.id}/contributions`, body)
        .expect(200);
      expect((replay.body as { entry: LedgerEntry }).entry).toEqual(m1Entry);

      await expectError(record(m1, circle.id), 409, 'ALREADY_RECORDED');
      // the organizer receives this cycle: nothing to pay, by them or for them
      await expectError(record(org, circle.id), 409, 'OWN_TURN');
      await expectError(
        record(m1, circle.id, { subjectUserId: m2.id }),
        403,
        'FORBIDDEN_ROLE',
      );
      for (const over of [
        { clientEntryId: '6ba7b810-9dad-11d1-80b4-00c04fd430c8' },
        { clientEntryId: 'not-a-uuid' },
        { method: 'paypal' },
        { cycleNumber: 0 },
        { provider: 'x'.repeat(41) },
        { receiptReference: 'x'.repeat(65) },
        { amountMinor: 1 },
      ]) {
        const res = await record(m2, circle.id, over);
        expect([over, res.status]).toEqual([over, 400]);
      }
      await expectError(
        record(m2, circle.id, { cycleNumber: 9 }),
        409,
        'CYCLE_NOT_OPEN',
      );
    });

    it('lets the organizer verify from the queue', async () => {
      await expectError(
        as(m1).get(`/circles/${circle.id}/verify-queue`),
        403,
        'FORBIDDEN_ROLE',
      );
      const queue = (
        await as(org).get(`/circles/${circle.id}/verify-queue`).expect(200)
      ).body as { items: QueueItem[] };
      expect(queue.items).toEqual([
        {
          entryId: m1Entry.id,
          reference: m1Entry.reference,
          cycleNumber: 1,
          subjectUserId: m1.id,
          subjectName: 'Nimal Perera',
          amountMinor: UNIT,
          method: 'bank_transfer',
          provider: 'BOC',
          receiptReference: 'TX-778812',
          recordedAt: m1Entry.createdAt,
          actorName: 'Nimal Perera',
          lateFeeMinor: null,
          lateFeeEntryId: null,
        },
      ]);

      await expectError(
        as(m1).post(`/circles/${circle.id}/contributions/${m1Entry.id}/verify`),
        403,
        'FORBIDDEN_ROLE',
      );
      const verified = (
        await as(org)
          .post(`/circles/${circle.id}/contributions/${m1Entry.id}/verify`)
          .expect(201)
      ).body as { entry: LedgerEntry };
      expect(verified.entry).toMatchObject({
        type: 'contribution_verified',
        targetEntryId: m1Entry.id,
        subjectUserId: m1.id,
        actorUserId: org.id,
        cycleNumber: 1,
        amountMinor: null,
        status: null,
      });
      await expectError(
        as(org).post(
          `/circles/${circle.id}/contributions/${m1Entry.id}/verify`,
        ),
        409,
        'ALREADY_VERIFIED',
      );
      await expectError(
        as(org).post(
          `/circles/${circle.id}/contributions/${m1Entry.id}/reject`,
          {
            reason: 'Not received',
          },
        ),
        409,
        'ALREADY_VERIFIED',
      );
      await expectError(
        as(org).post(
          `/circles/${circle.id}/contributions/${randomUUID()}/verify`,
        ),
        404,
        'ENTRY_NOT_FOUND',
      );
      await expectError(
        as(org).post(
          `/circles/${circle.id}/contributions/${verified.entry.id}/verify`,
        ),
        404,
        'ENTRY_NOT_FOUND',
      );

      const d = await detail(org, circle.id);
      expect(d.current?.members.find((x) => x.userId === m1.id)).toMatchObject({
        status: 'verified',
        contributionEntryId: m1Entry.id,
        reference: m1Entry.reference,
        method: 'bank_transfer',
        recordedAt: m1Entry.createdAt,
        verifiedAt: verified.entry.createdAt,
      });
      expect(d.current?.totals.verified).toEqual({
        count: 1,
        unitMinor: UNIT,
        totalMinor: UNIT,
        entryIds: [m1Entry.id],
      });
      expect(d.current?.totals.unpaid.count).toBe(1);

      const list = (await as(m1).get('/circles').expect(200)).body as {
        circles: CircleSummary[];
      };
      const mine = list.circles.find((c) => c.id === circle.id);
      expect(mine?.currentCycle).toMatchObject({
        myStatus: 'verified',
        myContribution: {
          entryId: m1Entry.id,
          reference: m1Entry.reference,
          method: 'bank_transfer',
          recordedAt: m1Entry.createdAt,
          verifiedAt: verified.entry.createdAt,
        },
        recipient: { userId: org.id, isYou: false },
      });
      expect(mine).not.toHaveProperty('members');
    });

    it('rejection returns the member to due so they can record again', async () => {
      m2Entry = (
        (await record(m2, circle.id, { method: 'lankaqr' }).expect(201))
          .body as { entry: LedgerEntry }
      ).entry;
      await as(org)
        .post(`/circles/${circle.id}/contributions/${m2Entry.id}/reject`, {
          reason: 'x',
        })
        .expect(400);
      const rejected = (
        await as(org)
          .post(`/circles/${circle.id}/contributions/${m2Entry.id}/reject`, {
            reason: 'Not received in account',
          })
          .expect(201)
      ).body as { entry: LedgerEntry };
      expect(rejected.entry).toMatchObject({
        type: 'correction',
        targetEntryId: m2Entry.id,
        subjectUserId: m2.id,
        amountMinor: -UNIT,
        note: 'Not received in account',
        status: null,
      });
      await expectError(
        as(org).post(
          `/circles/${circle.id}/contributions/${m2Entry.id}/reject`,
          {
            reason: 'again',
          },
        ),
        409,
        'ENTRY_CORRECTED',
      );
      await expectError(
        as(org).post(
          `/circles/${circle.id}/contributions/${m2Entry.id}/verify`,
        ),
        409,
        'ENTRY_CORRECTED',
      );

      let d = await detail(m2, circle.id);
      expect(d.currentCycle?.myStatus).toBe('due');
      expect(d.currentCycle?.myContribution).toBeNull();

      const again = (
        (await record(m2, circle.id, { method: 'cash' }).expect(201)).body as {
          entry: LedgerEntry;
        }
      ).entry;
      d = await detail(m2, circle.id);
      expect(d.currentCycle?.myStatus).toBe('recorded');
      expect(d.current?.totals.awaiting).toEqual({
        count: 1,
        unitMinor: UNIT,
        totalMinor: UNIT,
        entryIds: [again.id],
      });

      const mine = (
        await as(m2).get(`/circles/${circle.id}/ledger?scope=mine`).expect(200)
      ).body as { entries: LedgerEntry[] };
      expect(mine.entries.map((e) => [e.type, e.status])).toEqual([
        ['contribution_recorded', 'recorded'],
        ['correction', null],
        ['contribution_recorded', 'corrected'],
        ['agreement_signed', null],
        ['member_added', null],
      ]);
      m2Entry = again;
    });

    it('closes a cycle only when verified and acknowledged', async () => {
      const close = (u: User, n: number, acknowledgeUnpaid: number) =>
        as(u).post(`/circles/${circle.id}/cycles/${n}/close`, {
          acknowledgeUnpaid,
        });
      await expectError(close(m1, 1, 1), 403, 'FORBIDDEN_ROLE');
      await expectError(close(org, 1, 0), 409, 'PENDING_VERIFICATIONS');
      await as(org)
        .post(`/circles/${circle.id}/contributions/${m2Entry.id}/verify`)
        .expect(201);
      await expectError(close(org, 1, 1), 409, 'UNPAID_NOT_ACKNOWLEDGED');
      await expectError(close(org, 2, 0), 409, 'CYCLE_NOT_OPEN');
      await expectError(close(org, 9, 0), 409, 'CYCLE_NOT_OPEN');

      const before = await detail(org, circle.id);
      expect(before.current?.totals.verified.totalMinor).toBe(2 * UNIT);
      const after = (await close(org, 1, 0).expect(200)).body as CircleDetail;
      expect(after.cycles[0].status).toBe('closed');
      expect(after.cycles[0].closedAt).not.toBeNull();
      expect(after.status).toBe('active');
      expect(after.currentCycle).toMatchObject({
        number: 2,
        dueDate: dueDateFor(firstDue, 'monthly', 2),
        myStatus: 'due',
        recipient: { userId: m1.id, isYou: false },
      });
      await expectError(close(org, 1, 0), 409, 'CYCLE_NOT_OPEN');

      const all = (
        await as(org).get(`/circles/${circle.id}/ledger?scope=all`).expect(200)
      ).body as { entries: LedgerEntry[] };
      const seqs = all.entries.map((e) => e.seq);
      expect(seqs).toEqual([...seqs].sort((a, b) => b - a));
      expect(all.entries[0]).toMatchObject({
        type: 'cycle_closed',
        cycleNumber: 1,
      });
      expect(all.entries[1]).toMatchObject({
        type: 'payout',
        cycleNumber: 1,
        subjectUserId: org.id,
        amountMinor: before.current?.totals.verified.totalMinor,
      });
      await expectError(
        record(m1, circle.id, { cycleNumber: 1 }),
        409,
        'CYCLE_NOT_OPEN',
      );
    });

    it('lets the organizer record cash for a member, not members for others', async () => {
      const res = await record(org, circle.id, {
        cycleNumber: 2,
        method: 'cash',
        subjectUserId: m2.id,
      }).expect(201);
      expect((res.body as { entry: LedgerEntry }).entry).toMatchObject({
        subjectUserId: m2.id,
        actorUserId: org.id,
        actorName: 'Kamala Silva',
        method: 'cash',
        cycleNumber: 2,
      });
      await expectError(
        record(m2, circle.id, { cycleNumber: 2, subjectUserId: org.id }),
        403,
        'FORBIDDEN_ROLE',
      );
      await expectError(
        record(org, circle.id, {
          cycleNumber: 2,
          subjectUserId: outsider.id,
        }),
        404,
        'MEMBER_NOT_FOUND',
      );
    });

    it('scopes the ledger', async () => {
      const mine = (
        await as(m1).get(`/circles/${circle.id}/ledger?scope=mine`).expect(200)
      ).body as { entries: LedgerEntry[] };
      expect(mine.entries.length).toBeGreaterThan(0);
      const ids = new Set(
        mine.entries.filter((e) => e.subjectUserId === m1.id).map((e) => e.id),
      );
      for (const e of mine.entries) {
        expect(
          e.subjectUserId === m1.id || ids.has(e.targetEntryId ?? ''),
        ).toBe(true);
      }
      expect(mine.entries.map((e) => e.type)).toContain(
        'contribution_verified',
      );
      const defaultScope = (
        await as(m1).get(`/circles/${circle.id}/ledger`).expect(200)
      ).body as { entries: LedgerEntry[] };
      expect(defaultScope).toEqual(mine);
      await expectError(
        as(m1).get(`/circles/${circle.id}/ledger?scope=all`),
        403,
        'FORBIDDEN_ROLE',
      );
      await as(m1).get(`/circles/${circle.id}/ledger?scope=other`).expect(400);
      await expectError(
        as(outsider).get(`/circles/${circle.id}/ledger`),
        404,
        'CIRCLE_NOT_FOUND',
      );
    });

    it('the ledger is append-only and hash-chained', async () => {
      await expect(
        pool.query(
          `UPDATE ledger_entries SET note = 'tampered' WHERE circle_id = $1`,
          [circle.id],
        ),
      ).rejects.toThrow(/append-only/);
      await expect(
        pool.query(`DELETE FROM ledger_entries WHERE circle_id = $1`, [
          circle.id,
        ]),
      ).rejects.toThrow(/append-only/);

      const { rows } = await pool.query<Record<string, string | null>>(
        `SELECT id::text, circle_id::text, cycle_id::text, subject_user_id::text,
                actor_user_id::text, entry_type::text, amount_minor::text, method::text,
                reference, target_entry_id::text,
                to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS ts,
                payload::text AS payload, method_provider, receipt_reference, prev_hash, hash
         FROM ledger_entries WHERE circle_id = $1 ORDER BY seq`,
        [circle.id],
      );
      expect(rows.length).toBeGreaterThan(8);
      let prev = '0'.repeat(64);
      for (const r of rows) {
        expect(r.prev_hash).toBe(prev);
        const parts = [
          r.prev_hash,
          r.id,
          r.circle_id,
          r.cycle_id,
          r.subject_user_id,
          r.actor_user_id,
          r.entry_type,
          r.amount_minor,
          r.method,
          r.reference,
          r.target_entry_id,
          r.ts,
          r.payload,
          r.method_provider,
          r.receipt_reference,
        ].filter((v) => v !== null);
        expect(r.hash).toBe(sha256(parts.join('|')));
        prev = r.hash as string;
      }
    });
  });

  describe('lottery circle', () => {
    let circle: CircleDetail;

    it('commits, hides the seed, then reveals it on start', async () => {
      circle = await createCircle(org, {
        name: 'Office Lottery',
        turnRule: 'lottery',
        interval: 'weekly',
        plannedCycles: 4,
      });
      await as(m1).post('/circles/join', { code: circle.joinCode }).expect(200);
      await expectError(
        as(org).post(`/circles/${circle.id}/start`, {}),
        409,
        'LOTTERY_NOT_COMMITTED',
      );
      await expectError(
        as(m1).post(`/circles/${circle.id}/lottery/commit`),
        403,
        'FORBIDDEN_ROLE',
      );
      const first = (
        await as(org).post(`/circles/${circle.id}/lottery/commit`).expect(200)
      ).body as CircleDetail;
      expect(first.lottery.commitment).toMatch(HEX64);
      expect(first.lottery.seed).toBeNull();
      expect(first.lottery.committedAt).not.toBeNull();
      expect(first.lottery.revealedAt).toBeNull();
      const second = (
        await as(org).post(`/circles/${circle.id}/lottery/commit`).expect(200)
      ).body as CircleDetail;
      expect(second.lottery.commitment).not.toBe(first.lottery.commitment);
      const seen = await detail(m1, circle.id);
      expect(seen.lottery.commitment).toBe(second.lottery.commitment);
      expect(seen.lottery.seed).toBeNull();

      await as(m2).post('/circles/join', { code: circle.joinCode }).expect(200);
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      const started = (
        await as(org)
          .post(`/circles/${circle.id}/start`, { order: [m2.id] })
          .expect(200)
      ).body as CircleDetail;
      const seed = started.lottery.seed as string;
      expect(seed).toMatch(HEX64);
      expect(sha256(seed)).toBe(second.lottery.commitment);
      expect(started.lottery.revealedAt).not.toBeNull();
      expect(started.plannedCycles).toBe(3);
      const expected = [org.id, m1.id, m2.id]
        .map((id) => ({ id, key: sha256(`${seed}:${id}`) }))
        .sort((a, b) => (a.key < b.key ? -1 : 1))
        .map((x) => x.id);
      expect(started.members.map((x) => x.userId)).toEqual(expected);
      expect(started.members.map((x) => x.payoutPosition)).toEqual([1, 2, 3]);
      expect(started.cycles.map((c) => [c.recipientUserId, c.dueDate])).toEqual(
        expected.map((id, i) => [id, dueDateFor(firstDue, 'weekly', i + 1)]),
      );
      const { rows } = await pool.query<{ payload: Record<string, unknown> }>(
        `SELECT payload FROM ledger_entries WHERE circle_id = $1 AND entry_type = 'turn_order_set'`,
        [circle.id],
      );
      expect(rows[0].payload).toEqual({
        rule: 'lottery',
        order: expected,
        seed,
        commitment: second.lottery.commitment,
        termsHash: started.agreement.termsHash,
      });

      await expectError(
        as(outsider).post('/circles/join', { code: circle.joinCode }),
        409,
        'CIRCLE_ALREADY_STARTED',
      );
      await expectError(
        as(org).post(`/circles/${circle.id}/lottery/commit`),
        409,
        'CIRCLE_ALREADY_STARTED',
      );
    });
  });

  describe('small circle: concurrency and completion', () => {
    let circle: CircleDetail;

    it('guards draft-only actions', async () => {
      circle = await createCircle(org, {
        name: 'Pair',
        interval: 'fortnightly',
        plannedCycles: 2,
      });
      await expectError(
        as(org).post(`/circles/${circle.id}/start`, { order: [org.id] }),
        409,
        'NOT_ENOUGH_MEMBERS',
      );
      await expectError(
        as(org).post(`/circles/${circle.id}/lottery/commit`),
        409,
        'WRONG_TURN_RULE',
      );
    });

    it('serialises simultaneous joins and records', async () => {
      const joins = await Promise.all(
        [1, 2, 3].map(() =>
          as(m1).post('/circles/join', { code: circle.joinCode }),
        ),
      );
      expect(joins.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      await signAgreement(app, circle.id, [org, m1].map(authOf));
      await as(org)
        .post(`/circles/${circle.id}/start`, { order: [org.id, m1.id] })
        .expect(200);

      // three different taps at once: exactly one payment is recorded
      const attempts = [randomUUID(), randomUUID(), randomUUID()];
      const records = await Promise.all(
        attempts.map((clientEntryId) =>
          record(m1, circle.id, { clientEntryId }),
        ),
      );
      expect(records.map((r) => r.status).sort()).toEqual([201, 409, 409]);

      // the winning request retried three times at once: still that one entry
      const clientEntryId =
        attempts[records.findIndex((r) => r.status === 201)];
      const replays = await Promise.all(
        [1, 2, 3].map(() => record(m1, circle.id, { clientEntryId })),
      );
      expect(replays.map((r) => r.status)).toEqual([200, 200, 200]);
      const ids = new Set(
        replays.map((r) => (r.body as { entry: LedgerEntry }).entry.id),
      );
      expect(ids.size).toBe(1);

      const queue = (
        await as(org).get(`/circles/${circle.id}/verify-queue`).expect(200)
      ).body as { items: QueueItem[] };
      expect(queue.items.map((i) => i.subjectUserId)).toEqual([m1.id]);
      const verifies = await Promise.all(
        [1, 2].map(() =>
          as(org).post(
            `/circles/${circle.id}/contributions/${queue.items[0].entryId}/verify`,
          ),
        ),
      );
      expect(verifies.map((r) => r.status).sort()).toEqual([201, 409]);

      const closes = await Promise.all(
        [1, 2].map(() =>
          as(org).post(`/circles/${circle.id}/cycles/1/close`, {
            acknowledgeUnpaid: 0,
          }),
        ),
      );
      expect(closes.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('completes after the last cycle and sorts the list', async () => {
      const done = (
        await as(org)
          .post(`/circles/${circle.id}/cycles/2/close`, {
            acknowledgeUnpaid: 1,
          })
          .expect(200)
      ).body as CircleDetail;
      expect(done.status).toBe('completed');
      expect(done.current).toBeNull();
      expect(done.currentCycle).toBeNull();
      expect(done.cycles.every((c) => c.status === 'closed')).toBe(true);
      const { rows } = await pool.query<{ amount_minor: string | null }>(
        `SELECT e.amount_minor FROM ledger_entries e JOIN cycles c ON c.id = e.cycle_id
         WHERE e.circle_id = $1 AND e.entry_type = 'payout' ORDER BY c.number`,
        [circle.id],
      );
      expect(rows.map((r) => r.amount_minor)).toEqual([String(UNIT), null]);

      const draft = await createCircle(org, { name: 'Next Year' });
      const list = (await as(org).get('/circles').expect(200)).body as {
        circles: CircleSummary[];
      };
      const rank = { active: 0, draft: 1, completed: 2, cancelled: 3 };
      const ranks = list.circles.map((c) => rank[c.status]);
      expect(ranks).toEqual([...ranks].sort());
      expect(list.circles.map((c) => c.id)).toEqual(
        expect.arrayContaining([circle.id, draft.id]),
      );
      expect(list.circles.at(-1)?.id).toBe(circle.id);
      expect(
        (await as(outsider).get('/circles').expect(200)).body as {
          circles: CircleSummary[];
        },
      ).toEqual({ circles: [] });
    });
  });
  describe('daily and custom intervals', () => {
    it('rejects a custom interval without days, and days without custom', async () => {
      await expectError(
        as(org).post('/circles', createBody({ interval: 'custom' })),
        400,
        'INVALID_INTERVAL_DAYS',
      );
      await expectError(
        as(org).post(
          '/circles',
          createBody({ interval: 'daily', intervalDays: 5 }),
        ),
        400,
        'INVALID_INTERVAL_DAYS',
      );
      await as(org)
        .post('/circles', createBody({ interval: 'custom', intervalDays: 1 }))
        .expect(400);
      await as(org)
        .post('/circles', createBody({ interval: 'custom', intervalDays: 61 }))
        .expect(400);
    });

    it.each([
      ['daily', undefined],
      ['custom', 10],
    ] as const)('schedules a %s circle', async (interval, intervalDays) => {
      const circle = await createCircle(org, {
        name: `Market ${interval}`,
        interval,
        intervalDays,
        plannedCycles: 2,
      });
      expect(circle.interval).toBe(interval);
      expect(circle.intervalDays).toBe(intervalDays ?? null);
      await as(m1).post('/circles/join', { code: circle.joinCode }).expect(200);
      await signAgreement(app, circle.id, [org, m1].map(authOf));
      const started = (
        await as(org)
          .post(`/circles/${circle.id}/start`, { order: [org.id, m1.id] })
          .expect(200)
      ).body as CircleDetail;
      expect(started.cycles.map((c) => c.dueDate)).toEqual([
        firstDue,
        addDays(firstDue, intervalDays ?? 1),
      ]);
    });
  });
  describe('several slots per member (CF-CE-03)', () => {
    let circle: CircleDetail;
    const slotsOf = (d: CircleDetail, u: User) =>
      d.members.find((x) => x.userId === u.id)!.slots;

    it('organizer sets slots in a draft, within the seats', async () => {
      circle = await createCircle(org, { name: 'Two Slots', plannedCycles: 5 });
      for (const u of [m1, m2])
        await as(u)
          .post('/circles/join', { code: circle.joinCode })
          .expect(200);
      // signed with one slot each: those signatures stop counting once slots change
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      const before = await detail(org, circle.id);
      expect(before.setup.membersMissingAgreement).toEqual([]);

      await expectError(
        as(m1).put(`/circles/${circle.id}/members/${m1.id}/slots`, {
          slots: 2,
        }),
        403,
        'FORBIDDEN_ROLE',
      );
      await as(org)
        .put(`/circles/${circle.id}/members/${m1.id}/slots`, { slots: 6 })
        .expect(400);
      await expectError(
        as(org).put(`/circles/${circle.id}/members/${m1.id}/slots`, {
          slots: 4,
        }),
        409,
        'NOT_ENOUGH_SEATS',
      );
      await as(org)
        .put(`/circles/${circle.id}/members/${m1.id}/slots`, { slots: 2 })
        .expect(200);
      const d = (
        await as(org)
          .put(`/circles/${circle.id}/members/${m2.id}/slots`, { slots: 2 })
          .expect(200)
      ).body as CircleDetail;
      expect([slotsOf(d, org), slotsOf(d, m1), slotsOf(d, m2)]).toEqual([
        1, 2, 2,
      ]);
      expect(d.setup.seatsTaken).toBe(5);
      expect(d.agreement.terms.slots).toEqual(
        Object.fromEntries([m1.id, m2.id].sort().map((id) => [id, 2])),
      );
      expect(d.setup.membersMissingAgreement.sort()).toEqual(
        [org.id, m1.id, m2.id].sort(),
      );
      // full: nobody else can join
      await expectError(
        as(outsider).post('/circles/join', { code: circle.joinCode }),
        409,
        'CIRCLE_FULL',
      );
    });

    it('starts with one turn per slot', async () => {
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      await expectError(
        as(org).post(`/circles/${circle.id}/start`, {
          order: [m1.id, org.id, m2.id],
        }),
        400,
        'INVALID_TURN_ORDER',
      );
      const started = (
        await as(org)
          .post(`/circles/${circle.id}/start`, {
            order: [m1.id, org.id, m2.id, m1.id, m2.id],
          })
          .expect(200)
      ).body as CircleDetail;
      expect(started.plannedCycles).toBe(5);
      expect(started.cycles.map((c) => c.recipientUserId)).toEqual([
        m1.id,
        org.id,
        m2.id,
        m1.id,
        m2.id,
      ]);
      const mine = await detail(m1, circle.id);
      expect(mine.mySlots).toBe(2);
      expect(mine.myTurns).toEqual([1, 4]);
      expect(mine.myTurn).toBe(1);
      expect(mine.members.find((x) => x.userId === m2.id)!.turns).toEqual([
        3, 5,
      ]);
      const { rows } = await pool.query<{ payload: { slots: unknown } }>(
        `SELECT payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'turn_order_set'`,
        [circle.id],
      );
      expect(rows[0].payload.slots).toEqual(d0Slots());
    });
    const d0Slots = () =>
      Object.fromEntries([m1.id, m2.id].sort().map((id) => [id, 2]));

    it('a member pays for every slot, except in a cycle they receive', async () => {
      // cycle 1: m1 receives and pays nothing; org pays 1 slot, m2 pays 2
      const d = await detail(org, circle.id);
      expect(d.current!.members.map((x) => [x.userId, x.dueMinor])).toEqual([
        [org.id, UNIT],
        [m2.id, 2 * UNIT],
      ]);
      expect(d.current!.totals.sharesDue).toBe(3);
      expect(d.current!.totals.expectedMinor).toBe(3 * UNIT);
      expect((await detail(m2, circle.id)).currentCycle!.myDueMinor).toBe(
        2 * UNIT,
      );
      expect((await detail(m1, circle.id)).currentCycle!.myDueMinor).toBe(0);
      await expectError(record(m1, circle.id), 409, 'OWN_TURN');

      const payTo = (
        await as(m2).get(`/circles/${circle.id}/pay-to`).expect(200)
      ).body as {
        amount: { count: number; unitMinor: number; totalMinor: number };
      };
      expect(payTo.amount).toMatchObject({
        count: 2,
        unitMinor: UNIT,
        totalMinor: 2 * UNIT,
      });

      const e2 = (
        (await record(m2, circle.id).expect(201)).body as { entry: LedgerEntry }
      ).entry;
      const eOrg = (
        (await record(org, circle.id).expect(201)).body as {
          entry: LedgerEntry;
        }
      ).entry;
      expect([e2.amountMinor, eOrg.amountMinor]).toEqual([2 * UNIT, UNIT]);
      for (const e of [e2, eOrg])
        await as(org)
          .post(`/circles/${circle.id}/contributions/${e.id}/verify`)
          .expect(201);
      const verified = (await detail(org, circle.id)).current!.totals.verified;
      // counts are slots, so count × unit = total
      expect(verified).toMatchObject({
        count: 3,
        unitMinor: UNIT,
        totalMinor: 3 * UNIT,
      });
      await as(org)
        .post(`/circles/${circle.id}/cycles/1/close`, { acknowledgeUnpaid: 0 })
        .expect(200);
      const { rows } = await pool.query<{ amount_minor: string }>(
        `SELECT amount_minor FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'payout'`,
        [circle.id],
      );
      expect(rows.map((r) => Number(r.amount_minor))).toEqual([3 * UNIT]);
    });

    it('removing a member drops one cycle per slot they held', async () => {
      const d = (
        await as(org)
          .post(`/circles/${circle.id}/members/${m2.id}/remove`, {
            reason: 'Moved abroad',
          })
          .expect(200)
      ).body as CircleDetail;
      expect(d.plannedCycles).toBe(3);
      expect(
        d.cycles.map((c) => [c.number, c.recipientUserId, c.status]),
      ).toEqual([
        [1, m1.id, 'closed'],
        [2, org.id, 'open'],
        [3, m1.id, 'open'],
      ]);
      expect(
        d.members.map((x) => [x.userId, x.payoutPosition, x.turns]),
      ).toEqual([
        [m1.id, 1, [1, 3]],
        [org.id, 2, [2]],
      ]);
      // cycle 2: org receives; m1 pays for both slots
      expect(d.current!.members.map((x) => [x.userId, x.dueMinor])).toEqual([
        [m1.id, 2 * UNIT],
      ]);
      expect(d.current!.totals.sharesDue).toBe(2);
      const { rows } = await pool.query<{
        payload: { paidIn: { count: number; totalMinor: number } };
      }>(
        `SELECT payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'member_removed'`,
        [circle.id],
      );
      expect(rows[0].payload.paidIn).toMatchObject({
        count: 2,
        totalMinor: 2 * UNIT,
      });
      await expectError(
        as(org).put(`/circles/${circle.id}/members/${m1.id}/slots`, {
          slots: 1,
        }),
        409,
        'CIRCLE_ALREADY_STARTED',
      );
    });
  });
  describe('shared half slots (CF-CE-03)', () => {
    let circle: CircleDetail;
    const pair = () => [m1.id, m2.id].sort() as [string, string];
    const token = () => pair().join('+');

    it('organizer pairs two single-slot members in a draft', async () => {
      circle = await createCircle(org, {
        name: 'Half Seettu',
        plannedCycles: 4,
      });
      for (const u of [m1, m2])
        await as(u)
          .post('/circles/join', { code: circle.joinCode })
          .expect(200);
      await expectError(
        as(m1).put(`/circles/${circle.id}/shared-slots`, {
          userIds: [m1.id, m2.id],
        }),
        403,
        'FORBIDDEN_ROLE',
      );
      await expectError(
        as(org).put(`/circles/${circle.id}/shared-slots`, {
          userIds: [m1.id, m1.id],
        }),
        400,
        'INVALID_PAIR',
      );
      await as(org)
        .put(`/circles/${circle.id}/members/${m1.id}/slots`, { slots: 2 })
        .expect(200);
      await expectError(
        as(org).put(`/circles/${circle.id}/shared-slots`, {
          userIds: [m1.id, m2.id],
        }),
        409,
        'SHARED_SLOT',
      );
      await as(org)
        .put(`/circles/${circle.id}/members/${m1.id}/slots`, { slots: 1 })
        .expect(200);
      const d = (
        await as(org)
          .put(`/circles/${circle.id}/shared-slots`, {
            userIds: [m1.id, m2.id],
          })
          .expect(200)
      ).body as CircleDetail;
      const half = d.members.filter((x) => x.halfPartnerId);
      expect(
        half.map((x) => [x.userId, x.slots, x.halfPartnerId]).sort(),
      ).toEqual(
        [
          [m1.id, 0, m2.id],
          [m2.id, 0, m1.id],
        ].sort(),
      );
      expect(d.setup.seatsTaken).toBe(2);
      expect(d.agreement.terms.shared).toEqual([pair()]);
      await expectError(
        as(org).put(`/circles/${circle.id}/members/${m2.id}/slots`, {
          slots: 2,
        }),
        409,
        'SHARED_SLOT',
      );
      // undo and redo: back to one slot each, then shared again
      const undone = (
        await as(org)
          .delete(`/circles/${circle.id}/members/${m2.id}/shared-slot`)
          .expect(200)
      ).body as CircleDetail;
      expect(undone.setup.seatsTaken).toBe(3);
      await as(org)
        .put(`/circles/${circle.id}/shared-slots`, { userIds: [m2.id, m1.id] })
        .expect(200);
    });

    it('starts with the pair as one turn', async () => {
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      await expectError(
        as(org).post(`/circles/${circle.id}/start`, {
          order: [m1.id, m2.id, org.id],
        }),
        400,
        'INVALID_TURN_ORDER',
      );
      // either order of the two ids is accepted
      const started = (
        await as(org)
          .post(`/circles/${circle.id}/start`, {
            order: [`${m2.id}+${m1.id}`, org.id],
          })
          .expect(200)
      ).body as CircleDetail;
      expect(started.plannedCycles).toBe(2);
      expect(
        started.cycles.map((c) => [
          c.recipientUserId,
          c.recipientPartnerUserId,
        ]),
      ).toEqual([pair(), [org.id, null]]);
      const mine = await detail(m2, circle.id);
      expect(mine.myTurns).toEqual([1]);
      expect(mine.currentCycle!.myDueMinor).toBe(0);
      expect(
        [
          mine.currentCycle!.recipient!.isYou,
          mine.currentCycle!.recipientPartner!.isYou,
        ].sort(),
      ).toEqual([false, true]);
      const { rows } = await pool.query<{
        payload: { order: string[]; shared: unknown };
      }>(
        `SELECT payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'turn_order_set'`,
        [circle.id],
      );
      expect(rows[0].payload.order).toEqual([token(), org.id]);
      expect(rows[0].payload.shared).toEqual([pair()]);
    });

    it('payers pay half to each partner; the pot is split equally', async () => {
      const d = await detail(org, circle.id);
      expect(d.current!.members.map((x) => [x.userId, x.dueMinor])).toEqual([
        [org.id, UNIT],
      ]);
      // counted in halves once a slot is shared
      expect(d.current!.totals).toMatchObject({
        sharesDue: 2,
        expectedMinor: UNIT,
      });
      await expectError(record(m1, circle.id), 409, 'OWN_TURN');
      const payTo = (
        await as(org).get(`/circles/${circle.id}/pay-to`).expect(200)
      ).body as {
        payee: { id: string };
        amount: { count: number; unitMinor: number; totalMinor: number };
        alsoPay: {
          payee: { id: string };
          amount: { totalMinor: number };
        } | null;
      };
      expect([payTo.payee.id, payTo.alsoPay?.payee.id]).toEqual(pair());
      expect(payTo.amount).toMatchObject({
        count: 1,
        unitMinor: UNIT / 2,
        totalMinor: UNIT / 2,
      });
      expect(payTo.alsoPay!.amount.totalMinor).toBe(UNIT / 2);
      const receiver = (
        await as(m1).get(`/circles/${circle.id}/pay-to`).expect(200)
      ).body as { youReceive: boolean; myShareMinor: number | null };
      expect(receiver).toMatchObject({ youReceive: true, myShareMinor: 0 });

      const e = (
        (await record(org, circle.id).expect(201)).body as {
          entry: LedgerEntry;
        }
      ).entry;
      expect(e.amountMinor).toBe(UNIT);
      await as(org)
        .post(`/circles/${circle.id}/contributions/${e.id}/verify`)
        .expect(201);
      expect(
        (await detail(org, circle.id)).current!.totals.verified,
      ).toMatchObject({
        count: 2,
        unitMinor: UNIT / 2,
        totalMinor: UNIT,
      });
      await as(org)
        .post(`/circles/${circle.id}/cycles/1/close`, { acknowledgeUnpaid: 0 })
        .expect(200);
      const { rows } = await pool.query<{
        amount_minor: string;
        payload: { split: { userId: string; amountMinor: number }[] };
      }>(
        `SELECT amount_minor, payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'payout'`,
        [circle.id],
      );
      expect(Number(rows[0].amount_minor)).toBe(UNIT);
      expect(rows[0].payload.split).toEqual(
        pair().map((userId) => ({ userId, amountMinor: UNIT / 2 })),
      );
    });

    it('each partner confirms their own half', async () => {
      await expectError(
        as(org).post(`/circles/${circle.id}/cycles/1/confirm-payout`),
        403,
        'FORBIDDEN_ROLE',
      );
      const one = (
        await as(m1)
          .post(`/circles/${circle.id}/cycles/1/confirm-payout`)
          .expect(200)
      ).body as CircleDetail;
      expect(one.cycles[0].payoutConfirmedBy).toEqual([m1.id]);
      expect(one.cycles[0].payoutConfirmedAt).toBeNull();
      await expectError(
        as(m1).post(`/circles/${circle.id}/cycles/1/confirm-payout`),
        409,
        'PAYOUT_ALREADY_CONFIRMED',
      );
      const both = (
        await as(m2)
          .post(`/circles/${circle.id}/cycles/1/confirm-payout`)
          .expect(200)
      ).body as CircleDetail;
      expect(both.cycles[0].payoutConfirmedAt).not.toBeNull();
      const { rows } = await pool.query<{ amount_minor: string }>(
        `SELECT amount_minor FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'payout_confirmed'`,
        [circle.id],
      );
      expect(rows.map((r) => Number(r.amount_minor))).toEqual([
        UNIT / 2,
        UNIT / 2,
      ]);
    });

    it('in another turn each partner pays half a contribution', async () => {
      const d = await detail(org, circle.id);
      expect(
        d.current!.members.map((x) => [x.userId, x.dueMinor]).sort(),
      ).toEqual(
        [
          [m1.id, UNIT / 2],
          [m2.id, UNIT / 2],
        ].sort(),
      );
      const payTo = (
        await as(m1).get(`/circles/${circle.id}/pay-to`).expect(200)
      ).body as {
        payee: { id: string };
        amount: { count: number; unitMinor: number; totalMinor: number };
        alsoPay: unknown;
      };
      expect(payTo.payee.id).toBe(org.id);
      expect(payTo.alsoPay).toBeNull();
      expect(payTo.amount).toMatchObject({ count: 1, totalMinor: UNIT / 2 });
      const e = (
        (await record(m1, circle.id, { cycleNumber: 2 }).expect(201)).body as {
          entry: LedgerEntry;
        }
      ).entry;
      expect(e.amountMinor).toBe(UNIT / 2);
      await expectError(
        as(org).post(`/circles/${circle.id}/members/${m2.id}/remove`, {
          reason: 'Moved abroad',
        }),
        409,
        'SHARED_SLOT',
      );
    });
  });
  describe('grace period and late fees (CF-CE-04)', () => {
    const FEE = 20_000; // LKR 200
    let circle: CircleDetail;
    const setDue = (n: number, daysFromToday: number) =>
      pool.query(
        `UPDATE cycles SET due_date = $3::date
         WHERE circle_id = $1 AND number = $2`,
        [circle.id, n, addDays(today, daysFromToday)],
      );
    const fees = async () =>
      (
        await pool.query<{
          subject_user_id: string;
          amount_minor: string;
          id: string;
        }>(
          `SELECT id, subject_user_id, amount_minor FROM ledger_entries
           WHERE circle_id = $1 AND entry_type = 'late_fee' ORDER BY seq`,
          [circle.id],
        )
      ).rows;

    it('validates the rules and makes them part of the signed terms', async () => {
      await as(org)
        .post('/circles', createBody({ graceDays: 15 }))
        .expect(400);
      await expectError(
        as(org).post('/circles', createBody({ lateFeeMinor: 150 })),
        400,
        'INVALID_LATE_FEE',
      );
      await expectError(
        as(org).post('/circles', createBody({ lateFeeMinor: UNIT + 100 })),
        400,
        'INVALID_LATE_FEE',
      );
      circle = await createCircle(org, {
        name: 'Late Rules',
        graceDays: 3,
        lateFeeMinor: 10_000,
      });
      expect([circle.graceDays, circle.lateFeeMinor]).toEqual([3, 10_000]);
      for (const u of [m1, m2])
        await as(u)
          .post('/circles/join', { code: circle.joinCode })
          .expect(200);
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      const d = (
        await as(org)
          .patch(`/circles/${circle.id}`, { lateFeeMinor: FEE })
          .expect(200)
      ).body as CircleDetail;
      expect(d.agreement.terms).toMatchObject({
        graceDays: 3,
        lateFeeMinor: FEE,
      });
      // changed terms: everyone signs again
      expect(d.setup.membersMissingAgreement).toHaveLength(3);
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      await as(org)
        .post(`/circles/${circle.id}/start`, { order: [org.id, m1.id, m2.id] })
        .expect(200);
      await expectError(
        as(org).patch(`/circles/${circle.id}`, { graceDays: 1 }),
        409,
        'CIRCLE_ALREADY_STARTED',
      );
    });

    it('within the grace period a payment is due, not overdue, and has no fee', async () => {
      await setDue(1, -1);
      const mine = await detail(m1, circle.id);
      expect(mine.currentCycle).toMatchObject({
        myStatus: 'due',
        graceUntil: addDays(today, 2),
        myLateFeeMinor: 0,
      });
    });

    it('after the grace period the payment is overdue and carries the fee', async () => {
      await setDue(1, -4);
      const mine = await detail(m1, circle.id);
      expect(mine.currentCycle).toMatchObject({
        myStatus: 'overdue',
        myLateFeeMinor: FEE,
      });
      const payTo = (
        await as(m1).get(`/circles/${circle.id}/pay-to`).expect(200)
      ).body as {
        amount: { totalMinor: number };
        lateFee: { totalMinor: number };
      };
      expect(payTo.amount.totalMinor).toBe(UNIT);
      expect(payTo.lateFee).toMatchObject({
        count: 1,
        unitMinor: FEE,
        totalMinor: FEE,
      });

      const e1 = (
        (await record(m1, circle.id).expect(201)).body as { entry: LedgerEntry }
      ).entry;
      // saved offline yesterday, inside the grace period: no fee
      const e2 = (
        (
          await record(m2, circle.id, {
            deviceCreatedAt: new Date(
              Date.now() - 30 * 3_600_000,
            ).toISOString(),
          }).expect(201)
        ).body as { entry: LedgerEntry }
      ).entry;
      expect(
        (await fees()).map((f) => [f.subject_user_id, Number(f.amount_minor)]),
      ).toEqual([[m1.id, FEE]]);
      const queue = (
        await as(org).get(`/circles/${circle.id}/verify-queue`).expect(200)
      ).body as {
        items: { subjectUserId: string; lateFeeMinor: number | null }[];
      };
      expect(queue.items.map((x) => [x.subjectUserId, x.lateFeeMinor])).toEqual(
        [
          [m1.id, FEE],
          [m2.id, null],
        ],
      );
      for (const e of [e1, e2])
        await as(org)
          .post(`/circles/${circle.id}/contributions/${e.id}/verify`)
          .expect(201);
      const d = await detail(org, circle.id);
      expect(d.current!.totals.lateFees.verified).toMatchObject({
        count: 1,
        unitMinor: FEE,
        totalMinor: FEE,
      });
      const receiver = (
        await as(org).get(`/circles/${circle.id}/pay-to`).expect(200)
      ).body as { lateFee: { totalMinor: number } | null };
      expect(receiver.lateFee?.totalMinor).toBe(FEE);
    });

    it('the fee goes into the pot: the payout includes it', async () => {
      await as(org)
        .post(`/circles/${circle.id}/cycles/1/close`, { acknowledgeUnpaid: 0 })
        .expect(200);
      const { rows } = await pool.query<{
        amount_minor: string;
        payload: { lateFees: { count: number; totalMinor: number } };
      }>(
        `SELECT amount_minor, payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'payout'`,
        [circle.id],
      );
      expect(Number(rows[0].amount_minor)).toBe(2 * UNIT + FEE);
      expect(rows[0].payload.lateFees).toMatchObject({
        count: 1,
        totalMinor: FEE,
      });
    });

    it('the organizer can waive a fee once, with a reason', async () => {
      await setDue(2, -4);
      await record(m2, circle.id, { cycleNumber: 2 }).expect(201);
      const fee = (await fees()).at(-1)!;
      expect(fee.subject_user_id).toBe(m2.id);
      await expectError(
        as(m2).post(`/circles/${circle.id}/late-fees/${fee.id}/waive`, {
          reason: 'Bank was closed',
        }),
        403,
        'FORBIDDEN_ROLE',
      );
      await as(org)
        .post(`/circles/${circle.id}/late-fees/${fee.id}/waive`, {
          reason: 'Bank was closed',
        })
        .expect(201);
      await expectError(
        as(org).post(`/circles/${circle.id}/late-fees/${fee.id}/waive`, {
          reason: 'Again',
        }),
        409,
        'ENTRY_CORRECTED',
      );
      const d = await detail(org, circle.id);
      expect(
        d.current!.members.find((x) => x.userId === m2.id)!.lateFeeMinor,
      ).toBeNull();
    });
  });
  describe('turn swaps (CF-CE-05)', () => {
    let circle: CircleDetail;
    const recipients = async () =>
      (await detail(org, circle.id)).cycles.map((c) => c.recipientUserId);
    const kinds = async (u: User) =>
      (
        await pool.query<{ kind: string; payload: Record<string, unknown> }>(
          `SELECT kind, payload FROM notifications
           WHERE user_id = $1 AND circle_id = $2 AND kind LIKE 'swap_%'
           ORDER BY created_at`,
          [u.id, circle.id],
        )
      ).rows;
    const swapOf = async (u: User) => (await detail(u, circle.id)).swaps[0];

    it('validates who may ask for which turns', async () => {
      circle = await createCircle(org, { name: 'Swaps', plannedCycles: 3 });
      for (const u of [m1, m2])
        await as(u)
          .post('/circles/join', { code: circle.joinCode })
          .expect(200);
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      await as(org)
        .post(`/circles/${circle.id}/start`, { order: [m1.id, m2.id, org.id] })
        .expect(200);
      await expectError(
        as(m1).post(`/circles/${circle.id}/swaps`, {
          myCycle: 2,
          theirCycle: 3,
        }),
        403,
        'FORBIDDEN_ROLE',
      );
      await expectError(
        as(m1).post(`/circles/${circle.id}/swaps`, {
          myCycle: 1,
          theirCycle: 9,
        }),
        404,
        'CYCLE_NOT_FOUND',
      );
    });

    it('with the organizer as one of the two, both agreeing is enough', async () => {
      await as(m2)
        .post(`/circles/${circle.id}/swaps`, { myCycle: 2, theirCycle: 3 })
        .expect(201);
      // a turn can be in one request at a time
      await expectError(
        as(m1).post(`/circles/${circle.id}/swaps`, {
          myCycle: 1,
          theirCycle: 3,
        }),
        409,
        'SWAP_PENDING',
      );
      // only the two members and the organizer see it
      expect((await detail(m1, circle.id)).swaps).toEqual([]);
      const s = await swapOf(org);
      expect(s).toMatchObject({
        requestedBy: m2.id,
        fromCycle: 2,
        toUserId: org.id,
        toCycle: 3,
        status: 'requested',
      });
      expect((await kinds(org)).map((n) => n.kind)).toEqual(['swap_requested']);
      await as(org)
        .post(`/circles/${circle.id}/swaps/${s.id}/accept`)
        .expect(200);
      expect(await recipients()).toEqual([m1.id, org.id, m2.id]);
      const { rows } = await pool.query<{ payload: { turns: unknown } }>(
        `SELECT payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'turn_swapped'`,
        [circle.id],
      );
      expect(rows[0].payload.turns).toEqual([
        { cycleNumber: 2, userId: org.id },
        { cycleNumber: 3, userId: m2.id },
      ]);
      expect((await detail(m2, circle.id)).myTurns).toEqual([3]);
      expect(
        (await kinds(m2)).map((n) => [n.kind, n.payload.cycleNumber]),
      ).toEqual([['swap_approved', 3]]);
    });

    it('the other member can decline, with a reason the requester sees', async () => {
      await as(m1)
        .post(`/circles/${circle.id}/swaps`, { myCycle: 1, theirCycle: 3 })
        .expect(201);
      const s = await swapOf(m2);
      await expectError(
        as(m1).post(`/circles/${circle.id}/swaps/${s.id}/accept`),
        403,
        'FORBIDDEN_ROLE',
      );
      await as(m2)
        .post(`/circles/${circle.id}/swaps/${s.id}/decline`, {
          reason: 'I need it in March',
        })
        .expect(200);
      expect((await detail(m1, circle.id)).swaps).toEqual([]);
      expect((await kinds(m1)).at(-1)).toMatchObject({
        kind: 'swap_declined',
        payload: { status: 'declined', reason: 'I need it in March' },
      });
      expect(await recipients()).toEqual([m1.id, org.id, m2.id]);
    });

    it('otherwise the organizer approves after the other member agrees', async () => {
      await as(m1)
        .post(`/circles/${circle.id}/swaps`, { myCycle: 1, theirCycle: 3 })
        .expect(201);
      const s = await swapOf(m2);
      await expectError(
        as(org).post(`/circles/${circle.id}/swaps/${s.id}/approve`),
        409,
        'SWAP_NOT_ACCEPTED',
      );
      await as(m2)
        .post(`/circles/${circle.id}/swaps/${s.id}/accept`)
        .expect(200);
      expect((await swapOf(org)).status).toBe('accepted');
      expect((await kinds(org)).at(-1)?.kind).toBe('swap_accepted');
      // still waiting: nothing moved yet
      expect(await recipients()).toEqual([m1.id, org.id, m2.id]);
      await expectError(
        as(m2).post(`/circles/${circle.id}/swaps/${s.id}/approve`),
        403,
        'FORBIDDEN_ROLE',
      );
      await as(org)
        .post(`/circles/${circle.id}/swaps/${s.id}/approve`)
        .expect(200);
      expect(await recipients()).toEqual([m2.id, org.id, m1.id]);
      const mine = await detail(m2, circle.id);
      expect(mine.myTurn).toBe(1);
      expect(mine.currentCycle!.recipient!.isYou).toBe(true);
    });

    it('a turn already paid into cannot be swapped; a request can be cancelled', async () => {
      await record(org, circle.id).expect(201);
      await expectError(
        as(m2).post(`/circles/${circle.id}/swaps`, {
          myCycle: 1,
          theirCycle: 2,
        }),
        409,
        'CYCLE_HAS_PAYMENTS',
      );
      await as(m1)
        .post(`/circles/${circle.id}/swaps`, { myCycle: 3, theirCycle: 2 })
        .expect(201);
      const s = await swapOf(m1);
      await expectError(
        as(org).post(`/circles/${circle.id}/swaps/${s.id}/cancel`),
        403,
        'FORBIDDEN_ROLE',
      );
      await as(m1)
        .post(`/circles/${circle.id}/swaps/${s.id}/cancel`)
        .expect(200);
      await expectError(
        as(m1).post(`/circles/${circle.id}/swaps/${s.id}/cancel`),
        409,
        'SWAP_NOT_OPEN',
      );
      expect(await recipients()).toEqual([m2.id, org.id, m1.id]);
    });
  });
  describe('defaults and the evidence pack (CF-CE-11)', () => {
    let circle: CircleDetail;
    const url = (n: number, u: User) =>
      `/circles/${circle.id}/cycles/${n}/members/${u.id}/default`;
    const defaultsOf = async (u: User) =>
      (await detail(org, circle.id)).members.find((x) => x.userId === u.id)!
        .defaults;
    const pack = (viewer: User, about: User) =>
      as(viewer)
        .get(`/circles/${circle.id}/members/${about.id}/evidence-pack`)
        .responseType('blob');

    it('a default can be marked only once a payment is overdue', async () => {
      circle = await createCircle(org, { name: 'Defaults', plannedCycles: 3 });
      for (const u of [m1, m2])
        await as(u)
          .post('/circles/join', { code: circle.joinCode })
          .expect(200);
      await signAgreement(app, circle.id, [org, m1, m2].map(authOf));
      await as(org)
        .post(`/circles/${circle.id}/start`, { order: [org.id, m1.id, m2.id] })
        .expect(200);
      await expectError(
        as(org).post(url(1, m1), { note: 'No payment' }),
        409,
        'NOT_OVERDUE',
      );
      await pool.query(
        `UPDATE cycles SET due_date = $2::date WHERE circle_id = $1 AND number = 1`,
        [circle.id, addDays(today, -3)],
      );
      await expectError(
        as(m2).post(url(1, m1), { note: 'No payment' }),
        403,
        'FORBIDDEN_ROLE',
      );
      // the receiver of the cycle owed nothing
      await expectError(
        as(org).post(url(1, org), { note: 'No payment' }),
        409,
        'NOTHING_OWED',
      );
      await record(m2, circle.id).expect(201);
      await expectError(
        as(org).post(url(1, m2), { note: 'No payment' }),
        409,
        'MEMBER_HAS_PAYMENT',
      );
    });

    it('the organizer marks a default; the member is told', async () => {
      await as(org)
        .post(url(1, m1), { note: 'Did not pay after two reminders' })
        .expect(200);
      expect(await defaultsOf(m1)).toMatchObject([
        { cycleNumber: 1, amountMinor: UNIT },
      ]);
      await expectError(
        as(org).post(url(1, m1), { note: 'Again' }),
        409,
        'ALREADY_DEFAULTED',
      );
      const { rows } = await pool.query<{
        kind: string;
        payload: { reason: string };
      }>(
        `SELECT kind, payload FROM notifications
         WHERE user_id = $1 AND circle_id = $2 AND kind = 'default_marked'`,
        [m1.id, circle.id],
      );
      expect(rows[0].payload.reason).toBe('Did not pay after two reminders');
    });

    it('the evidence pack is a PDF whose fingerprint is on the record', async () => {
      await expectError(
        as(m2).get(`/circles/${circle.id}/members/${m1.id}/evidence-pack`),
        403,
        'FORBIDDEN_ROLE',
      );
      const res = await pack(org, m1).expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      const pdf = res.body as Buffer;
      expect(pdf.subarray(0, 4).toString()).toBe('%PDF');
      const { rows } = await pool.query<{
        subject_user_id: string;
        payload: { sha256: string };
      }>(
        `SELECT subject_user_id, payload FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'evidence_pack_issued'`,
        [circle.id],
      );
      expect(rows).toHaveLength(1);
      expect(rows[0].subject_user_id).toBe(m1.id);
      expect(rows[0].payload.sha256).toBe(
        createHash('sha256').update(pdf).digest('hex'),
      );
      const told = await pool.query(
        `SELECT 1 FROM notifications
         WHERE user_id = $1 AND circle_id = $2 AND kind = 'evidence_pack_issued'`,
        [m1.id, circle.id],
      );
      expect(told.rowCount).toBe(1);
      // a member may print their own record
      await pack(m1, m1).expect(200);
    });

    it('a default is withdrawn with a reason, never edited', async () => {
      const [d] = await defaultsOf(m1);
      await as(org)
        .post(`/circles/${circle.id}/defaults/${d.entryId}/withdraw`, {
          reason: 'Paid in cash on Friday',
        })
        .expect(200);
      expect(await defaultsOf(m1)).toEqual([]);
      await expectError(
        as(org).post(`/circles/${circle.id}/defaults/${d.entryId}/withdraw`, {
          reason: 'Again',
        }),
        409,
        'ENTRY_CORRECTED',
      );
      const { rows } = await pool.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'default_marked'`,
        [circle.id],
      );
      expect(rows[0].n).toBe(1);
    });

    it('after a cycle closes unpaid, the default can be marked again', async () => {
      const e = (await detail(org, circle.id)).current!.members.find(
        (x) => x.userId === m2.id,
      )!;
      await as(org)
        .post(
          `/circles/${circle.id}/contributions/${e.contributionEntryId}/verify`,
        )
        .expect(201);
      await as(org)
        .post(`/circles/${circle.id}/cycles/1/close`, { acknowledgeUnpaid: 1 })
        .expect(200);
      await as(org)
        .post(url(1, m1), { note: 'Still unpaid at close' })
        .expect(200);
      expect(await defaultsOf(m1)).toHaveLength(1);
    });
  });
});
