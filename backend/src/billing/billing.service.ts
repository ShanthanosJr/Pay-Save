import { Inject, Injectable, Logger } from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { Pool } from 'pg';
import { CIRCLE_TIME_ZONE } from '../circles/domain/schedule';
import { CLOCK } from '../common/clock/clock';
import type { Clock } from '../common/clock/clock';
import { CryptoService } from '../common/crypto/crypto.service';
import { AppException } from '../common/errors/app.exception';
import { APP_CONFIG } from '../config/app-config';
import type { AppConfig } from '../config/app-config';
import { PG_POOL } from '../database/database.module';
import {
  Db,
  isUuid,
  toIntOrNull,
  withTransaction,
} from '../database/transaction';
import { PlansService } from '../plans/plans.service';
import {
  PAYHERE_ORIGIN,
  PAYHERE_STATUS,
  checkoutHash,
  formatAmount,
  sanitizeNotify,
  verifyNotify,
} from './payhere';

export type Period = 'month' | 'year';
export type OrderStatus =
  'pending' | 'paid' | 'failed' | 'cancelled' | 'chargedback';

/** A checkout link works this long after the order is made. */
export const CHECKOUT_TTL_MS = 2 * 3_600_000;

export interface Order {
  id: string;
  planCode: string;
  period: Period;
  amountMinor: number;
  currency: 'LKR';
  status: OrderStatus;
  receiptNo: string | null;
  paymentMethod: string | null;
  createdAt: string;
  paidAt: string | null;
}

interface OrderRow {
  id: string;
  user_id: string;
  plan_code: string;
  period: Period;
  amount_minor: string;
  status: OrderStatus;
  provider_payment_id: string | null;
  payment_method: string | null;
  grant_id: string | null;
  receipt_no: string | null;
  created_at: Date;
  paid_at: Date | null;
}

const toOrder = (r: OrderRow): Order => ({
  id: r.id,
  planCode: r.plan_code,
  period: r.period,
  amountMinor: Number(r.amount_minor),
  currency: 'LKR',
  status: r.status,
  receiptNo: r.receipt_no,
  paymentMethod: r.payment_method,
  createdAt: r.created_at.toISOString(),
  paidAt: r.paid_at ? r.paid_at.toISOString() : null,
});

/** The fields of PayHere's hosted checkout form, signed. */
export interface CheckoutForm {
  action: string;
  fields: Record<string, string>;
}

export interface ReceiptData {
  order: Order;
  holderName: string;
  holderEmail: string | null;
  providerPaymentId: string;
}

const unavailable = () =>
  new AppException(
    503,
    'BILLING_UNAVAILABLE',
    'Buying in the app is not available right now',
  );

/**
 * Pay&Save's own fees (ADR-0005, CF-PY-05): one-time purchases of
 * Organizer Pro through PayHere's hosted checkout. Card data never reaches
 * Pay&Save. A verified notification turns an order into a plan period; the
 * gateway payment id makes that happen exactly once.
 */
@Injectable()
export class BillingService {
  private readonly logger = new Logger('Billing');

  constructor(
    @Inject(PG_POOL) private readonly pool: Pool,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly cfg: AppConfig,
    private readonly crypto: CryptoService,
    private readonly plans: PlansService,
  ) {}

  get enabled(): boolean {
    return this.cfg.billing.provider === 'payhere';
  }

  private get base(): string {
    return this.cfg.publicBaseUrl.replace(/\/+$/, '');
  }

  /** Unguessable link to the checkout page of one order. */
  private payToken(orderId: string): string {
    return this.crypto.lookupHash(`billing-pay:${orderId}`);
  }

  async createCheckout(
    userId: string,
    planCode: string,
    period: Period,
  ): Promise<{ orderId: string; checkoutUrl: string; amountMinor: number }> {
    if (!this.enabled) throw unavailable();
    const { rows } = await this.pool.query<{
      price_month_minor: string | null;
      price_year_minor: string | null;
      email: string | null;
    }>(
      `SELECT p.price_month_minor, p.price_year_minor, u.email
       FROM plans p, users u
       WHERE p.code = $1 AND p.active AND u.id = $2 AND u.deleted_at IS NULL`,
      [planCode, userId],
    );
    const r = rows[0];
    const amount = toIntOrNull(
      period === 'month' ? r?.price_month_minor : r?.price_year_minor,
    );
    if (!r || !amount)
      throw new AppException(
        404,
        'PLAN_NOT_FOR_SALE',
        'This plan cannot be bought',
      );
    // PayHere sends the receipt by email and refuses a checkout without one
    if (!r.email)
      throw new AppException(
        409,
        'EMAIL_REQUIRED',
        'Add an email address to your account before paying',
      );
    const order = await this.pool.query<{ id: string }>(
      `INSERT INTO billing_orders (user_id, plan_code, period, amount_minor, provider)
       VALUES ($1, $2, $3, $4, 'payhere') RETURNING id`,
      [userId, planCode, period, amount],
    );
    const orderId = order.rows[0].id;
    return {
      orderId,
      amountMinor: amount,
      checkoutUrl: `${this.base}/billing/pay/${orderId}?t=${this.payToken(orderId)}`,
    };
  }

  /** The signed form the pay page posts to PayHere, or null if the link is not valid. */
  async checkoutForm(
    orderId: string,
    token: string,
  ): Promise<CheckoutForm | null> {
    if (!this.enabled || !isUuid(orderId)) return null;
    const expected = Buffer.from(this.payToken(orderId));
    const given = Buffer.from(token ?? '');
    if (given.length !== expected.length || !timingSafeEqual(given, expected))
      return null;
    const { rows } = await this.pool.query<
      OrderRow & {
        full_name: string | null;
        display_name: string;
        email: string | null;
        phone_encrypted: Buffer;
        plan_name: string;
      }
    >(
      `SELECT o.*, u.full_name, u.display_name, u.email, u.phone_encrypted, p.name AS plan_name
       FROM billing_orders o JOIN users u ON u.id = o.user_id JOIN plans p ON p.code = o.plan_code
       WHERE o.id = $1 AND u.deleted_at IS NULL`,
      [orderId],
    );
    const o = rows[0];
    if (
      !o ||
      o.status !== 'pending' ||
      this.clock.now().getTime() - o.created_at.getTime() > CHECKOUT_TTL_MS
    )
      return null;
    const { payhereMerchantId: merchantId, payhereMerchantSecret: secret } =
      this.cfg.billing;
    const amount = formatAmount(Number(o.amount_minor));
    const [first, ...rest] = (o.full_name || o.display_name)
      .trim()
      .split(/\s+/);
    return {
      action: `${PAYHERE_ORIGIN[this.cfg.billing.payhereMode]}/pay/checkout`,
      fields: {
        merchant_id: merchantId,
        return_url: `${this.base}/billing/return`,
        cancel_url: `${this.base}/billing/cancel`,
        notify_url: `${this.base}/billing/payhere/notify`,
        order_id: o.id,
        items: `${o.plan_name} - 1 ${o.period}`,
        currency: 'LKR',
        amount,
        first_name: first || 'Pay&Save',
        last_name: rest.join(' ') || '-',
        email: o.email ?? '',
        phone: this.crypto.decryptPii(o.phone_encrypted, 'phone'),
        // PayHere requires an address; Pay&Save does not collect one
        address: 'Not collected',
        city: 'Not collected',
        country: 'Sri Lanka',
        hash: checkoutHash({
          merchantId,
          orderId: o.id,
          amount,
          currency: 'LKR',
          secret,
        }),
      },
    };
  }

  /**
   * PayHere's server-to-server notification. Every call is stored; only a
   * verified one for a known order with the exact amount changes anything.
   * Returns false when the signature is wrong.
   */
  async handleNotify(raw: Record<string, unknown>): Promise<boolean> {
    const n = sanitizeNotify(raw);
    const verified =
      this.enabled &&
      verifyNotify(
        n,
        this.cfg.billing.payhereMerchantId,
        this.cfg.billing.payhereMerchantSecret,
      );
    const outcome = verified
      ? await withTransaction(this.pool, (tx) => this.apply(tx, n))
      : 'bad_signature';
    await this.pool.query(
      `INSERT INTO billing_events (provider, order_id, payment_id, status_code, verified, outcome, payload)
       VALUES ('payhere', $1, $2, $3, $4, $5, $6)`,
      [
        n.order_id ?? null,
        n.payment_id ?? null,
        n.status_code ?? null,
        verified,
        outcome,
        n,
      ],
    );
    if (!verified)
      this.logger.warn(`billing_notify_rejected order=${n.order_id ?? '-'}`);
    else if (outcome === 'amount_mismatch' || outcome === 'unknown_order')
      this.logger.error(`billing_notify_${outcome} order=${n.order_id ?? '-'}`);
    else
      this.logger.log(`billing_notify order=${n.order_id} outcome=${outcome}`);
    return verified;
  }

  private async apply(tx: Db, n: Record<string, string>): Promise<string> {
    if (!isUuid(n.order_id ?? '')) return 'unknown_order';
    const { rows } = await tx.query<OrderRow>(
      'SELECT * FROM billing_orders WHERE id = $1 FOR UPDATE',
      [n.order_id],
    );
    const o = rows[0];
    if (!o) return 'unknown_order';
    if (
      n.payhere_currency !== 'LKR' ||
      n.payhere_amount !== formatAmount(Number(o.amount_minor))
    )
      return 'amount_mismatch';

    switch (n.status_code) {
      case PAYHERE_STATUS.success: {
        if (o.status === 'paid' || o.status === 'chargedback')
          return o.provider_payment_id === n.payment_id
            ? 'duplicate'
            : 'already_paid';
        const now = this.clock.now();
        const grantId = await this.plans.grant(tx, {
          userId: o.user_id,
          planCode: o.plan_code,
          months: o.period === 'year' ? 12 : 1,
          source: 'payment',
          sourceRef: o.id,
        });
        await tx.query(
          `UPDATE billing_orders
           SET status = 'paid', paid_at = $2, provider_payment_id = $3, payment_method = $4,
               grant_id = $5,
               receipt_no = 'PS-' || to_char($2::timestamptz AT TIME ZONE $6, 'YYYY') || '-'
                            || lpad(nextval('billing_receipt_seq')::text, 6, '0')
           WHERE id = $1`,
          [
            o.id,
            now,
            n.payment_id || null,
            (n.method || '').slice(0, 30) || null,
            grantId,
            CIRCLE_TIME_ZONE,
          ],
        );
        return 'paid';
      }
      case PAYHERE_STATUS.cancelled:
      case PAYHERE_STATUS.failed: {
        if (o.status !== 'pending') return 'ignored';
        const status =
          n.status_code === PAYHERE_STATUS.failed ? 'failed' : 'cancelled';
        await tx.query('UPDATE billing_orders SET status = $2 WHERE id = $1', [
          o.id,
          status,
        ]);
        return status;
      }
      case PAYHERE_STATUS.chargedback: {
        if (o.status !== 'paid') return 'ignored';
        await tx.query(
          `UPDATE billing_orders SET status = 'chargedback' WHERE id = $1`,
          [o.id],
        );
        // the period stops now; the row stays (refunds never delete history)
        await tx.query(
          `UPDATE plan_grants SET ended_at = GREATEST(starts_at, $2), end_reason = 'Payment charged back'
           WHERE id = $1 AND ended_at IS NULL`,
          [o.grant_id, this.clock.now()],
        );
        return 'chargedback';
      }
      case PAYHERE_STATUS.pending:
        return 'pending';
      default:
        return 'ignored';
    }
  }

  /** Paid and charged-back orders, plus attempts from the last day. */
  async orders(userId: string): Promise<Order[]> {
    const { rows } = await this.pool.query<OrderRow>(
      `SELECT * FROM billing_orders
       WHERE user_id = $1 AND (status <> 'pending' OR created_at > $2::timestamptz - interval '1 day')
       ORDER BY created_at DESC LIMIT 100`,
      [userId, this.clock.now()],
    );
    return rows.map(toOrder);
  }

  async receipt(userId: string, orderId: string): Promise<ReceiptData> {
    const { rows } = await this.pool.query<
      OrderRow & {
        full_name: string | null;
        display_name: string;
        email: string | null;
      }
    >(
      `SELECT o.*, u.full_name, u.display_name, u.email
       FROM billing_orders o JOIN users u ON u.id = o.user_id
       WHERE o.id = $1 AND o.user_id = $2 AND o.receipt_no IS NOT NULL`,
      [orderId, userId],
    );
    const o = rows[0];
    if (!o) throw new AppException(404, 'NOT_FOUND', 'Receipt not found');
    return {
      order: toOrder(o),
      holderName: o.full_name || o.display_name,
      holderEmail: o.email,
      providerPaymentId: o.provider_payment_id ?? '',
    };
  }
}
