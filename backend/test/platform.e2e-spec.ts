import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { withTransaction } from './../src/database/transaction';
import { NotificationsService } from './../src/notifications/notifications.service';
import { PushService } from './../src/push/push.service';
import {
  RecordingPush,
  RecordingSender,
  TestUser,
  createTestApp,
  registerUser,
} from './support/app';
import { TestDatabase, createTestDatabase } from './support/test-db';

const TOKEN_A = 'fcm-token-amaya-0001:APA91b';
const TOKEN_A2 = 'fcm-token-amaya-0002:APA91b';
const TOKEN_B = 'fcm-token-bimal-0001:APA91b';

/** C2 production platform: push, remote config, support, analytics, health. */
describe('Production platform (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let sender: RecordingSender;
  let push: RecordingPush;
  let pool: Pool;
  let a: TestUser;
  let b: TestUser;
  const savedUrl = process.env.DATABASE_URL;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    db = await createTestDatabase(savedUrl as string);
    process.env.DATABASE_URL = db.url;
    pool = new Pool({ connectionString: db.url });
    ({ app, sender, push } = await createTestApp());
    a = await registerUser(app, sender, 1, 'Amaya Silva');
    b = await registerUser(app, sender, 2, 'Bimal Perera');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    process.env.DATABASE_URL = savedUrl;
    await db?.drop();
  });

  const drain = () => app.get(PushService).drain();
  const notify = (userId: string, kind: string, payload = {}) =>
    app
      .get(NotificationsService)
      .notify(pool, [{ userId, kind: kind as never, payload }]);

  describe('push', () => {
    it('registers a phone, moves a token to whoever signs in on it, and unregisters', async () => {
      await http()
        .put(`/devices/${TOKEN_A}`)
        .set(a.auth)
        .send({ platform: 'android', appVersion: '1.0.0' })
        .expect(204);
      await http()
        .put('/devices/short')
        .set(a.auth)
        .send({ platform: 'android' })
        .expect(400);
      await http()
        .put(`/devices/${TOKEN_A}`)
        .send({ platform: 'ios' })
        .expect(401);

      // the same phone, now Bimal's
      await http()
        .put(`/devices/${TOKEN_B}`)
        .set(b.auth)
        .send({ platform: 'ios' })
        .expect(204);
      await http().delete(`/devices/${TOKEN_B}`).set(a.auth).expect(404);
      await http().delete(`/devices/${TOKEN_B}`).set(b.auth).expect(204);
      const { rows } = await pool.query<{ user_id: string; disabled: boolean }>(
        `SELECT user_id, disabled_at IS NOT NULL AS disabled FROM push_devices ORDER BY token`,
      );
      expect(rows).toEqual([
        { user_id: a.id, disabled: false },
        { user_id: b.id, disabled: true },
      ]);
    });

    it('sends every inbox item in the reader’s language, with what the app needs to open it', async () => {
      await http()
        .patch('/users/me')
        .set(a.auth)
        .send({ language: 'si' })
        .expect(200);
      push.sent = [];
      await notify(a.id, 'payment_verified', {
        reference: 'PS-1042',
        cycleNumber: 2,
        entryId: 'e-1',
      });
      expect(await drain()).toBe(1);
      expect(push.sent).toEqual([
        {
          token: TOKEN_A,
          title: 'ගෙවීම තහවුරු කළා',
          body: 'PS-1042 · ',
          data: {
            kind: 'payment_verified',
            // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
            pushId: expect.any(String),
            entryId: 'e-1',
          },
        },
      ]);
      expect(await drain()).toBe(0); // sent once
      await http()
        .patch('/users/me')
        .set(a.auth)
        .send({ language: 'en' })
        .expect(200);
    });

    it('skips people with no phone and never pushes a rolled-back action', async () => {
      push.sent = [];
      await notify(b.id, 'member_joined');
      await expect(
        withTransaction(pool, async (tx) => {
          await app
            .get(NotificationsService)
            .notify(tx, [{ userId: a.id, kind: 'member_joined' }]);
          throw new Error('rolled back');
        }),
      ).rejects.toThrow('rolled back');
      await drain();
      expect(push.sent).toEqual([]);
      const { rows } = await pool.query<{ state: string }>(
        `SELECT state FROM push_outbox WHERE user_id = $1 ORDER BY id DESC LIMIT 1`,
        [b.id],
      );
      expect(rows[0].state).toBe('skipped');
    });

    it('switches off a dead token and keeps using the good ones', async () => {
      await http()
        .put(`/devices/${TOKEN_A2}`)
        .set(a.auth)
        .send({ platform: 'android' })
        .expect(204);
      push.dead.add(TOKEN_A);
      push.sent = [];
      await notify(a.id, 'reminder_due', {
        cycleNumber: 3,
        daysLeft: 2,
        amountMinor: 500000,
      });
      await drain();
      expect(push.sent.map((m) => [m.token, m.title, m.body])).toEqual([
        [TOKEN_A2, 'Payment due in 2 day(s)', ' · cycle 3 · LKR 5,000.00'],
      ]);
      const { rows } = await pool.query<{ disabled: boolean }>(
        `SELECT disabled_at IS NOT NULL AS disabled FROM push_devices WHERE token = $1`,
        [TOKEN_A],
      );
      expect(rows[0].disabled).toBe(true);
    });

    it('chat pushes say who wrote, never what', async () => {
      const chat = (
        await http()
          .post('/chats')
          .set(b.auth)
          .send({ userId: a.id })
          .expect(200)
      ).body as { id: string };
      push.sent = [];
      await http()
        .post(`/chats/${chat.id}/messages`)
        .set(b.auth)
        .send({
          clientMessageId: '6f1c1d6e-3b1f-4a51-9b5f-8f1e2c3d4e5f',
          body: 'My OTP is 123456',
        })
        .expect(201);
      await drain();
      expect(push.sent).toHaveLength(1);
      expect(push.sent[0]).toMatchObject({
        title: 'Bimal Perera',
        body: 'New message',
        data: { kind: 'chat_message', chatId: chat.id },
      });
      expect(JSON.stringify(push.sent[0])).not.toContain('123456');
    });
  });

  describe('remote config', () => {
    it('tells old apps to update and shows the status banner, without sign-in', async () => {
      await pool.query(
        `UPDATE app_settings SET value = '{"android":"1.2.0","ios":"1.1.0","web":"1.0.0"}' WHERE key = 'min_supported_version'`,
      );
      await pool.query(
        `UPDATE app_settings SET value = '{"android":"1.3.0","ios":"1.3.0","web":"1.0.0"}' WHERE key = 'latest_version'`,
      );
      await pool.query(
        `UPDATE app_settings SET value = '{"level":"warning","en":"SMS delays from one network today"}' WHERE key = 'status_banner'`,
      );
      await pool.query(
        `INSERT INTO feature_flags (key, enabled, rollout_percent) VALUES
           ('statement_v2', true, 100), ('receipt_ocr', true, 0), ('off_flag', false, 100)`,
      );
      const old = (
        await http()
          .get('/app/config?platform=android&version=1.1.9')
          .expect(200)
      ).body as Record<string, unknown>;
      expect(old).toMatchObject({
        updateRequired: true,
        updateAvailable: true,
        minSupportedVersion: '1.2.0',
        statusBanner: {
          level: 'warning',
          en: 'SMS delays from one network today',
        },
        flags: { statement_v2: true },
      });
      expect(old.flags).not.toHaveProperty('receipt_ocr');
      const fresh = (
        await http().get('/app/config?platform=ios&version=1.3.0').expect(200)
      ).body as Record<string, unknown>;
      expect(fresh).toMatchObject({
        updateRequired: false,
        updateAvailable: false,
      });
      await http().get('/app/config?platform=symbian').expect(400);

      const mine = (await http().get('/app/flags').set(a.auth).expect(200))
        .body as {
        flags: Record<string, boolean>;
      };
      expect(mine.flags).toEqual({
        statement_v2: true,
        receipt_ocr: false,
        off_flag: false,
        // shipped off by migration 0014 (C3)
        plan_limits: false,
        // shipped off by migration 0016 (C3 billing)
        billing_in_app: false,
      });
    });
  });

  describe('support', () => {
    it('opens a ticket with a reference and lists my own only', async () => {
      const t = (
        await http()
          .post('/support/tickets')
          .set(a.auth)
          .send({
            category: 'payment',
            message: 'My payment shows pending for three days',
            platform: 'android',
            appVersion: '1.0.0',
          })
          .expect(201)
      ).body as { reference: string; status: string };
      expect(t).toMatchObject({
        // eslint-disable-next-line @typescript-eslint/no-unsafe-assignment
        reference: expect.stringMatching(/^SR-\d+$/),
        status: 'open',
      });
      await http()
        .post('/support/tickets')
        .set(a.auth)
        .send({ category: 'payment', message: 'short' })
        .expect(400);
      await http()
        .post('/support/tickets')
        .set(a.auth)
        .send({
          category: 'circle',
          message: 'Something about a circle I am not in',
          circleId: '00000000-0000-4000-8000-000000000000',
        })
        .expect(404);
      const mine = (
        await http().get('/support/tickets').set(a.auth).expect(200)
      ).body as {
        tickets: unknown[];
      };
      expect(mine.tickets).toHaveLength(1);
      const theirs = (
        await http().get('/support/tickets').set(b.auth).expect(200)
      ).body as {
        tickets: unknown[];
      };
      expect(theirs.tickets).toHaveLength(0);
    });
  });

  describe('analytics', () => {
    it('keeps known events only, drops personal values and never stores the user id', async () => {
      const res = await http()
        .post('/events')
        .set(a.auth)
        .send({
          sessionId: '0d7f8c42-6d2e-4f7b-9e1a-2b3c4d5e6f70',
          platform: 'android',
          appVersion: '1.0.0',
          events: [
            {
              name: 'circle_created',
              props: { interval: 'monthly', members: 6 },
            },
            {
              name: 'screen_view',
              props: { screen: 'home', phone: '0771234567' },
            },
            { name: 'secret_event' },
          ],
        })
        .expect(202);
      expect(res.body).toEqual({ accepted: 2 });
      await http()
        .post('/events')
        .send({
          sessionId: '0d7f8c42-6d2e-4f7b-9e1a-2b3c4d5e6f71',
          platform: 'web',
          events: [{ name: 'app_open' }],
        })
        .expect(202);
      const { rows } = await pool.query<{
        name: string;
        actor: string;
        props: unknown;
      }>('SELECT name, actor, props FROM analytics_events ORDER BY id');
      expect(rows.map((r) => [r.name, r.props])).toEqual([
        ['circle_created', { interval: 'monthly', members: 6 }],
        ['screen_view', { screen: 'home' }],
        ['app_open', {}],
      ]);
      expect(rows[0].actor).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[0].actor).not.toContain(a.id.replace(/-/g, ''));
      expect(rows[2].actor).not.toBe(rows[0].actor);
    });
  });

  describe('operations', () => {
    it('reports readiness, tags every response with a request id and serves the deletion page', async () => {
      const ready = await http().get('/health/ready').expect(200);
      expect(ready.body).toEqual({ status: 'ready' });
      expect(ready.headers['x-request-id']).toMatch(/^[\w-]{8,64}$/);
      const echoed = await http()
        .get('/health')
        .set('X-Request-Id', 'lb-abc12345')
        .expect(200);
      expect(echoed.headers['x-request-id']).toBe('lb-abc12345');

      const page = await http().get('/account/delete').expect(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.text).toContain('Delete my account');
      expect(page.text).toContain('Deleted member');
    });
  });
});
