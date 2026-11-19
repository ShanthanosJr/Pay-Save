import { agreementHash, agreementTerms } from './agreement';
import { lotteryOrder } from './lottery';
import {
  expandSlots,
  extraSlots,
  isValidTurnOrder,
  lotteryOrderSlots,
  totalSlots,
} from './slots';

const a = '00000000-0000-4000-8000-00000000000a';
const b = '00000000-0000-4000-8000-00000000000b';
const c = '00000000-0000-4000-8000-00000000000c';

describe('slots', () => {
  const holdings = [
    { userId: a, slots: 2 },
    { userId: b, slots: 1 },
    { userId: c, slots: 3 },
  ];

  it('counts and expands slots in member order', () => {
    expect(totalSlots(holdings)).toBe(6);
    expect(expandSlots(holdings)).toEqual([a, a, b, c, c, c]);
  });

  it('accepts an order only with one turn per slot', () => {
    expect(isValidTurnOrder([c, a, b, c, a, c], holdings)).toBe(true);
    expect(isValidTurnOrder([c, a, b, c, a], holdings)).toBe(false);
    expect(isValidTurnOrder([c, a, b, c, b, c], holdings)).toBe(false);
    expect(isValidTurnOrder([a, b, c], holdings)).toBe(false);
    expect(isValidTurnOrder([c, a, b, c, a, 'someone-else'], holdings)).toBe(
      false,
    );
  });

  it('lottery with one slot each is the original member lottery', () => {
    const seed = 'f'.repeat(64);
    const one = [a, b, c].map((userId) => ({ userId, slots: 1 }));
    expect(lotteryOrderSlots(seed, one)).toEqual(lotteryOrder(seed, [a, b, c]));
  });

  it('lottery gives every slot its own draw, deterministically', () => {
    const seed = '1'.repeat(64);
    const order = lotteryOrderSlots(seed, holdings);
    expect(isValidTurnOrder(order, holdings)).toBe(true);
    expect(lotteryOrderSlots(seed, holdings)).toEqual(order);
    // the input order of members does not change the draw
    expect(lotteryOrderSlots(seed, [...holdings].reverse())).toEqual(order);
  });

  it('lists only members with more than one slot, sorted', () => {
    expect(extraSlots([{ userId: b, slots: 1 }])).toBeNull();
    expect(Object.entries(extraSlots([...holdings].reverse())!)).toEqual([
      [a, 2],
      [c, 3],
    ]);
  });

  it('extra slots are part of the signed terms', () => {
    const circle = {
      id: '00000000-0000-4000-8000-000000000001',
      name: 'Office seettu',
      contributionMinor: 500_000,
      interval: 'monthly',
      intervalDays: null,
      turnRule: 'fixed',
      collectionMode: 'direct_to_recipient',
      firstDueDate: '2027-01-05',
    } as unknown as Parameters<typeof agreementTerms>[0];
    const plain = agreementHash(agreementTerms(circle));
    const ones = [a, b].map((userId) => ({ userId, slots: 1 }));
    expect(agreementHash(agreementTerms(circle, ones))).toBe(plain);
    const two = agreementHash(
      agreementTerms(circle, [{ userId: a, slots: 2 }, ones[1]]),
    );
    expect(two).not.toBe(plain);
    expect(
      agreementHash(agreementTerms(circle, [{ userId: a, slots: 3 }, ones[1]])),
    ).not.toBe(two);
  });
});
