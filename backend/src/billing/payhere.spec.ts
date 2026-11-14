import { createHash } from 'node:crypto';
import {
  checkoutHash,
  formatAmount,
  notifySignature,
  sanitizeNotify,
  verifyNotify,
} from './payhere';

const md5 = (s: string) =>
  createHash('md5').update(s).digest('hex').toUpperCase();

describe('PayHere signing', () => {
  it('formats minor units the way PayHere signs them', () => {
    expect(formatAmount(49000)).toBe('490.00');
    expect(formatAmount(490000)).toBe('4900.00');
    expect(formatAmount(12345)).toBe('123.45');
    expect(formatAmount(5)).toBe('0.05');
    expect(() => formatAmount(0)).toThrow();
    expect(() => formatAmount(1.5)).toThrow();
  });

  it('builds the checkout hash from the documented formula', () => {
    expect(
      checkoutHash({
        merchantId: '1211149',
        orderId: 'ItemNo12345',
        amount: '1000.00',
        currency: 'LKR',
        secret: 'secret',
      }),
    ).toBe(md5('1211149ItemNo123451000.00LKR' + md5('secret')));
  });

  it('accepts a notification only with the right signature and merchant', () => {
    const n: Record<string, string> = {
      merchant_id: '1211149',
      order_id: 'o1',
      payhere_amount: '490.00',
      payhere_currency: 'LKR',
      status_code: '2',
    };
    n.md5sig = notifySignature(n, 'secret');
    expect(verifyNotify(n, '1211149', 'secret')).toBe(true);
    expect(
      verifyNotify(
        { ...n, md5sig: n.md5sig.toLowerCase() },
        '1211149',
        'secret',
      ),
    ).toBe(true);
    expect(verifyNotify(n, '9999999', 'secret')).toBe(false);
    expect(verifyNotify(n, '1211149', 'other')).toBe(false);
    expect(
      verifyNotify({ ...n, payhere_amount: '1.00' }, '1211149', 'secret'),
    ).toBe(false);
    expect(verifyNotify({ ...n, md5sig: 'short' }, '1211149', 'secret')).toBe(
      false,
    );
  });

  it('drops card details before anything is stored', () => {
    expect(
      sanitizeNotify({
        order_id: 'o1',
        card_no: '************1292',
        card_holder_name: 'A Perera',
        card_expiry: '12/27',
        method: 'VISA',
      }),
    ).toEqual({ order_id: 'o1', method: 'VISA' });
  });
});
