import { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { StaffAccountsService } from './../src/admin/staff-accounts.service';
import type { StaffRole } from './../src/admin/staff-auth';
import { totpAt, totpStep } from './../src/admin/totp';
import { addDays, localDate } from './../src/circles/domain/schedule';
import {
  RecordingSender,
  TestUser,
  createTestApp,
  registerUser,
  signAgreement,
} from './support/app';
import { TestDatabase, createTestDatabase } from './support/test-db';

interface Signal {
  id: string;
  rule: string;
  severity: 'low' | 'medium' | 'high';
  subject: { type: 'user' | 'circle'; id: string; name: string | null };
  details: Record<string, unknown>;
  status: string;
}
interface Queue {
  open: { high: number; medium: number; low: number };
  signals: Signal[];
}

/** Smallest valid JPEG header; the fake identity vendor never looks inside. */
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(64),
]);

/** C3 fraud rules v1 (CF-OP-02): patterns become signals for staff, nothing more. */
describe('Fraud rules v1 (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let sender: RecordingSender;
  let pool: Pool;
  let org: TestUser;
  let amaya: TestUser;
  let bimal: TestUser;
  let chamari: TestUser;
  let dilan: TestUser;
  let bigCircleId: string;
  let runningId: string;
  const savedUrl = process.env.DATABASE_URL;
  const http = () => request(app.getHttpServer());
  const PASSWORD = 'correct-horse-battery';
  const firstDue = addDays(localDate(new Date()), 10);
  const staffSecrets: Partial<Record<StaffRole, string>> = {};

  async function staff(role: StaffRole): Promise<{ Authorization: string }> {
    const email = `${role}@payandsave.test`;
    if (!staffSecrets[role]) {
      const created = await app
        .get(StaffAccountsService)
        .create({ email, name: `${role} person`, role, password: PASSWORD });
      staffSecrets[role] = created.secret;
    }
    await pool.query(
      'UPDATE staff_accounts SET totp_last_step = 0 WHERE email = $1',
      [email],
    );
    const code = totpAt(staffSecrets[role], totpStep(new Date()));
    const res = await http()
      .post('/admin/auth/login')
      .send({ email, password: PASSWORD, code })
      .expect(200);
    return { Authorization: `Bearer ${(res.body as { token: string }).token}` };
  }

  const createCircle = (u: TestUser, over: Record<string, unknown> = {}) =>
    http()
      .post('/circles')
      .set(u.auth)
      .send({
        name: 'Office seettu',
        contributionMinor: 100_000,
        interval: 'monthly',
        turnRule: 'fixed',
        plannedCycles: 3,
        firstDueDate: firstDue,
        ...over,
      })
      .expect(201)
      .then((r) => r.body as { id: string; joinCode: string });

  // Sign in before building a request: supertest closes the shared server
  // when a request ends, so requests must not overlap.
  const scan = async () => {
    const admin = await staff('admin');
    const res = await http()
      .post('/admin/risk-signals/scan')
      .set(admin)
      .expect(200);
    return res.body as { raised: Record<string, number> };
  };

  const queue = async (status = 'open') => {
    const reviewer = await staff('reviewer');
    const res = await http()
      .get(`/admin/risk-signals?status=${status}`)
      .set(reviewer)
      .expect(200);
    return res.body as Queue;
  };

  const find = (q: Queue, rule: string, subjectId: string) =>
    q.signals.find((s) => s.rule === rule && s.subject.id === subjectId);

  const report = (by: TestUser, targetUserId: string) =>
    http()
      .post('/reports')
      .set(by.auth)
      .send({ targetUserId, reason: 'scam' })
      .expect(201);

  beforeAll(async () => {
    db = await createTestDatabase(savedUrl as string);
    process.env.DATABASE_URL = db.url;
    pool = new Pool({ connectionString: db.url });
    ({ app, sender } = await createTestApp());
    org = await registerUser(app, sender, 1, 'Kamala Silva');
    amaya = await registerUser(app, sender, 2, 'Amaya Perera');
    bimal = await registerUser(app, sender, 3, 'Bimal Fernando');
    chamari = await registerUser(app, sender, 4, 'Chamari Jayasinghe');
    dilan = await registerUser(app, sender, 5, 'Dilan Wickrama');
    for (const u of [amaya, bimal])
      await pool.query(
        `INSERT INTO pals (user_low, user_high)
         VALUES (LEAST($1::uuid, $2::uuid), GREATEST($1::uuid, $2::uuid))`,
        [org.id, u.id],
      );
    for (const u of [org, amaya, bimal])
      await http()
        .post('/users/me/payout-methods')
        .set(u.auth)
        .send({ kind: 'cash', note: 'Hand it to me' })
        .expect(201);

    // 1. A new, verified account organizes a LKR 150,000 pot.
    await http()
      .post('/users/me/kyc')
      .set(org.auth)
      .attach('nicFront', JPEG, 'front.jpg')
      .attach('nicBack', JPEG, 'back.jpg')
      .attach('selfie', JPEG, 'selfie.jpg')
      .expect(200);
    bigCircleId = (
      await createCircle(org, {
        name: 'Big seettu',
        contributionMinor: 5_000_000,
      })
    ).id;

    // 2. A running circle where Amaya receives the first pot.
    const running = await createCircle(org, { name: 'Market seettu' });
    runningId = running.id;
    for (const u of [amaya, bimal])
      await http()
        .post('/circles/join')
        .set(u.auth)
        .send({ code: running.joinCode })
        .expect(200);
    await signAgreement(app, runningId, [org.auth, amaya.auth, bimal.auth]);
    await http()
      .post(`/circles/${runningId}/start`)
      .set(org.auth)
      .send({ order: [amaya.id, org.id, bimal.id] })
      .expect(200);

    // 3. Third circle in a week.
    await createCircle(org, { name: 'Third seettu' });
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    process.env.DATABASE_URL = savedUrl;
    await db?.drop();
  });

  it('only reviewers read signals and only admins run the rules by hand', async () => {
    const support = await staff('support');
    await http().get('/admin/risk-signals').set(support).expect(403);
    const reviewer = await staff('reviewer');
    await http().post('/admin/risk-signals/scan').set(reviewer).expect(403);
    await http().get('/admin/risk-signals').set(org.auth).expect(401);
  });

  it('raises each pattern once, with ids and numbers only', async () => {
    // The payee adds a new way to be paid while she receives the open cycle.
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
    ).body as { methods: { id: string }[] };
    await http()
      .put(`/circles/${runningId}/payout-methods`)
      .set(amaya.auth)
      .send({
        methodIds: methods.methods.map((m) => m.id),
        preferredId: methods.methods[0].id,
      })
      .expect(200);

    // Two people show the same bank reference.
    for (const u of [org, bimal])
      await http()
        .post(`/circles/${runningId}/contributions`)
        .set(u.auth)
        .send({
          cycleNumber: 1,
          method: 'bank_transfer',
          receiptReference: u === org ? 'TXN-998877' : 'txn 998877',
          clientEntryId: randomUUID(),
        })
        .expect(201);

    // Three different people report the organizer.
    for (const u of [amaya, bimal, chamari]) await report(u, org.id);

    const { raised } = await scan();
    expect(raised).toEqual({
      new_organizer_big_pot: 1,
      payout_change_active: 1,
      many_reports: 1,
      organizer_velocity: 1,
      reused_receipt_reference: 1,
    });

    const q = await queue();
    expect(q.open).toEqual({ high: 3, medium: 2, low: 0 });
    // high first
    expect(q.signals.map((s) => s.severity)).toEqual([
      'high',
      'high',
      'high',
      'medium',
      'medium',
    ]);
    expect(find(q, 'new_organizer_big_pot', bigCircleId)).toMatchObject({
      severity: 'medium', // the organizer is verified
      subject: { type: 'circle', name: 'Big seettu' },
      details: {
        organizerId: org.id,
        organizerKycTier: 1,
        accountAgeDays: 0,
        potPerTurn: { count: 3, unitMinor: 5_000_000, totalMinor: 15_000_000 },
      },
    });
    expect(find(q, 'payout_change_active', amaya.id)).toMatchObject({
      severity: 'high',
      details: { changes: 1, circleIds: [runningId], receivesOpenCycle: true },
    });
    expect(find(q, 'many_reports', org.id)).toMatchObject({
      severity: 'high',
      subject: { type: 'user', name: 'Kamala Silva' },
      details: { reporters: 3, reasons: ['scam'] },
    });
    expect(find(q, 'organizer_velocity', org.id)).toMatchObject({
      severity: 'medium',
      details: { circles: 3, windowDays: 7 },
    });
    expect(find(q, 'reused_receipt_reference', bimal.id)).toMatchObject({
      severity: 'high',
      details: { otherPeople: true },
    });

    // nothing that identifies a person beyond an id
    const text = JSON.stringify(q.signals.map((s) => s.details));
    for (const secret of ['0771100', '901230', '0012345678', '998877'])
      expect(text).not.toContain(secret);

    // the next scan finds nothing new
    expect(Object.values((await scan()).raised)).toEqual([0, 0, 0, 0, 0]);
  });

  it('dismissed stays dismissed until there is new evidence', async () => {
    const reviewer = await staff('reviewer');
    const signal = find(await queue(), 'many_reports', org.id)!;
    await http()
      .post(`/admin/risk-signals/${signal.id}/resolve`)
      .set(reviewer)
      .send({ status: 'dismissed', resolution: 'Family dispute, not fraud' })
      .expect(204);
    await http()
      .post(`/admin/risk-signals/${signal.id}/resolve`)
      .set(reviewer)
      .send({ status: 'actioned', resolution: 'Second try' })
      .expect(409);

    expect((await scan()).raised.many_reports).toBe(0);
    const dismissed = await queue('dismissed');
    expect(dismissed.signals).toEqual([
      expect.objectContaining({ id: signal.id, status: 'dismissed' }),
    ]);

    // a fourth person reports: new evidence, new signal
    await report(dilan, org.id);
    expect((await scan()).raised.many_reports).toBe(1);
    expect(find(await queue(), 'many_reports', org.id)).toMatchObject({
      details: { reporters: 4 },
    });
  });

  it('every read, decision and manual scan is in the audit log', async () => {
    const { rows } = await pool.query<{ action: string; n: number }>(
      `SELECT action, count(*)::int AS n FROM admin_access_log
       WHERE action LIKE 'risk.%' GROUP BY action`,
    );
    const actions = Object.fromEntries(rows.map((r) => [r.action, r.n]));
    expect(actions['risk.queue']).toBeGreaterThan(0);
    expect(actions['risk.scan']).toBeGreaterThan(0);
    expect(actions['risk.dismiss']).toBe(1);

    const signal = (await queue()).signals[0];
    const admin = await staff('admin');
    const audit = (
      await http()
        .get(`/admin/audit?targetType=risk_signal&targetId=${signal.id}`)
        .set(admin)
        .expect(200)
    ).body as { entries: { action: string }[] };
    expect(audit.entries.map((e) => e.action)).toContain('risk.queue');
  });
});
