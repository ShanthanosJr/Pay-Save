import type { KycExpected, KycReading } from './kyc-provider';

export type KycStatus = 'approved' | 'rejected' | 'needs_review';

export type KycReason =
  | 'nic_unreadable'
  | 'nic_mismatch'
  | 'name_mismatch'
  | 'liveness_failed'
  | 'liveness_unknown'
  | 'face_mismatch'
  | 'face_unknown';

export interface KycDecision {
  status: KycStatus;
  reasons: KycReason[];
  nicMatches: boolean | null;
  nameMatches: boolean | null;
}

/** Below this the selfie is treated as a different person. */
export const FACE_MATCH_APPROVE_BP = 8500;
export const FACE_MATCH_REJECT_BP = 6000;

const normalizeNic = (v: string) => v.replace(/\s+/g, '').toUpperCase();

const tokens = (name: string): string[] =>
  name
    .toLowerCase()
    .normalize('NFKC')
    .split(/[^\p{L}\p{M}]+/u)
    .filter((t) => t.length >= 2);

/**
 * Sri Lankan NICs carry the full legal name ("Herath Mudiyanselage Amaya
 * Kumari Perera"); people usually type a shorter one ("Amaya Perera").
 * The typed name matches when most of its words appear in the NIC name.
 */
export function namesMatch(typed: string, onNic: string): boolean {
  const mine = tokens(typed);
  const theirs = new Set(tokens(onNic));
  if (mine.length === 0 || theirs.size === 0) return false;
  const found = mine.filter((t) => theirs.has(t)).length;
  return found >= Math.max(1, Math.ceil(mine.length * 0.6));
}

/**
 * Hard failures (another person's NIC, a failed liveness or a clearly
 * different face) are rejected; anything uncertain goes to a person.
 */
export function decideKyc(
  expected: KycExpected,
  reading: KycReading,
): KycDecision {
  const reasons: KycReason[] = [];
  let hard = false;

  const nicMatches =
    reading.nic === null
      ? null
      : normalizeNic(reading.nic) === normalizeNic(expected.nic);
  if (nicMatches === null) reasons.push('nic_unreadable');
  else if (!nicMatches) {
    reasons.push('nic_mismatch');
    hard = true;
  }

  const nameMatches =
    reading.fullName === null
      ? null
      : namesMatch(expected.fullName, reading.fullName);
  if (nameMatches === false) reasons.push('name_mismatch');

  if (reading.livenessPassed === null) reasons.push('liveness_unknown');
  else if (!reading.livenessPassed) {
    reasons.push('liveness_failed');
    hard = true;
  }

  const face = reading.faceMatchBp;
  if (face === null) reasons.push('face_unknown');
  else if (face < FACE_MATCH_REJECT_BP) {
    reasons.push('face_mismatch');
    hard = true;
  } else if (face < FACE_MATCH_APPROVE_BP) reasons.push('face_mismatch');

  const status: KycStatus = hard
    ? 'rejected'
    : reasons.length === 0
      ? 'approved'
      : 'needs_review';
  return { status, reasons, nicMatches, nameMatches };
}
