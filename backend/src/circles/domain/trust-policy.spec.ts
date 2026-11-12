import {
  earlyTurnCount,
  isLargeCircle,
  mustBeVerifiedToStart,
  promisesReturns,
} from './trust-policy';

describe('trust policy', () => {
  it('flags large circles by pot or by size', () => {
    expect(isLargeCircle(500_000, 10)).toBe(false); // LKR 5,000 × 10 = 50,000
    expect(isLargeCircle(1_000_000, 10)).toBe(false); // exactly 100,000
    expect(isLargeCircle(1_000_100, 10)).toBe(true);
    expect(isLargeCircle(10_000, 11)).toBe(true);
  });

  it('takes the first third of turns, rounded up', () => {
    expect(earlyTurnCount(2)).toBe(1);
    expect(earlyTurnCount(6)).toBe(2);
    expect(earlyTurnCount(10)).toBe(4);
    expect(mustBeVerifiedToStart(['a', 'b', 'c', 'd'], false)).toEqual([
      'a',
      'b',
    ]);
    expect(mustBeVerifiedToStart(['a', 'b', 'c'], true)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('blocks names that promise returns, in three languages', () => {
    for (const n of [
      'Double your money',
      'Guaranteed 20% profit',
      'Monthly investment club',
      'Crypto seettu',
      'ලාභ සීට්ටුව',
      'වට්ටි இல்லாத வட்டி சீட்டு',
      '2x pot',
    ])
      expect(promisesReturns(n)).toBe(true);
  });

  it('allows ordinary seettu names', () => {
    for (const n of [
      'Office seettu 2027',
      'Kandy market daily',
      'අම්මලාගේ සීට්ටුව',
      'குடும்ப சீட்டு',
      'Returning home fund',
      'Interesting friends',
    ])
      expect(promisesReturns(n)).toBe(false);
  });
});
