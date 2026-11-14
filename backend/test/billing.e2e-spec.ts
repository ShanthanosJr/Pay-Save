import { INestApplication } from '@nestjs/common';
import { Pool } from 'pg';
import request from 'supertest';
import { App } from 'supertest/types';
import { notifySignature } from './../src/billing/payhere';
import {
  RecordingSender,
  TestUser,
  createTestApp,
  registerUser,
} from './support/app';
import { TestDatabase, createTestDatabase } from './support/test-db';

const MERCHANT = '1211149';
const SECRET = 'e2e-merchant-secret';

interface Plan {
  plan: { code: string };
  until: string | null;
  source: string;
}
interface Order {
  id: string;
  status: string;
  amountMinor: number;
  period: string;
  receiptNo: string | null;
  paymentMethod: string | null;
}

/** C3 billing (ADR-0005): PayHere hosted checkout for Organizer Pro. */
describe('Billing (e2e)', () => {
  let db: TestDatabase;
  let app: INestApplication<App>;
  let sender: RecordingSender;
  let pool: Pool;
  let kamala: TestUser;
  let amaya: TestUser;
  const saved = { ...process.env };
  const http = () => request(app.getHttpServer());
  let seq = 0;

  const checkout = async (u: TestUser, period: 'month' | 'year') => {
    const res = await http()
      .post('/billing/checkout')
      .set(u.auth)
      .send({ planCode: 'pro', period })
      .expect(201);
    return res.body as {
      orderId: string;
      checkoutUrl: string;
      amountMinor: number;
    };
  };

  /** What PayHere's server would post, signed unless `sign` is false. */
  const notify = (
    orderId: string,
    over: Record<string, string> = {},
    sign = true,
  ) => {
    const n: Record<string, string> = {
      merchant_id: MERCHANT,
      order_id: orderId,
      payment_id: `32000${++seq}`,
      payhere_amount: '490.00',
      payhere_currency: 'LKR',
      status_code: '2',
      method: 'VISA',
      status_message: 'Successfully completed the payment.',
      card_holder_name: 'K Silva',
      card_no: '************1292',
      card_expiry: '12/27',
      ...over,
    };
    n.md5sig = sign ? notifySignature(n, SECRET) : 'F'.repeat(32);
    return http().post('/billing/payhere/notify').type('form').send(n);
  };

  const plan = async (u: TestUser) =>
    (await http().get('/users/me/plan').set(u.auth).expect(200)).body as Plan;

  const orders = async (u: TestUser) =>
    (
      (await http().get('/billing/orders').set(u.auth).expect(200)).body as {
        orders: Order[];
      }
    ).orders;

  beforeAll(async () => {
    process.env.BILLING_PROVIDER = 'payhere';
    process.env.PAYHERE_MODE = 'sandbox';
    process.env.PAYHERE_MERCHANT_ID = MERCHANT;
    process.env.PAYHERE_MERCHANT_SECRET = SECRET;
    process.env.PUBLIC_BASE_URL = 'https://api.example.test';
    db = await createTestDatabase(saved.DATABASE_URL as string);
    process.env.DATABASE_URL = db.url;
    pool = new Pool({ connectionString: db.url });
    ({ app, sender } = await createTestApp());
    kamala = await registerUser(app, sender, 1, 'Kamala Silva');
    amaya = await registerUser(app, sender, 2, 'Amaya Perera');
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    process.env = saved;
    await db?.drop();
  });

  it('signs a PayHere checkout behind an unguessable, expiring link', async () => {
    await http()
      .post('/billing/checkout')
      .send({ planCode: 'pro', period: 'month' })
      .expect(401);
    await http()
      .post('/billing/checkout')
      .set(kamala.auth)
      .send({ planCode: 'free', period: 'month' })
      .expect(404);

    const c = await checkout(kamala, 'month');
    expect(c.amountMinor).toBe(49000);
    const url = new URL(c.checkoutUrl);
    expect(url.origin).toBe('https://api.example.test');
    expect(url.pathname).toBe(`/billing/pay/${c.orderId}`);

    await http().get(`/billing/pay/${c.orderId}?t=wrong`).expect(410);
    const page = await http()
      .get(`${url.pathname}${url.search}`)
      .expect(200)
      .expect('Content-Type', /html/);
    const csp = page.headers['content-security-policy'];
    expect(csp).toContain('form-action https://sandbox.payhere.lk');
    expect(csp).toMatch(/script-src 'nonce-[^']+'/);
    const html = page.text;
    expect(html).toContain('action="https://sandbox.payhere.lk/pay/checkout"');
    const field = (k: string) =>
      new RegExp(`name="${k}" value="([^"]*)"`).exec(html)?.[1];
    expect(field('merchant_id')).toBe(MERCHANT);
    expect(field('order_id')).toBe(c.orderId);
    expect(field('amount')).toBe('490.00');
    expect(field('currency')).toBe('LKR');
    expect(field('first_name')).toBe('Kamala');
    expect(field('last_name')).toBe('Silva');
    expect(field('notify_url')).toBe(
      'https://api.example.test/billing/payhere/notify',
    );
    expect(field('hash')).toMatch(/^[0-9A-F]{32}$/);
    // the secret itself never leaves the server
    expect(html).not.toContain(SECRET);

    // a link older than two hours no longer opens
    await pool.query(
      `UPDATE billing_orders SET created_at = now() - interval '3 hours' WHERE id = $1`,
      [c.orderId],
    );
    await http().get(`${url.pathname}${url.search}`).expect(410);
  });

  it('ignores forged and mismatched notifications, but keeps them', async () => {
    const c = await checkout(kamala, 'month');
    await notify(c.orderId, {}, false).expect(400);
    await notify(c.orderId, { payhere_amount: '4.90' }).expect(200);
    await notify(c.orderId, { merchant_id: '9999999' }).expect(400);
    expect((await plan(kamala)).plan.code).toBe('free');

    const { rows } = await pool.query<{ verified: boolean; outcome: string }>(
      `SELECT verified, outcome FROM billing_events WHERE order_id = $1 ORDER BY id`,
      [c.orderId],
    );
    expect(rows).toEqual([
      { verified: false, outcome: 'bad_signature' },
      { verified: true, outcome: 'amount_mismatch' },
      { verified: false, outcome: 'bad_signature' },
    ]);
  });

  it('a verified payment switches Pro on once, with a numbered receipt', async () => {
    const c = await checkout(kamala, 'month');
    const before = Date.now();
    await notify(c.orderId, { payment_id: '320025000001' }).expect(200);
    await notify(c.orderId, { payment_id: '320025000001' }).expect(200); // retry
    await notify(c.orderId, { payment_id: '320025000002' }).expect(200); // odd second payment

    const p = await plan(kamala);
    expect(p).toMatchObject({ plan: { code: 'pro' }, source: 'payment' });
    const days = (Date.parse(p.until!) - before) / 86_400_000;
    expect(days).toBeGreaterThanOrEqual(28);
    expect(days).toBeLessThanOrEqual(31.1);

    const { rows: grants } = await pool.query(
      `SELECT 1 FROM plan_grants WHERE user_id = $1 AND source = 'payment'`,
      [kamala.id],
    );
    expect(grants).toHaveLength(1);

    const paid = (await orders(kamala)).find((o) => o.id === c.orderId)!;
    expect(paid).toMatchObject({
      status: 'paid',
      amountMinor: 49000,
      paymentMethod: 'VISA',
      receiptNo: expect.stringMatching(/^PS-\d{4}-000001$/) as string,
    });

    const pdf = await http()
      .get(`/billing/orders/${c.orderId}/receipt`)
      .set(kamala.auth)
      .buffer(true)
      .parse((res, cb) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => parts.push(d));
        res.on('end', () => cb(null, Buffer.concat(parts)));
      })
      .expect(200)
      .expect('Content-Type', 'application/pdf');
    expect((pdf.body as Buffer).subarray(0, 4).toString()).toBe('%PDF');
    // someone else's receipt does not exist for you
    await http()
      .get(`/billing/orders/${c.orderId}/receipt`)
      .set(amaya.auth)
      .expect(404);

    const { rows: events } = await pool.query<{ outcome: string }>(
      `SELECT outcome FROM billing_events WHERE order_id = $1 ORDER BY id`,
      [c.orderId],
    );
    expect(events.map((e) => e.outcome)).toEqual([
      'paid',
      'duplicate',
      'already_paid',
    ]);
  });

  it('a year bought later starts when the month ends', async () => {
    const month = await plan(kamala);
    const c = await checkout(kamala, 'year');
    expect(c.amountMinor).toBe(490000);
    await notify(c.orderId, { payhere_amount: '4900.00' }).expect(200);
    const after = await plan(kamala);
    const until = new Date(month.until!);
    until.setUTCMonth(until.getUTCMonth() + 12);
    expect(Math.abs(Date.parse(after.until!) - until.getTime())).toBeLessThan(
      2 * 86_400_000,
    );
  });

  it('cancelled and failed checkouts change nothing; a chargeback ends the period', async () => {
    const cancelled = await checkout(amaya, 'month');
    await notify(cancelled.orderId, { status_code: '-1' }).expect(200);
    const failed = await checkout(amaya, 'month');
    await notify(failed.orderId, { status_code: '-2' }).expect(200);
    expect((await plan(amaya)).plan.code).toBe('free');

    const c = await checkout(amaya, 'month');
    await notify(c.orderId, { payment_id: '777' }).expect(200);
    expect((await plan(amaya)).plan.code).toBe('pro');
    await notify(c.orderId, { payment_id: '777', status_code: '-3' }).expect(
      200,
    );
    expect((await plan(amaya)).plan.code).toBe('free');

    const statuses = Object.fromEntries(
      (await orders(amaya)).map((o) => [o.id, o.status]),
    );
    expect(statuses).toEqual({
      [cancelled.orderId]: 'cancelled',
      [failed.orderId]: 'failed',
      [c.orderId]: 'chargedback',
    });
    const { rows } = await pool.query<{ end_reason: string }>(
      `SELECT end_reason FROM plan_grants WHERE source_ref = $1`,
      [c.orderId],
    );
    expect(rows).toEqual([{ end_reason: 'Payment charged back' }]);
  });

  it('never stores card details, and the event log cannot be edited', async () => {
    const { rows } = await pool.query<{ payload: Record<string, string> }>(
      'SELECT payload FROM billing_events',
    );
    expect(rows.length).toBeGreaterThan(5);
    for (const r of rows) {
      expect(r.payload).not.toHaveProperty('card_no');
      expect(r.payload).not.toHaveProperty('card_holder_name');
      expect(r.payload).toHaveProperty('method');
    }
    await expect(
      pool.query(`UPDATE billing_events SET outcome = 'x'`),
    ).rejects.toThrow(/append-only/);
    await expect(pool.query('DELETE FROM billing_events')).rejects.toThrow(
      /append-only/,
    );
  });

  it('the pages around the checkout are plain and locked down', async () => {
    for (const path of ['/billing/return', '/billing/cancel']) {
      const res = await http().get(path).expect(200);
      expect(res.headers['content-security-policy']).toContain(
        "default-src 'none'",
      );
      expect(res.text).not.toMatch(/<script/);
    }
  });
});
