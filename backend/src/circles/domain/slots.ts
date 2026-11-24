import { sha256Hex } from '../../common/crypto/hash';

/**
 * Slots (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-03). A slot is one turn to
 * receive the pot and one contribution per cycle. A member may hold several:
 * they pay unit × slots each cycle and receive once per slot. Or two members
 * share one slot ("half seettu"): each pays half a contribution every cycle
 * and on their turn the pot is split equally between them. A partner holds
 * only that half. In a cycle someone receives, they pay nothing (nobody pays
 * themself).
 */
export const MAX_SLOTS_PER_MEMBER = 5;

export interface Holding {
  userId: string;
  /** Whole slots; 0 for a partner in a shared slot. */
  slots: number;
  /** The other half of a shared slot, if any. */
  halfPartnerId?: string | null;
}

/** One turn: one recipient, or the two partners of a shared slot. */
export interface Turn {
  userId: string;
  partnerId: string | null;
}

const byId = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** A shared turn in an order: both partners' ids, sorted, joined by '+'. */
export function pairToken(a: string, b: string): string {
  return [a, b].sort(byId).join('+');
}

export function parseTurn(token: string): Turn {
  const [userId, partnerId] = token.split('+');
  return { userId, partnerId: partnerId ?? null };
}

/** Shared slots, each pair once, sorted. */
export function sharedPairs(holdings: Holding[]): [string, string][] {
  const seen = new Set<string>();
  const out: [string, string][] = [];
  for (const h of holdings) {
    if (!h.halfPartnerId) continue;
    const t = pairToken(h.userId, h.halfPartnerId);
    if (seen.has(t)) continue;
    seen.add(t);
    out.push(t.split('+') as [string, string]);
  }
  return out.sort((x, y) => byId(x.join('+'), y.join('+')));
}

export function hasSharedSlots(holdings: Holding[]): boolean {
  return holdings.some((h) => !!h.halfPartnerId);
}

/** Total slots held, i.e. seats taken and, once started, turns. A pair is one. */
export function totalSlots(holdings: Holding[]): number {
  return (
    holdings.reduce((sum, h) => sum + h.slots, 0) + sharedPairs(holdings).length
  );
}

/** Every turn to arrange: each member once per whole slot, then each pair once. */
export function turnTokens(holdings: Holding[]): string[] {
  return [
    ...holdings.flatMap((h) => Array<string>(h.slots).fill(h.userId)),
    ...sharedPairs(holdings).map(([a, b]) => pairToken(a, b)),
  ];
}

/** True when the order gives exactly the turns the holdings call for. */
export function isValidTurnOrder(
  order: string[],
  holdings: Holding[],
): boolean {
  const count = (xs: string[]) => {
    const m = new Map<string, number>();
    for (const x of xs) m.set(x, (m.get(x) ?? 0) + 1);
    return m;
  };
  const want = count(turnTokens(holdings));
  const got = count(order);
  return (
    order.length === turnTokens(holdings).length &&
    got.size === want.size &&
    [...want].every(([t, n]) => got.get(t) === n)
  );
}

/**
 * Lottery over turns: whole slots are sorted by sha256(seed + ':' + userId)
 * for the first slot and sha256(seed + ':' + userId + ':' + k) for slot
 * k ≥ 2; a shared slot by sha256(seed + ':' + idA + '+' + idB) with the ids
 * sorted. With one whole slot each this is exactly the original member
 * lottery, so draws made before slots existed still verify.
 */
export function lotteryOrderSlots(seed: string, holdings: Holding[]): string[] {
  return [
    ...holdings.flatMap((h) =>
      Array.from({ length: h.slots }, (_, i) => ({
        id: h.userId,
        key: sha256Hex(
          i === 0 ? `${seed}:${h.userId}` : `${seed}:${h.userId}:${i + 1}`,
        ),
      })),
    ),
    ...sharedPairs(holdings).map(([a, b]) => {
      const id = pairToken(a, b);
      return { id, key: sha256Hex(`${seed}:${id}`) };
    }),
  ]
    .sort((a, b) => byId(a.key, b.key))
    .map((x) => x.id);
}

/** Only members holding more than one slot, sorted, for signed terms and the ledger. */
export function extraSlots(holdings: Holding[]): Record<string, number> | null {
  const many = holdings
    .filter((h) => h.slots > 1)
    .sort((a, b) => byId(a.userId, b.userId));
  return many.length === 0
    ? null
    : Object.fromEntries(many.map((h) => [h.userId, h.slots]));
}

/**
 * The unit totals are counted in: a whole contribution, or half of one once
 * any slot is shared, so count × unit = total stays whole numbers.
 */
export function shareUnitMinor(unitMinor: number, shared: boolean): number {
  return shared ? unitMinor / 2 : unitMinor;
}

/** Halves must split into halves again (each partner's half of a pot). */
export function canShareSlots(unitMinor: number): boolean {
  return unitMinor % 4 === 0;
}
