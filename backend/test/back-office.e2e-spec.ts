import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { StaffAccountsService } from './../src/admin/staff-accounts.service';
import type { StaffRole } from './../src/admin/staff-auth';
import { totpAt, totpStep } from './../src/admin/totp';
import { addDays, localDate } from './../src/circles/domain/schedule';
import { PlansService } from './../src/plans/plans.service';
import {
  RecordingSender,
  TestUser,
  createTestApp,
  registerUser,
} from './support/app';
import { TestDatabase, createTestDatabase } from './support/test-db';

interface StaffLogin {
  email: string;
  password: string;
  secret: string;
}

/** C3 part 1: plans and entitlements, promo codes, SMS quota, staff back office. */
describe('Back office and plans (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let sender: RecordingSender;
  let pool: Pool;
  let org: TestUser;
  let member: TestUser;
  const savedUrl = process.env.DATABASE_URL;
  const http = () => request(app.getHttpServer());
  const PASSWORD = 'correct-horse-battery';
  const firstDue = addDays(localDate(new Date()), 10);
  const staffAccounts: Partial<Record<StaffRole, StaffLogin>> = {};

  const createCircle = (
    u: TestUser,
    plannedCycles = 3,
    name = 'Office seettu',
  ) =>
    http().post('/circles').set(u.auth).send({
      name,
      contributionMinor: 100_000,
      interval: 'monthly',
      turnRule: 'fixed',
      plannedCycles,
      firstDueDate: firstDue,
    });

  async function staff(role: StaffRole): Promise<{ Authorization: string }> {
    let s = staffAccounts[role];
    if (!s) {
      const email = `${role}@payandsave.test`;
      const created = await app
        .get(StaffAccountsService)
        .create({ email, name: `${role} person`, role, password: PASSWORD });
      s = { email, password: PASSWORD, secret: created.secret };
      staffAccounts[role] = s;
    }
    // A code works once; these tests sign in many times within 30 s, so they
    // forget the last used step first. The replay rule has its own test.
    await pool.query(
      'UPDATE staff_accounts SET totp_last_step = 0 WHERE email = $1',
      [s.email],
    );
    const code = totpAt(s.secret, totpStep(new Date()));
    const res = await http()
      .post('/admin/auth/login')
      .send({ email: s.email, password: s.password, code })
      .expect(200);
    return { Authorization: `Bearer ${(res.body as { token: string }).token}` };
  }

  beforeAll(async () => {
    db = await createTestDatabase(savedUrl as string);
    process.env.DATABASE_URL = db.url;
    pool = new Pool({ connectionString: db.url });
    ({ app, sender } = await createTestApp());
    org = await registerUser(app, sender, 1, 'Kamala Silva');
    member = await registerUser(app, sender, 2, 'Amaya Perera');
    for (const u of [org, member])
      await http()
        .post('/users/me/payout-methods')
        .set(u.auth)
        .send({ kind: 'cash', note: 'Hand it to me' })
        .expect(201);
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    process.env.DATABASE_URL = savedUrl;
    await db?.drop();
  });

  describe('plans', () => {
    it('lists the plans with prices in minor units', async () => {
      const res = await http().get('/plans').set(org.auth).expect(200);
      expect(res.body).toMatchObject({
        plans: [
          {
            code: 'free',
            maxActiveCircles: 2,
            maxMembersPerCircle: 12,
            smsPerMonth: 20,
          },
          {
            code: 'pro',
            maxActiveCircles: null,
            priceMonthMinor: 49_000,
            priceYearMinor: 490_000,
          },
        ],
      });
    });

    it('shows limits without applying them while plan_limits is off', async () => {
      for (const n of [1, 2, 3])
        await createCircle(org, 3, `Circle ${n}`).expect(201);
      const me = await http().get('/users/me/plan').set(org.auth).expect(200);
      expect(me.body).toMatchObject({
        plan: { code: 'free' },
        source: 'free',
        until: null,
        enforced: false,
        usage: { activeCircles: 3 },
      });
    });

    it('applies the Free limits once the flag is on', async () => {
      await pool.query(
        `UPDATE feature_flags SET enabled = true WHERE key = 'plan_limits'`,
      );
      await createCircle(org)
        .expect(403)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'PLAN_LIMIT_CIRCLES',
            limit: 2,
            plan: 'free',
          }),
        );
      // a member with no circles can organize, but not past 12 members
      await createCircle(member, 13)
        .expect(403)
        .expect((r) =>
          expect(r.body).toMatchObject({
            code: 'PLAN_LIMIT_MEMBERS',
            limit: 12,
          }),
        );
      await createCircle(member, 12, 'Twelve').expect((r) =>
        // 12 members is allowed by the plan; the identity gate for large circles still applies
        expect(r.body).not.toMatchObject({ code: 'PLAN_LIMIT_MEMBERS' }),
      );
    });

    it('caps reminder texts at the organizer’s monthly quota', async () => {
      const plans = app.get(PlansService);
      const results: boolean[] = [];
      for (let i = 0; i < 21; i++)
        results.push(await plans.claimSms(member.id));
      expect(results.filter(Boolean)).toHaveLength(20);
      expect(results[20]).toBe(false);
      const me = await http()
        .get('/users/me/plan')
        .set(member.auth)
        .expect(200);
      expect(me.body).toMatchObject({
        usage: { smsThisMonth: 20, smsSkippedThisMonth: 1 },
      });
    });
  });

  describe('promo codes', () => {
    it('an admin creates a code; an organizer redeems it once and gets Pro', async () => {
      const admin = await staff('admin');
      await http()
        .post('/admin/promo-codes')
        .set(admin)
        .send({
          code: 'pilot2026',
          planCode: 'pro',
          days: 180,
          maxRedemptions: 5,
          note: 'Pilot organizers',
        })
        .expect(201);
      const res = await http()
        .post('/users/me/plan/promo')
        .set(org.auth)
        .send({ code: 'PILOT-2026' })
        .expect(200);
      expect(res.body).toMatchObject({
        plan: { code: 'pro' },
        source: 'promo',
        enforced: true,
      });
      const until = new Date((res.body as { until: string }).until).getTime();
      expect(until - Date.now()).toBeGreaterThan(179 * 86_400_000);
      await createCircle(org, 20, 'Big office circle').expect((r) =>
        expect(r.body).not.toMatchObject({ code: 'PLAN_LIMIT_CIRCLES' }),
      );
      await http()
        .post('/users/me/plan/promo')
        .set(org.auth)
        .send({ code: 'PILOT2026' })
        .expect(409)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'PROMO_ALREADY_REDEEMED' }),
        );
      await http()
        .post('/users/me/plan/promo')
        .set(member.auth)
        .send({ code: 'NOSUCHCODE' })
        .expect(404);
    });
  });

  describe('staff sign-in', () => {
    it('needs the password and a fresh code, and keeps staff and app tokens apart', async () => {
      const s = staffAccounts.admin!;
      const step = totpStep(new Date()) + 5; // far outside the window
      await http()
        .post('/admin/auth/login')
        .send({
          email: s.email,
          password: s.password,
          code: totpAt(s.secret, step),
        })
        .expect(401);
      await http()
        .post('/admin/auth/login')
        .send({ email: s.email, password: 'wrong-password', code: '000000' })
        .expect(401);
      // the code already used to sign in cannot be replayed
      const used = await pool.query<{ totp_last_step: string }>(
        'SELECT totp_last_step FROM staff_accounts WHERE email = $1',
        [s.email],
      );
      await http()
        .post('/admin/auth/login')
        .send({
          email: s.email,
          password: s.password,
          code: totpAt(s.secret, Number(used.rows[0].totp_last_step)),
        })
        .expect(401);

      await http().get('/admin/me').set(org.auth).expect(401);
      const admin = await staff('admin');
      await http().get('/users/me').set(admin).expect(401);
      const me = await http().get('/admin/me').set(admin).expect(200);
      expect(me.body).toMatchObject({ role: 'admin', email: s.email });
    });

    it('limits each role', async () => {
      const support = await staff('support');
      await http().get('/admin/kyc-checks').set(support).expect(403);
      await http()
        .post(`/admin/users/${member.id}/suspend`)
        .set(support)
        .send({ reason: 'testing roles' })
        .expect(403);
      const reviewer = await staff('reviewer');
      await http().get('/admin/kyc-checks').set(reviewer).expect(200);
      await http().get('/admin/promo-codes').set(reviewer).expect(403);
    });
  });

  describe('back office', () => {
    it('finds a person by phone and logs who looked', async () => {
      const support = await staff('support');
      const found = await http()
        .get('/admin/users')
        .query({ q: '077 110 0002' })
        .set(support)
        .expect(200);
      expect(
        (found.body as { users: { id: string }[] }).users.map((u) => u.id),
      ).toEqual([member.id]);
      const view = await http()
        .get(`/admin/users/${member.id}`)
        .set(support)
        .expect(200);
      expect(view.body).toMatchObject({
        id: member.id,
        phone: '+94771100002',
        nic: '*******02V',
        plan: { plan: { code: 'free' } },
      });
      const log = await pool.query<{ action: string }>(
        `SELECT action FROM admin_access_log WHERE target_id = $1 ORDER BY id`,
        [member.id],
      );
      expect(log.rows.map((r) => r.action)).toEqual([
        'user.search',
        'user.view',
      ]);
    });

    it('a reviewer approves an identity check waiting for review', async () => {
      const { rows } = await pool.query<{ id: string }>(
        `INSERT INTO kyc_checks (user_id, tier, provider, status, reasons, face_match_bp)
         VALUES ($1, 1, 'fake', 'needs_review', '{face_match_low}', 7800) RETURNING id`,
        [member.id],
      );
      const reviewer = await staff('reviewer');
      const queue = await http()
        .get('/admin/kyc-checks')
        .set(reviewer)
        .expect(200);
      expect(queue.body).toMatchObject({
        checks: [
          {
            id: rows[0].id,
            userId: member.id,
            reasons: ['face_match_low'],
            faceMatchBp: 7800,
          },
        ],
      });
      await http()
        .post(`/admin/kyc-checks/${rows[0].id}/decision`)
        .set(reviewer)
        .send({
          decision: 'approved',
          note: 'Selfie in poor light; NIC photo matches',
        })
        .expect(204);
      await http()
        .post(`/admin/kyc-checks/${rows[0].id}/decision`)
        .set(reviewer)
        .send({ decision: 'rejected', note: 'second decision' })
        .expect(409);
      const tier = await pool.query<{ kyc_tier: number }>(
        'SELECT kyc_tier FROM users WHERE id = $1',
        [member.id],
      );
      expect(tier.rows[0].kyc_tier).toBe(1);
    });

    it('a reviewer handles a report', async () => {
      await http()
        .post('/reports')
        .set(member.auth)
        .send({
          targetUserId: org.id,
          reason: 'pay_outside',
          details: 'Asked me to pay a different account',
        })
        .expect(201);
      const reviewer = await staff('reviewer');
      const queue = await http()
        .get('/admin/reports')
        .set(reviewer)
        .expect(200);
      const report = (
        queue.body as { reports: { id: string; targetUser: { id: string } }[] }
      ).reports[0];
      expect(report.targetUser.id).toBe(org.id);
      await http()
        .post(`/admin/reports/${report.id}/resolve`)
        .set(reviewer)
        .send({
          status: 'dismissed',
          resolution:
            'Organizer shared their own second account; members agreed',
        })
        .expect(204);
      const after = await http()
        .get('/admin/reports')
        .set(reviewer)
        .expect(200);
      expect((after.body as { reports: unknown[] }).reports).toHaveLength(0);
    });

    it('an admin grants and ends Pro, suspends and lifts — all in the audit log', async () => {
      const admin = await staff('admin');
      const granted = await http()
        .post(`/admin/users/${member.id}/plan-grants`)
        .set(admin)
        .send({ planCode: 'pro', days: 30, reason: 'Cooperative pilot' })
        .expect(201);
      const grantId = (granted.body as { grantId: string }).grantId;
      const person = await http()
        .get(`/admin/users/${member.id}`)
        .set(admin)
        .expect(200);
      expect(person.body).toMatchObject({
        grants: [
          { id: grantId, planCode: 'pro', source: 'staff', endedAt: null },
        ],
      });
      expect(granted.body).toMatchObject({
        plan: { plan: { code: 'pro' }, source: 'staff' },
      });
      await http()
        .post(`/admin/plan-grants/${grantId}/end`)
        .set(admin)
        .send({ reason: 'Refunded' })
        .expect(204);
      const plan = await http()
        .get('/users/me/plan')
        .set(member.auth)
        .expect(200);
      expect(plan.body).toMatchObject({ plan: { code: 'free' } });

      await http()
        .post(`/admin/users/${member.id}/suspend`)
        .set(admin)
        .send({ reason: 'Collected a pot and disappeared' })
        .expect(204);
      await http()
        .post('/auth/login')
        .send({ identifier: '0771100002', password: 'Passw0rdTest' })
        .expect(403)
        .expect((r) =>
          expect(r.body).toMatchObject({ code: 'ACCOUNT_SUSPENDED' }),
        );
      await http()
        .post(`/admin/users/${member.id}/unsuspend`)
        .set(admin)
        .send({ reason: 'Paid back; members confirmed' })
        .expect(204);
      await http()
        .post('/auth/login')
        .send({ identifier: '0771100002', password: 'Passw0rdTest' })
        .expect(200);

      const audit = await http()
        .get('/admin/audit')
        .query({ targetType: 'user', targetId: member.id })
        .set(admin)
        .expect(200);
      const actions = (
        audit.body as { entries: { action: string }[] }
      ).entries.map((e) => e.action);
      expect(actions).toEqual(
        expect.arrayContaining([
          'user.search',
          'user.view',
          'plan.grant',
          'user.suspend',
          'user.unsuspend',
        ]),
      );
      await expect(pool.query('DELETE FROM admin_access_log')).rejects.toThrow(
        /append-only/,
      );
    });
  });
});
