/**
 * Trust rules for circles (docs/COMMERCIAL_MASTER_PLAN.md §5.1, §5.2).
 * Small circles of people who know each other stay open to everyone;
 * large ones need verified people where the risk is: the organizer, and
 * the members who take the pot before they have paid most of it in.
 */

/** LKR 100,000 per turn, in minor units. */
export const LARGE_POT_MINOR = 10_000_000;
export const LARGE_MEMBER_COUNT = 10;
/** Identity tier that shows as "Verified". */
export const VERIFIED_TIER = 1;

/** One turn's pot: every seat pays one contribution. */
export function potPerTurnMinor(
  contributionMinor: number,
  plannedCycles: number,
): number {
  return contributionMinor * plannedCycles;
}

export function isLargeCircle(
  contributionMinor: number,
  plannedCycles: number,
): boolean {
  return (
    potPerTurnMinor(contributionMinor, plannedCycles) > LARGE_POT_MINOR ||
    plannedCycles > LARGE_MEMBER_COUNT
  );
}

/** The first third of the turns, rounded up. */
export function earlyTurnCount(members: number): number {
  return Math.ceil(members / 3);
}

/**
 * Members of a large circle who must be verified before it starts. With a
 * lottery nobody knows who draws an early turn, so everyone must be.
 */
export function mustBeVerifiedToStart(
  order: string[],
  lottery: boolean,
): string[] {
  return lottery ? [...order] : order.slice(0, earlyTurnCount(order.length));
}

/**
 * Words that turn a savings circle into an investment promise. A seettu
 * pot is exactly the sum of what members pay in; anything advertising
 * profit or returns looks like a pyramid scheme (Banking Act s.83C).
 */
const PROMISE_WORDS = [
  // English
  'profit',
  'profits',
  'profitable',
  'interest',
  'return',
  'returns',
  'invest',
  'investing',
  'investment',
  'investments',
  'investor',
  'investors',
  'double',
  'doubling',
  'triple',
  'guaranteed',
  'bonus',
  'dividend',
  'roi',
  'crypto',
  'forex',
  // Sinhala: profit, interest, investment, double
  'ලාභ',
  'පොලී',
  'පොළී',
  'ආයෝජන',
  'දෙගුණ',
  // Tamil: profit, interest, investment, double
  'லாப',
  'வட்டி',
  'முதலீ',
  'இரட்டி',
];

export function promisesReturns(name: string): boolean {
  const text = name.toLowerCase().normalize('NFKC');
  if (/\d\s*%|%\s*\d|\d+\s*x\b/.test(text)) return true;
  const words = text.split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
  return PROMISE_WORDS.some((w) =>
    /^[a-z]+$/.test(w) ? words.includes(w) : text.includes(w),
  );
}
