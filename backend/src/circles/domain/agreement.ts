import { createHash } from 'node:crypto';
import type { CircleRecord } from '../circles.repository';
import { extraSlots, sharedPairs, type Holding } from './slots';

/**
 * The circle agreement every member signs before the circle starts
 * (docs/COMMERCIAL_MASTER_PLAN.md CF-CE-09). The app renders the wording
 * in the member's language from these terms; the hash binds a signature to
 * exactly these terms, so changing any of them needs everyone to sign again.
 * The number of members is deliberately not a term: people join after
 * others have signed, and the rule ("one contribution each turn, one turn
 * per member, until everyone has received the pot once") does not change.
 * Signed in the app, it is an electronic contract (Electronic Transactions
 * Act No. 19 of 2006) and evidence if a member stops paying.
 */
export const AGREEMENT_VERSION = 'circle-agreement-v1';

export interface AgreementTerms {
  version: string;
  circleId: string;
  name: string;
  contributionMinor: number;
  interval: string;
  /** Only present for a 'custom' interval, so older circles keep their hash. */
  intervalDays?: number;
  /**
   * Members holding more than one slot (userId → slots). Absent when everyone
   * holds one, so older circles keep their hash. Changing anyone's slots
   * changes the pot, so everyone signs again.
   */
  slots?: Record<string, number>;
  /** Shared half slots as sorted id pairs; absent when none. */
  shared?: [string, string][];
  /** Grace period in days and late fee; each absent when 0 (CF-CE-04). */
  graceDays?: number;
  lateFeeMinor?: number;
  turnRule: string;
  collectionMode: string;
  firstDueDate: string | null;
}

export function agreementTerms(
  c: CircleRecord,
  holdings: Holding[] = [],
): AgreementTerms {
  const slots = extraSlots(holdings);
  const shared = sharedPairs(holdings);
  return {
    version: AGREEMENT_VERSION,
    circleId: c.id,
    name: c.name,
    contributionMinor: c.contributionMinor,
    interval: c.interval,
    ...(c.intervalDays != null ? { intervalDays: c.intervalDays } : {}),
    turnRule: c.turnRule,
    collectionMode: c.collectionMode,
    firstDueDate: c.firstDueDate,
    ...(slots ? { slots } : {}),
    ...(shared.length > 0 ? { shared } : {}),
    ...(c.graceDays > 0 ? { graceDays: c.graceDays } : {}),
    ...(c.lateFeeMinor > 0 ? { lateFeeMinor: c.lateFeeMinor } : {}),
  };
}

/** sha256 over the terms with keys in a fixed order. */
export function agreementHash(terms: AgreementTerms): string {
  const canonical = JSON.stringify(
    Object.fromEntries(
      Object.entries(terms).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)),
    ),
  );
  return createHash('sha256').update(canonical).digest('hex');
}
