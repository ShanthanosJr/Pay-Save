import { randomUUID } from 'node:crypto';
import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { addDays, localDate } from './../src/circles/domain/schedule';
import {
  RecordingSender,
  ageForNic,
  createTestApp,
  signAgreement,
  verifyPhone,
} from './support/app';
import { TestDatabase, createTestDatabase } from './support/test-db';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import { LedgerExportService } from './../src/ledger-export/ledger-export.service';
import type {
  ExportObject,
  LedgerExportStore,
} from './../src/ledger-export/ledger-export.store';

interface User {
  id: string;
  name: string;
  nic: string;
  phone: string;
  auth: { Authorization: string };
}

interface Detail {
  id: string;
  joinCode: string;
  status: string;
  largeCircle: boolean;
  members: { userId: string; kycTier: number }[];
  setup: {
    canStart: boolean;
    membersMissingAgreement: string[];
    membersNeedingVerification: string[];
  };
  agreement: {
    termsHash: string;
    signedUserIds: string[];
    signedByMe: boolean;
  };
  cycles: {
    number: number;
    recipientUserId: string;
    payoutConfirmedAt: string | null;
  }[];
}

const PASSWORD = 'Passw0rdTest';
/** Smallest valid JPEG header; the fake identity vendor never looks inside. */
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(64),
]);

/** C1 trust foundation: identity, agreements, payout safety, reports, deletion. */
describe('Trust foundation (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let sender: RecordingSender;
  let pool: Pool;
  const savedUrl = process.env.DATABASE_URL;
  const http = () => request(app.getHttpServer());
  let seq = 0;

  let org: User;
  let amaya: User;
  let bimal: User;

  async function register(name: string, withCash = true): Promise<User> {
    seq += 1;
    const n = String(seq).padStart(2, '0');
    const phone = `07744000${n}`;
    const nic = `8620000${n}V`;
    const token = await verifyPhone(app, sender, phone);
    const res = await http()
      .post('/auth/register')
      .send({
        fullName: name,
        age: ageForNic(nic),
        nic,
        phone,
        email: `t${n}@trust.e2e.test`,
        password: PASSWORD,
        phoneVerificationToken: token,
      })
      .expect(201);
    const b = res.body as { accessToken: string; user: { id: string } };
    const auth = { Authorization: `Bearer ${b.accessToken}` };
    if (withCash)
      await http()
        .post('/users/me/payout-methods')
        .set(auth)
        .send({ kind: 'cash', note: 'Hand it to me' })
        .expect(201);
    return { id: b.user.id, name, nic, phone, auth };
  }

  const makePals = (a: User, b: User) =>
    pool.query(
      `INSERT INTO pals (user_low, user_high)
       VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid))`,
      [a.id, b.id],
    );

  const verifyIdentity = (u: User) =>
    http()
      .post('/users/me/kyc')
      .set(u.auth)
      .attach('nicFront', JPEG, 'front.jpg')
      .attach('nicBack', JPEG, 'back.jpg')
      .attach('selfie', JPEG, 'selfie.jpg');

  const firstDue = addDays(localDate(new Date()), 10);

  function createCircle(u: User, over: Record<string, unknown> = {}) {
    return http()
      .post('/circles')
      .set(u.auth)
      .send({
        name: 'Office seettu',
        contributionMinor: 500_000,
        interval: 'monthly',
        turnRule: 'fixed',
        plannedCycles: 3,
        firstDueDate: firstDue,
        ...over,
      });
  }

  async function draftWith(owner: User, others: User[], over = {}) {
    const circle = (await createCircle(owner, over).expect(201)).body as Detail;
    for (const p of others)
      await http()
        .post('/circles/join')
        .set(p.auth)
        .send({ code: circle.joinCode })
        .expect(200);
    return circle;
  }

  const detail = async (u: User, id: string) =>
    (await http().get(`/circles/${id}`).set(u.auth).expect(200)).body as Detail;

  beforeAll(async () => {
    db = await createTestDatabase(savedUrl as string);
    process.env.DATABASE_URL = db.url;
    pool = new Pool({ connectionString: db.url });
    ({ app, sender } = await createTestApp());
    org = await register('Kamala Silva');
    amaya = await register('Amaya Perera');
    bimal = await register('Bimal Fernando');
    for (const p of [amaya, bimal]) await makePals(org, p);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    process.env.DATABASE_URL = savedUrl;
    await db?.drop();
  });

  describe('identity', () => {
    it('rejects an age that the NIC contradicts, and stores the NIC birth date', async () => {
      const phone = '0774499001';
      const nic = '862009901V';
      const token = await verifyPhone(app, sender, phone);
      const body = {
        fullName: 'Wrong Age',
        nic,
        phone,
        email: 'wrongage@trust.e2e.test',
        password: PASSWORD,
        phoneVerificationToken: token,
      };
      const bad = await http()
        .post('/auth/register')
        .send({ ...body, age: ageForNic(nic) - 5 })
        .expect(400);
      expect(bad.body).toMatchObject({
        code: 'NIC_AGE_MISMATCH',
        ageFromNic: ageForNic(nic),
      });
      const ok = await http()
        .post('/auth/register')
        .send({ ...body, age: ageForNic(nic) })
        .expect(201);
      const { rows } = await pool.query<{ birth_date: string }>(
        `SELECT to_char(birth_date, 'YYYY-MM-DD') AS birth_date FROM users WHERE id = $1`,
        [(ok.body as { user: { id: string } }).user.id],
      );
      expect(rows[0].birth_date).toBe('1986-07-18');
    });

    it('verifies a person with NIC photos and a selfie, once', async () => {
      const before = (
        await http().get('/users/me/kyc').set(org.auth).expect(200)
      ).body as { tier: number; available: boolean; attemptsLeft: number };
      expect(before).toMatchObject({
        tier: 0,
        available: true,
        attemptsLeft: 3,
      });

      await http()
        .post('/users/me/kyc')
        .set(org.auth)
        .attach('nicFront', JPEG, 'front.jpg')
        .expect(400)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'IMAGE_REQUIRED' }),
        );
      await http()
        .post('/users/me/kyc')
        .set(org.auth)
        .attach('nicFront', Buffer.from('not an image'), 'a.jpg')
        .attach('nicBack', JPEG, 'b.jpg')
        .attach('selfie', JPEG, 'c.jpg')
        .expect(415);

      const after = (await verifyIdentity(org).expect(200)).body as {
        tier: number;
        verifiedAt: string;
        lastCheck: { status: string };
      };
      expect(after.tier).toBe(1);
      expect(after.verifiedAt).toEqual(expect.any(String));
      expect(after.lastCheck.status).toBe('approved');
      const me = (await http().get('/users/me').set(org.auth).expect(200))
        .body as { kycTier: number };
      expect(me.kycTier).toBe(1);
      await verifyIdentity(org)
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'ALREADY_VERIFIED' }),
        );
      // no photos are kept, only the decision
      const { rows } = await pool.query(
        'SELECT status, provider FROM kyc_checks WHERE user_id = $1',
        [org.id],
      );
      expect(rows).toEqual([{ status: 'approved', provider: 'fake' }]);
    });
  });

  describe('circle rules', () => {
    it('refuses names that promise profit or returns', async () => {
      await createCircle(org, { name: 'Double your money seettu' })
        .expect(400)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'CIRCLE_NAME_NOT_ALLOWED' }),
        );
      await createCircle(org, { name: 'ලාභ සීට්ටුව' }).expect(400);
    });

    it('large circles need a verified organizer and verified early takers', async () => {
      const large = { contributionMinor: 2_000_000, plannedCycles: 6 };
      await createCircle(amaya, large)
        .expect(403)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'KYC_REQUIRED',
            requiredTier: 1,
          }),
        );
      const circle = await draftWith(org, [amaya, bimal], large);
      expect(circle.largeCircle).toBe(true);
      await signAgreement(app, circle.id, [org.auth, amaya.auth, bimal.auth]);

      await http()
        .post(`/circles/${circle.id}/start`)
        .set(org.auth)
        .send({ order: [amaya.id, org.id, bimal.id] })
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'KYC_REQUIRED_FOR_TURNS',
            userIds: [amaya.id],
          }),
        );
      await http()
        .post(`/circles/${circle.id}/start`)
        .set(org.auth)
        .send({ order: [org.id, amaya.id, bimal.id] })
        .expect(200);
    });

    it('a lottery in a large circle needs everyone verified', async () => {
      const circle = await draftWith(org, [amaya], {
        contributionMinor: 1_000_000,
        plannedCycles: 11,
        turnRule: 'lottery',
      });
      const d = await detail(org, circle.id);
      expect(d.setup.membersNeedingVerification).toEqual([amaya.id]);
      expect(d.setup.canStart).toBe(false);
    });
  });

  describe('circle agreement', () => {
    it('everyone signs the current terms before the circle starts', async () => {
      const circle = await draftWith(org, [amaya, bimal]);
      expect(circle.setup.canStart).toBe(false);

      await http()
        .post(`/circles/${circle.id}/agreement`)
        .set(amaya.auth)
        .send({ termsHash: 'a'.repeat(64) })
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'AGREEMENT_CHANGED',
            termsHash: circle.agreement.termsHash,
          }),
        );
      await signAgreement(app, circle.id, [org.auth, amaya.auth]);
      // signing twice records once
      await signAgreement(app, circle.id, [amaya.auth]);
      const { rows } = await pool.query(
        `SELECT 1 FROM ledger_entries WHERE circle_id = $1 AND entry_type = 'agreement_signed'`,
        [circle.id],
      );
      expect(rows).toHaveLength(2);

      await http()
        .post(`/circles/${circle.id}/start`)
        .set(org.auth)
        .send({ order: [org.id, amaya.id, bimal.id] })
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'AGREEMENT_NOT_SIGNED',
            userIds: [bimal.id],
          }),
        );

      // changing a term needs everyone to sign again
      await http()
        .patch(`/circles/${circle.id}`)
        .set(org.auth)
        .send({ collectionMode: 'via_organizer' })
        .expect(200);
      const changed = await detail(amaya, circle.id);
      expect(changed.agreement.termsHash).not.toBe(circle.agreement.termsHash);
      expect(changed.agreement.signedByMe).toBe(false);
      expect(changed.setup.membersMissingAgreement.sort()).toEqual(
        [org.id, amaya.id, bimal.id].sort(),
      );

      await signAgreement(app, circle.id, [org.auth, amaya.auth, bimal.auth]);
      expect((await detail(org, circle.id)).setup.canStart).toBe(true);
    });
  });

  describe('running circle', () => {
    let circleId: string;
    const base = () => `/circles/${circleId}`;
    const record = (u: User) =>
      http()
        .post(`${base()}/contributions`)
        .set(u.auth)
        .send({ cycleNumber: 1, method: 'cash', clientEntryId: randomUUID() })
        .expect(201);

    beforeAll(async () => {
      const circle = await draftWith(org, [amaya, bimal], {
        name: 'Market seettu',
      });
      circleId = circle.id;
      await signAgreement(app, circleId, [org.auth, amaya.auth, bimal.auth]);
      await http()
        .post(`${base()}/start`)
        .set(org.auth)
        .send({ order: [amaya.id, org.id, bimal.id] })
        .expect(200);
    });

    it('warns payers when the payee adds a new account mid-circle', async () => {
      const methods = (
        await http()
          .post('/users/me/payout-methods')
          .set(amaya.auth)
          .send({
            kind: 'bank_transfer',
            bankName: 'Bank of Ceylon',
            accountName: 'A Perera',
            accountNumber: '0012345678',
          })
          .expect(201)
      ).body as { methods: { id: string; kind: string }[] };
      const bank = methods.methods.find((m) => m.kind === 'bank_transfer')!;
      const cash = methods.methods.find((m) => m.kind === 'cash')!;
      await http()
        .put(`${base()}/payout-methods`)
        .set(amaya.auth)
        .send({ methodIds: [cash.id, bank.id], preferredId: bank.id })
        .expect(200);

      const payTo = (
        await http().get(`${base()}/pay-to`).set(bimal.auth).expect(200)
      ).body as {
        methods: { kind: string; recentlyAdded: boolean }[];
        recentChange: {
          previous: string[];
          added: string[];
          coolingUntil: string;
        } | null;
      };
      expect(payTo.recentChange).toMatchObject({
        previous: [expect.any(String)],
        added: [expect.stringContaining('5678')],
      });
      expect(
        Date.parse(payTo.recentChange!.coolingUntil) - Date.now(),
      ).toBeGreaterThan(47 * 3_600_000);
      expect(
        Object.fromEntries(payTo.methods.map((m) => [m.kind, m.recentlyAdded])),
      ).toEqual({ bank_transfer: true, cash: false });

      const inbox = (
        await http().get('/notifications').set(bimal.auth).expect(200)
      ).body as { items: { kind: string; payload: { userId: string } }[] };
      expect(
        inbox.items.find((n) => n.kind === 'payout_details_changed'),
      ).toMatchObject({ payload: { userId: amaya.id } });

      // re-sharing the same methods is not a change
      await http()
        .put(`${base()}/payout-methods`)
        .set(amaya.auth)
        .send({ methodIds: [cash.id, bank.id], preferredId: cash.id })
        .expect(200);
      const { rows } = await pool.query(
        'SELECT 1 FROM payout_share_changes WHERE circle_id = $1',
        [circleId],
      );
      expect(rows).toHaveLength(1);
    });

    it('the recipient confirms the pot reached them, once', async () => {
      const a = (await record(org)).body as { entry: { id: string } };
      const b = (await record(bimal)).body as { entry: { id: string } };
      for (const e of [a, b])
        await http()
          .post(`${base()}/contributions/${e.entry.id}/verify`)
          .set(org.auth)
          .expect(201);

      await http()
        .post(`${base()}/cycles/1/confirm-payout`)
        .set(amaya.auth)
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'CYCLE_NOT_CLOSED' }),
        );
      await http()
        .post(`${base()}/cycles/1/close`)
        .set(org.auth)
        .send({ acknowledgeUnpaid: 0 })
        .expect(200);
      await http()
        .post(`${base()}/cycles/1/confirm-payout`)
        .set(bimal.auth)
        .expect(403);
      const confirmed = (
        await http()
          .post(`${base()}/cycles/1/confirm-payout`)
          .set(amaya.auth)
          .expect(200)
      ).body as Detail;
      expect(confirmed.cycles[0].payoutConfirmedAt).toEqual(expect.any(String));
      await http()
        .post(`${base()}/cycles/1/confirm-payout`)
        .set(amaya.auth)
        .expect(409);

      const { rows } = await pool.query<{ amount_minor: string }>(
        `SELECT amount_minor FROM ledger_entries
         WHERE circle_id = $1 AND entry_type = 'payout_confirmed'`,
        [circleId],
      );
      expect(rows).toEqual([{ amount_minor: '1000000' }]);
      const inbox = (
        await http().get('/notifications').set(org.auth).expect(200)
      ).body as { items: { kind: string }[] };
      expect(inbox.items.map((n) => n.kind)).toContain('payout_confirmed');
    });

    it('members in a running circle cannot delete their account', async () => {
      await http()
        .post('/users/me/delete')
        .set(amaya.auth)
        .send({ password: PASSWORD })
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'ACCOUNT_HAS_CIRCLES',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            circles: expect.arrayContaining([
              { id: circleId, name: 'Market seettu' },
            ]),
          }),
        );
    });
  });

  describe('reports', () => {
    it('members can report a person or a circle they know, once', async () => {
      await http()
        .post('/reports')
        .set(amaya.auth)
        .send({
          targetUserId: bimal.id,
          reason: 'pay_outside',
          details: 'Asked me to pay his wife',
        })
        .expect(201);
      await http()
        .post('/reports')
        .set(amaya.auth)
        .send({ targetUserId: bimal.id, reason: 'scam' })
        .expect(409);
      await http()
        .post('/reports')
        .set(amaya.auth)
        .send({ targetUserId: amaya.id, reason: 'scam' })
        .expect(400);
      await http()
        .post('/reports')
        .set(amaya.auth)
        .send({ reason: 'scam' })
        .expect(400);
      await http()
        .post('/reports')
        .set(amaya.auth)
        .send({ targetUserId: bimal.id, reason: 'not-a-reason' })
        .expect(400);

      const circle = await draftWith(org, []);
      await http()
        .post('/reports')
        .set(bimal.auth)
        .send({ targetCircleId: circle.id, reason: 'pyramid' })
        .expect(404);
      await http()
        .post('/reports')
        .set(org.auth)
        .send({ targetCircleId: circle.id, reason: 'other' })
        .expect(201);
    });
  });

  describe('my data', () => {
    it('exports everything held about me', async () => {
      const res = await http()
        .get('/users/me/export')
        .set(amaya.auth)
        .expect(200);
      expect(res.headers['content-disposition']).toContain('attachment');
      const data = JSON.parse(res.text) as {
        profile: { nic: string; phone: string; kycTier: number };
        circles: unknown[];
        ledgerEntries: { type: string }[];
        payoutMethods: unknown[];
        reportsMade: unknown[];
      };
      expect(data.profile).toMatchObject({
        nic: amaya.nic,
        phone: '+94774400002',
        kycTier: 0,
      });
      expect(data.circles.length).toBeGreaterThan(0);
      expect(data.ledgerEntries.map((e) => e.type)).toContain(
        'agreement_signed',
      );
      expect(data.payoutMethods).toHaveLength(2);
      expect(data.reportsMade).toHaveLength(1);
    });

    it('deletes an account, leaving its draft circles and keeping shared records', async () => {
      const eranga = await register('Eranga Jay');
      await makePals(org, eranga);
      const draft = await draftWith(org, [eranga]);

      await http()
        .post('/users/me/delete')
        .set(eranga.auth)
        .send({ password: 'wrong-password' })
        .expect(403);
      await http()
        .post('/users/me/delete')
        .set(eranga.auth)
        .send({ password: PASSWORD })
        .expect(204);

      const after = await detail(org, draft.id);
      expect(after.members.map((m) => m.userId)).toEqual([org.id]);
      const { rows } = await pool.query<{
        display_name: string;
        email: string | null;
        nic_hash: string | null;
        phone_hash: string;
        deleted_at: Date | null;
      }>(
        'SELECT display_name, email, nic_hash, phone_hash, deleted_at FROM users WHERE id = $1',
        [eranga.id],
      );
      expect(rows[0]).toMatchObject({
        display_name: 'Deleted member',
        email: null,
        nic_hash: null,
        phone_hash: `deleted:${eranga.id}`,
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        deleted_at: expect.any(Date),
      });
      const { rows: entries } = await pool.query(
        `SELECT entry_type FROM ledger_entries WHERE subject_user_id = $1 ORDER BY seq`,
        [eranga.id],
      );
      expect(entries.map((e: { entry_type: string }) => e.entry_type)).toEqual([
        'member_added',
        'member_removed',
      ]);
      await http()
        .post('/auth/login')
        .send({ identifier: eranga.phone, password: PASSWORD })
        .expect(401);
      // the same person can come back with the same NIC (the OTP cooldown
      // still applies to the old number, so they use a new one here)
      const again = await verifyPhone(app, sender, '0774499003');
      await http()
        .post('/auth/register')
        .send({
          fullName: 'Eranga Jay',
          age: ageForNic(eranga.nic),
          nic: eranga.nic,
          phone: '0774499003',
          email: 'eranga.again@trust.e2e.test',
          password: PASSWORD,
          phoneVerificationToken: again,
        })
        .expect(201);
    });
  });

  describe('cancel a draft circle', () => {
    it('lets the organizer call off a draft, then delete their account', async () => {
      const host = await register('Hasini Organiser');
      const guest = await register('Gayan Member');
      const invitee = await register('Iresha Invitee');
      await makePals(host, guest);
      await makePals(host, invitee);
      const draft = await draftWith(host, [guest]);
      await http()
        .post(`/circles/${draft.id}/invitations`)
        .set(host.auth)
        .send({ userIds: [invitee.id] })
        .expect((r) => expect([200, 201]).toContain(r.status));

      // the organizer of a draft could not delete their account before
      await http()
        .post('/users/me/delete')
        .set(host.auth)
        .send({ password: PASSWORD })
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'ACCOUNT_HAS_CIRCLES' }),
        );
      // members cannot cancel
      await http()
        .post(`/circles/${draft.id}/cancel`)
        .set(guest.auth)
        .expect(403);
      await http()
        .post(`/circles/${draft.id}/cancel`)
        .set(host.auth)
        .expect(204);

      // gone for everyone, including from the lists and by join code
      for (const u of [host, guest]) {
        await http().get(`/circles/${draft.id}`).set(u.auth).expect(404);
        const list = (await http().get('/circles').set(u.auth).expect(200))
          .body as { circles: { id: string }[] };
        expect(list.circles.map((c) => c.id)).not.toContain(draft.id);
      }
      const third = await register('Tharindu Late');
      await makePals(host, third);
      await http()
        .post('/circles/join')
        .set(third.auth)
        .send({ code: draft.joinCode })
        .expect(409);
      const inv = await pool.query<{ status: string }>(
        'SELECT status FROM circle_invitations WHERE circle_id = $1',
        [draft.id],
      );
      expect(inv.rows.map((r) => r.status)).toEqual(['cancelled']);
      const { rows } = await pool.query<{ status: string }>(
        'SELECT status FROM circles WHERE id = $1',
        [draft.id],
      );
      expect(rows[0].status).toBe('cancelled');
      const entries = await pool.query<{ entry_type: string }>(
        'SELECT entry_type FROM ledger_entries WHERE circle_id = $1 ORDER BY seq',
        [draft.id],
      );
      expect(entries.rows.at(-1)?.entry_type).toBe('circle_cancelled');
      const note = await pool.query<{ kind: string }>(
        'SELECT kind FROM notifications WHERE user_id = $1 AND circle_id = $2',
        [guest.id, draft.id],
      );
      expect(note.rows.map((r) => r.kind)).toContain('circle_cancelled');
      const chain = await pool.query<{ seq: string | null }>(
        'SELECT ledger_chain_break($1) AS seq',
        [draft.id],
      );
      expect(chain.rows[0].seq).toBeNull();

      await http()
        .post('/users/me/delete')
        .set(host.auth)
        .send({ password: PASSWORD })
        .expect(204);
    });

    it('refuses to cancel a circle that has started', async () => {
      // started by the 'running circle' tests above
      const { rows } = await pool.query<{ id: string }>(
        `SELECT c.id FROM circles c JOIN circle_members m ON m.circle_id = c.id
         WHERE c.status = 'active' AND m.user_id = $1 AND m.role = 'organizer' LIMIT 1`,
        [org.id],
      );
      await http()
        .post(`/circles/${rows[0].id}/cancel`)
        .set(org.auth)
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'CIRCLE_ALREADY_STARTED' }),
        );
    });
  });

  describe('suspension', () => {
    it('a suspended person cannot sign in or register again with their NIC', async () => {
      await pool.query(
        `UPDATE users SET suspended_at = now(), refresh_token_hash = NULL WHERE id = $1`,
        [bimal.id],
      );
      await pool.query(
        `INSERT INTO banned_identities (nic_hash, user_id, reason)
         SELECT nic_hash, id, 'Collected a pot and disappeared' FROM users WHERE id = $1`,
        [bimal.id],
      );
      await http()
        .post('/auth/login')
        .send({ identifier: bimal.phone, password: PASSWORD })
        .expect(403)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' }),
        );
      const token = await verifyPhone(app, sender, '0774499002');
      await http()
        .post('/auth/register')
        .send({
          fullName: 'New Name',
          age: ageForNic(bimal.nic),
          nic: bimal.nic,
          phone: '0774499002',
          email: 'newname@trust.e2e.test',
          password: PASSWORD,
          phoneVerificationToken: token,
        })
        .expect(403)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' }),
        );
    });
  });

  describe('nightly ledger export', () => {
    class MemoryStore implements LedgerExportStore {
      readonly location = 'memory://test';
      objects = new Map<string, ExportObject>();
      put(o: ExportObject) {
        this.objects.set(o.key, o);
        return Promise.resolve();
      }
    }
    // "now" is tomorrow, so today counts as the last finished day
    const tomorrow = { now: () => new Date(Date.now() + 86_400_000) };

    interface Line {
      id: string;
      circleId: string;
      cycleId: string | null;
      subjectUserId: string | null;
      actorUserId: string;
      type: string;
      amountMinor: string | null;
      method: string | null;
      provider: string | null;
      receiptReference: string | null;
      reference: string;
      targetEntryId: string | null;
      payload: string;
      createdAt: string;
      prevHash: string;
      hash: string;
    }
    // concat_ws('|', ...) skips nulls, exactly like the database trigger
    const rehash = (l: Line) =>
      createHash('sha256')
        .update(
          [
            l.prevHash,
            l.id,
            l.circleId,
            l.cycleId,
            l.subjectUserId,
            l.actorUserId,
            l.type,
            l.amountMinor,
            l.method,
            l.reference,
            l.targetEntryId,
            l.createdAt,
            l.payload,
            l.provider,
            l.receiptReference,
          ]
            .filter((v) => v !== null)
            .join('|'),
        )
        .digest('hex');

    it('writes a self-verifiable day file and manifest, once per day', async () => {
      const store = new MemoryStore();
      const job = new LedgerExportService(pool, store, tomorrow);
      const results = await job.runPending();
      expect(results).toHaveLength(1);
      const [r] = results;
      const total = await pool.query<{ n: string }>(
        'SELECT count(*) AS n FROM ledger_entries',
      );
      expect(r.entryCount).toBe(Number(total.rows[0].n));
      expect(r.brokenCircles).toEqual([]);

      const file = store.objects.get(r.entriesKey)!;
      expect(createHash('sha256').update(file.body).digest('hex')).toBe(
        file.sha256,
      );
      const lines = gunzipSync(file.body)
        .toString('utf8')
        .trim()
        .split('\n')
        .map((x) => JSON.parse(x) as Line);
      expect(lines).toHaveLength(r.entryCount);
      for (const l of lines) expect(rehash(l)).toBe(l.hash);
      // people appear only as ids
      expect(file.body.toString('latin1')).not.toContain('Kamala');
      expect(gunzipSync(file.body).toString('utf8')).not.toContain('Kamala');

      const manifest = JSON.parse(
        store.objects.get(r.manifestKey)!.body.toString('utf8'),
      ) as {
        day: string;
        entries: { count: number; sha256: string };
        chainHeads: { circleId: string; hash: string }[];
        integrity: { checkedCircles: number; broken: unknown[] };
      };
      expect(manifest.entries).toMatchObject({
        count: r.entryCount,
        sha256: file.sha256,
      });
      expect(manifest.chainHeads.length).toBe(
        manifest.integrity.checkedCircles,
      );

      const row = await pool.query<{ state: string; location: string }>(
        'SELECT state, location FROM ledger_exports WHERE day = $1',
        [r.day],
      );
      expect(row.rows[0]).toEqual({ state: 'done', location: 'memory://test' });
      // a second container, or a second run, finds nothing to do
      expect(await job.runPending()).toEqual([]);
    });

    it('records a failed upload and retries it the next run', async () => {
      const day = '2020-01-01';
      const failing: LedgerExportStore = {
        location: 'memory://down',
        put: () => Promise.reject(new Error('bucket unreachable')),
      };
      expect(
        await new LedgerExportService(pool, failing, tomorrow).exportDay(day),
      ).toBeNull();
      const failed = await pool.query<{ state: string; error: string }>(
        'SELECT state, error FROM ledger_exports WHERE day = $1',
        [day],
      );
      expect(failed.rows[0]).toEqual({
        state: 'failed',
        error: 'bucket unreachable',
      });
      const ok = await new LedgerExportService(
        pool,
        new MemoryStore(),
        tomorrow,
      ).exportDay(day);
      expect(ok?.entryCount).toBe(0);
    });

    it('reports a circle whose chain was changed behind the triggers', async () => {
      const victim = await draftWith(org, []);
      // a direct edit only a database superuser could make
      await pool.query('ALTER TABLE ledger_entries DISABLE TRIGGER USER');
      await pool.query(
        `UPDATE ledger_entries SET payload = '{"forged":true}'
         WHERE id = (SELECT id FROM ledger_entries WHERE circle_id = $1 ORDER BY seq LIMIT 1)`,
        [victim.id],
      );
      await pool.query('ALTER TABLE ledger_entries ENABLE TRIGGER USER');

      const store = new MemoryStore();
      const job = new LedgerExportService(pool, store, tomorrow);
      await pool.query('DELETE FROM ledger_exports');
      const [r] = await job.runPending();
      expect(r.brokenCircles.map((b) => b.circleId)).toEqual([victim.id]);
    });
  });
});
