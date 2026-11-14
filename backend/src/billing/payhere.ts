import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * PayHere hosted checkout (https://support.payhere.lk). Pure functions, so
 * the signing rules are tested without a network.
 */

export const PAYHERE_ORIGIN = {
  sandbox: 'https://sandbox.payhere.lk',
  live: 'https://www.payhere.lk',
} as const;

const md5Upper = (s: string): string =>
  createHash('md5').update(s, 'utf8').digest('hex').toUpperCase();

/** 49000 minor units → "490.00", the only amount form PayHere signs. */
export function formatAmount(minor: number): string {
  if (!Number.isSafeInteger(minor) || minor <= 0)
    throw new Error('amount must be a positive whole number of cents');
  return `${Math.floor(minor / 100)}.${String(minor % 100).padStart(2, '0')}`;
}

/** hash = UPPER(md5(merchant_id + order_id + amount + currency + UPPER(md5(secret)))) */
export function checkoutHash(p: {
  merchantId: string;
  orderId: string;
  amount: string;
  currency: string;
  secret: string;
}): string {
  return md5Upper(
    p.merchantId + p.orderId + p.amount + p.currency + md5Upper(p.secret),
  );
}

/** md5sig = UPPER(md5(merchant_id + order_id + payhere_amount + payhere_currency + status_code + UPPER(md5(secret)))) */
export function notifySignature(
  n: Record<string, string | undefined>,
  secret: string,
): string {
  return md5Upper(
    (n.merchant_id ?? '') +
      (n.order_id ?? '') +
      (n.payhere_amount ?? '') +
      (n.payhere_currency ?? '') +
      (n.status_code ?? '') +
      md5Upper(secret),
  );
}

export function verifyNotify(
  n: Record<string, string | undefined>,
  merchantId: string,
  secret: string,
): boolean {
  const given = Buffer.from((n.md5sig ?? '').toUpperCase());
  const expected = Buffer.from(notifySignature(n, secret));
  return (
    n.merchant_id === merchantId &&
    given.length === expected.length &&
    timingSafeEqual(given, expected)
  );
}

/** PayHere status_code values. */
export const PAYHERE_STATUS = {
  success: '2',
  pending: '0',
  cancelled: '-1',
  failed: '-2',
  chargedback: '-3',
} as const;

/** Card details never reach our database, even masked. */
const CARD_FIELDS = new Set([
  'card_holder_name',
  'card_no',
  'card_expiry',
  'customer_token',
]);

export function sanitizeNotify(
  n: Record<string, unknown>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(n))
    if (!CARD_FIELDS.has(k) && typeof v === 'string') out[k] = v.slice(0, 500);
  return out;
}
