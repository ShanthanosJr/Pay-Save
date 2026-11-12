/**
 * Product analytics without personal data (CF-OP-05). Only these event
 * names are stored; anything else is dropped. Props are short primitives,
 * and any value that looks like a phone, email, NIC or account number is
 * dropped too, so a coding mistake in the app cannot leak one.
 */
export const ANALYTICS_EVENTS = [
  'app_open',
  'screen_view',
  'sign_up_started',
  'sign_up_completed',
  'login',
  'circle_created',
  'circle_joined',
  'agreement_signed',
  'circle_started',
  'payment_recorded',
  'payment_verified',
  'cycle_closed',
  'payout_confirmed',
  'kyc_started',
  'kyc_submitted',
  'reminders_enabled',
  'statement_exported',
  'support_ticket_created',
  'report_sent',
  'app_lock_enabled',
  'push_opened',
  'update_prompt_shown',
] as const;

const KNOWN = new Set<string>(ANALYTICS_EVENTS);
const MAX_PROPS = 10;

/** 7+ digits in a row (phones, NICs, accounts) or an email address. */
const LOOKS_PERSONAL = /\d[\d\s-]{6,}\d|@/;

export type PropValue = string | number | boolean;

export function isKnownEvent(name: string): boolean {
  return KNOWN.has(name);
}

export function cleanProps(raw: unknown): Record<string, PropValue> {
  const out: Record<string, PropValue> = {};
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return out;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_PROPS) break;
    if (!/^[a-z][a-z0-9_]{0,29}$/.test(k)) continue;
    if (typeof v === 'boolean') out[k] = v;
    else if (typeof v === 'number' && Number.isFinite(v)) out[k] = v;
    else if (typeof v === 'string' && v.length <= 60 && !LOOKS_PERSONAL.test(v))
      out[k] = v;
  }
  return out;
}
