import { sha256Hex } from '../../common/crypto/hash';

/**
 * Slots (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-03). A slot is one turn to
 * receive the pot and one contribution per cycle. A member may hold several:
 * they pay unit × slots each cycle and receive once per slot. In a cycle
 * they receive, none of their slots pays (nobody pays themself).
 */
export const MAX_SLOTS_PER_MEMBER = 5;

export interface Holding {
  userId: string;
  slots: number;
}

/** Total slots held, i.e. seats taken and, once started, turns. */
export function totalSlots(holdings: Holding[]): number {
  return holdings.reduce((sum, h) => sum + h.slots, 0);
}

/** Every member once per slot, in the given member order. */
export function expandSlots(holdings: Holding[]): string[] {
  return holdings.flatMap((h) => Array<string>(h.slots).fill(h.userId));
}

/** True when the order gives each member exactly as many turns as slots. */
export function isValidTurnOrder(
  order: string[],
  holdings: Holding[],
): boolean {
  if (order.length !== totalSlots(holdings)) return false;
  const want = new Map(holdings.map((h) => [h.userId, h.slots]));
  const got = new Map<string, number>();
  for (const id of order) got.set(id, (got.get(id) ?? 0) + 1);
  return (
    got.size === want.size && [...want].every(([id, n]) => got.get(id) === n)
  );
}

/**
 * Lottery over slots: each slot sorted by sha256(seed + ':' + userId) for
 * the first slot and sha256(seed + ':' + userId + ':' + k) for slot k ≥ 2.
 * With one slot each this is exactly the original member lottery, so draws
 * made before slots existed still verify.
 */
export function lotteryOrderSlots(seed: string, holdings: Holding[]): string[] {
  return holdings
    .flatMap((h) =>
      Array.from({ length: h.slots }, (_, i) => ({
        id: h.userId,
        key: sha256Hex(
          i === 0 ? `${seed}:${h.userId}` : `${seed}:${h.userId}:${i + 1}`,
        ),
      })),
    )
    .sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .map((x) => x.id);
}

/** Only members holding more than one slot, sorted, for signed terms and the ledger. */
export function extraSlots(holdings: Holding[]): Record<string, number> | null {
  const many = holdings
    .filter((h) => h.slots > 1)
    .sort((a, b) => (a.userId < b.userId ? -1 : a.userId > b.userId ? 1 : 0));
  return many.length === 0
    ? null
    : Object.fromEntries(many.map((h) => [h.userId, h.slots]));
}
