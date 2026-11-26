import { formatLkr } from '../reminders/reminder-templates';
import type { Language } from '../users/users.repository';

/** What a push says, in the reader's language. Sinhala and Tamil: TODO(translate) review. */
export interface PushContext {
  kind: string;
  circle: string | null;
  payload: Record<string, unknown>;
}

type Text = { title: string; body: string };
type Render = (c: Ctx) => Text;

interface Ctx {
  circle: string;
  cycle: number;
  ref: string;
  amount: string;
  days: number;
  sender: string;
}

const num = (v: unknown): number => (typeof v === 'number' ? v : 0);
const str = (v: unknown): string => (typeof v === 'string' ? v : '');

const T: Record<string, Record<Language, Render>> = {
  payment_recorded: {
    en: (c) => ({
      title: 'Payment to verify',
      body: `${c.ref} · ${c.circle} · cycle ${c.cycle}`,
    }),
    si: (c) => ({
      title: 'තහවුරු කළ යුතු ගෙවීමක්',
      body: `${c.ref} · ${c.circle} · චක්‍රය ${c.cycle}`,
    }),
    ta: (c) => ({
      title: 'உறுதிப்படுத்த வேண்டிய கட்டணம்',
      body: `${c.ref} · ${c.circle} · சுற்று ${c.cycle}`,
    }),
  },
  payment_recorded_for_you: {
    en: (c) => ({
      title: 'A payment was recorded for you',
      body: `${c.circle} · cycle ${c.cycle} · ${c.amount}`,
    }),
    si: (c) => ({
      title: 'ඔබ වෙනුවෙන් ගෙවීමක් සටහන් කළා',
      body: `${c.circle} · චක්‍රය ${c.cycle} · ${c.amount}`,
    }),
    ta: (c) => ({
      title: 'உங்களுக்காக ஒரு கட்டணம் பதிவு செய்யப்பட்டது',
      body: `${c.circle} · சுற்று ${c.cycle} · ${c.amount}`,
    }),
  },
  payment_verified: {
    en: (c) => ({ title: 'Payment verified', body: `${c.ref} · ${c.circle}` }),
    si: (c) => ({ title: 'ගෙවීම තහවුරු කළා', body: `${c.ref} · ${c.circle}` }),
    ta: (c) => ({
      title: 'கட்டணம் உறுதிப்படுத்தப்பட்டது',
      body: `${c.ref} · ${c.circle}`,
    }),
  },
  payment_rejected: {
    en: (c) => ({
      title: 'Payment not accepted',
      body: `${c.ref} · ${c.circle}. Open the app to see why.`,
    }),
    si: (c) => ({
      title: 'ගෙවීම පිළිගත්තේ නැත',
      body: `${c.ref} · ${c.circle}. හේතුව බැලීමට ඇප් එක විවෘත කරන්න.`,
    }),
    ta: (c) => ({
      title: 'கட்டணம் ஏற்கப்படவில்லை',
      body: `${c.ref} · ${c.circle}. காரணத்தைப் பார்க்க செயலியைத் திறக்கவும்.`,
    }),
  },
  cycle_closed: {
    en: (c) => ({ title: `Cycle ${c.cycle} closed`, body: c.circle }),
    si: (c) => ({ title: `චක්‍රය ${c.cycle} වසා දැමුණා`, body: c.circle }),
    ta: (c) => ({ title: `சுற்று ${c.cycle} முடிந்தது`, body: c.circle }),
  },
  payout_due_to_you: {
    en: (c) => ({
      title: 'Your pot is ready',
      body: `${c.circle} · cycle ${c.cycle} · ${c.amount}`,
    }),
    si: (c) => ({
      title: 'ඔබගේ මුදල සූදානම්',
      body: `${c.circle} · චක්‍රය ${c.cycle} · ${c.amount}`,
    }),
    ta: (c) => ({
      title: 'உங்கள் தொகை தயார்',
      body: `${c.circle} · சுற்று ${c.cycle} · ${c.amount}`,
    }),
  },
  circle_started: {
    en: (c) => ({ title: 'Your circle has started', body: c.circle }),
    si: (c) => ({ title: 'ඔබගේ කවය ආරම්භ විය', body: c.circle }),
    ta: (c) => ({ title: 'உங்கள் குழு தொடங்கியது', body: c.circle }),
  },
  circle_invitation: {
    en: (c) => ({ title: 'You are invited to a circle', body: c.circle }),
    si: (c) => ({ title: 'ඔබට කවයකට ආරාධනා ලැබී ඇත', body: c.circle }),
    ta: (c) => ({ title: 'ஒரு குழுவில் சேர அழைப்பு', body: c.circle }),
  },
  member_joined: {
    en: (c) => ({ title: 'A member joined', body: c.circle }),
    si: (c) => ({ title: 'සාමාජිකයෙක් එක් වුණා', body: c.circle }),
    ta: (c) => ({ title: 'ஒரு உறுப்பினர் சேர்ந்தார்', body: c.circle }),
  },
  member_removed: {
    en: (c) => ({ title: 'Circle membership changed', body: c.circle }),
    si: (c) => ({ title: 'කවයේ සාමාජිකත්වය වෙනස් විය', body: c.circle }),
    ta: (c) => ({ title: 'குழு உறுப்பினர் மாற்றம்', body: c.circle }),
  },
  reminder_due: {
    en: (c) => ({
      title:
        c.days === 0 ? 'Payment due today' : `Payment due in ${c.days} day(s)`,
      body: `${c.circle} · cycle ${c.cycle} · ${c.amount}`,
    }),
    si: (c) => ({
      title:
        c.days === 0 ? 'අද ගෙවිය යුතුයි' : `තව දින ${c.days}කින් ගෙවිය යුතුයි`,
      body: `${c.circle} · චක්‍රය ${c.cycle} · ${c.amount}`,
    }),
    ta: (c) => ({
      title:
        c.days === 0
          ? 'இன்று செலுத்த வேண்டும்'
          : `இன்னும் ${c.days} நாளில் செலுத்த வேண்டும்`,
      body: `${c.circle} · சுற்று ${c.cycle} · ${c.amount}`,
    }),
  },
  reminder_overdue: {
    en: (c) => ({
      title: 'Payment overdue',
      body: `${c.circle} · cycle ${c.cycle} · ${c.amount}`,
    }),
    si: (c) => ({
      title: 'ගෙවීම ප්‍රමාදයි',
      body: `${c.circle} · චක්‍රය ${c.cycle} · ${c.amount}`,
    }),
    ta: (c) => ({
      title: 'கட்டணம் தாமதம்',
      body: `${c.circle} · சுற்று ${c.cycle} · ${c.amount}`,
    }),
  },
  organizer_nudge: {
    en: (c) => ({
      title: 'Reminder from your organizer',
      body: `${c.circle} · cycle ${c.cycle} · ${c.amount}`,
    }),
    si: (c) => ({
      title: 'සංවිධායකගෙන් මතක් කිරීමක්',
      body: `${c.circle} · චක්‍රය ${c.cycle} · ${c.amount}`,
    }),
    ta: (c) => ({
      title: 'அமைப்பாளரிடமிருந்து நினைவூட்டல்',
      body: `${c.circle} · சுற்று ${c.cycle} · ${c.amount}`,
    }),
  },
  payout_details_changed: {
    en: (c) => ({
      title: 'Payment details changed',
      body: `${c.circle}: check by phone before paying a new account.`,
    }),
    si: (c) => ({
      title: 'ගෙවීම් විස්තර වෙනස් විය',
      body: `${c.circle}: නව ගිණුමකට ගෙවීමට පෙර දුරකථනයෙන් තහවුරු කරන්න.`,
    }),
    ta: (c) => ({
      title: 'கட்டண விவரங்கள் மாறின',
      body: `${c.circle}: புதிய கணக்குக்குச் செலுத்தும் முன் தொலைபேசியில் உறுதிசெய்யுங்கள்.`,
    }),
  },
  payout_confirmed: {
    en: (c) => ({
      title: 'Pot received',
      body: `${c.circle} · cycle ${c.cycle}`,
    }),
    si: (c) => ({
      title: 'මුදල් ලැබුණා',
      body: `${c.circle} · චක්‍රය ${c.cycle}`,
    }),
    ta: (c) => ({
      title: 'தொகை பெறப்பட்டது',
      body: `${c.circle} · சுற்று ${c.cycle}`,
    }),
  },
  swap_requested: {
    en: (c) => ({
      title: 'A member asks to swap turns',
      body: `${c.circle} · your turn in cycle ${c.cycle}`,
    }),
    si: (c) => ({
      title: 'සාමාජිකයෙක් වාර මාරු කිරීමට ඉල්ලයි',
      body: `${c.circle} · චක්‍රය ${c.cycle} හි ඔබේ වාරය`,
    }),
    ta: (c) => ({
      title: 'ஒரு உறுப்பினர் சுற்றுகளை மாற்றக் கேட்கிறார்',
      body: `${c.circle} · சுற்று ${c.cycle} இல் உங்கள் முறை`,
    }),
  },
  swap_accepted: {
    en: (c) => ({
      title: 'A turn swap needs your approval',
      body: `${c.circle} · cycle ${c.cycle}`,
    }),
    si: (c) => ({
      title: 'වාර මාරුවක් ඔබේ අනුමැතිය බලාපොරොත්තු වේ',
      body: `${c.circle} · චක්‍රය ${c.cycle}`,
    }),
    ta: (c) => ({
      title: 'சுற்று மாற்றத்திற்கு உங்கள் ஒப்புதல் தேவை',
      body: `${c.circle} · சுற்று ${c.cycle}`,
    }),
  },
  swap_approved: {
    en: (c) => ({
      title: 'Turn swap approved',
      body: `${c.circle} · your turn is now cycle ${c.cycle}`,
    }),
    si: (c) => ({
      title: 'වාර මාරුව අනුමත විය',
      body: `${c.circle} · ඔබේ වාරය දැන් චක්‍රය ${c.cycle}`,
    }),
    ta: (c) => ({
      title: 'சுற்று மாற்றம் அங்கீகரிக்கப்பட்டது',
      body: `${c.circle} · உங்கள் முறை இப்போது சுற்று ${c.cycle}`,
    }),
  },
  swap_declined: {
    en: (c) => ({
      title: 'Turn swap not agreed',
      body: `${c.circle} · your turn stays as it was`,
    }),
    si: (c) => ({
      title: 'වාර මාරුවට එකඟ නොවීය',
      body: `${c.circle} · ඔබේ වාරය පෙර පරිදිම පවතී`,
    }),
    ta: (c) => ({
      title: 'சுற்று மாற்றம் ஏற்கப்படவில்லை',
      body: `${c.circle} · உங்கள் முறை முன்பு போலவே இருக்கும்`,
    }),
  },
  default_marked: {
    en: (c) => ({
      title: 'Missed payment marked as a default',
      body: `${c.circle} · cycle ${c.cycle} · ${c.amount}`,
    }),
    si: (c) => ({
      title: 'නොගෙවූ මුදල පැහැර හැරීමක් ලෙස සටහන් විය',
      body: `${c.circle} · චක්‍රය ${c.cycle} · ${c.amount}`,
    }),
    ta: (c) => ({
      title: 'செலுத்தாத தொகை தவறலாகப் பதிவானது',
      body: `${c.circle} · சுற்று ${c.cycle} · ${c.amount}`,
    }),
  },
  evidence_pack_issued: {
    en: (c) => ({
      title: 'An evidence pack was made about your payments',
      body: `${c.circle}: the organizer printed your record. You can see it in the circle's history.`,
    }),
    si: (c) => ({
      title: 'ඔබේ ගෙවීම් පිළිබඳ සාක්ෂි පැකේජයක් සෑදුවා',
      body: `${c.circle}: සංවිධායක ඔබේ වාර්තාව මුද්‍රණය කළා. එය සීට්ටුවේ ඉතිහාසයේ දැකිය හැක.`,
    }),
    ta: (c) => ({
      title: 'உங்கள் கொடுப்பனவுகள் பற்றிய சான்றுத் தொகுப்பு உருவாக்கப்பட்டது',
      body: `${c.circle}: ஒருங்கிணைப்பாளர் உங்கள் பதிவை அச்சிட்டார். சீட்டின் வரலாற்றில் காணலாம்.`,
    }),
  },
  circle_cancelled: {
    en: (c) => ({
      title: 'Circle cancelled',
      body: `The organizer cancelled ${c.circle} before it started. Nothing is owed.`,
    }),
    si: (c) => ({
      title: 'සීට්ටුව අවලංගු කළා',
      body: `ආරම්භ වීමට පෙර සංවිධායක ${c.circle} අවලංගු කළා. කිසිවක් ගෙවිය යුතු නැත.`,
    }),
    ta: (c) => ({
      title: 'சீட்டு ரத்து செய்யப்பட்டது',
      body: `தொடங்குவதற்கு முன் ஒருங்கிணைப்பாளர் ${c.circle} ஐ ரத்து செய்தார். எதுவும் செலுத்த வேண்டியதில்லை.`,
    }),
  },
  agreement_ready: {
    en: (c) => ({
      title: 'Everyone signed',
      body: `${c.circle} is ready to start.`,
    }),
    si: (c) => ({
      title: 'සැමදෙනා අත්සන් කළා',
      body: `${c.circle} ආරම්භ කිරීමට සූදානම්.`,
    }),
    ta: (c) => ({
      title: 'அனைவரும் கையொப்பமிட்டனர்',
      body: `${c.circle} தொடங்கத் தயார்.`,
    }),
  },
  chat_message: {
    // the message text is never put on the lock screen (shared phones)
    en: (c) => ({ title: c.sender, body: 'New message' }),
    si: (c) => ({ title: c.sender, body: 'නව පණිවිඩයක්' }),
    ta: (c) => ({ title: c.sender, body: 'புதிய செய்தி' }),
  },
};

const GENERIC: Record<Language, Render> = {
  en: (c) => ({
    title: 'Pay&Save',
    body: c.circle ? `New update in ${c.circle}` : 'You have a new update',
  }),
  si: (c) => ({
    title: 'Pay&Save',
    body: c.circle
      ? `${c.circle} හි නව යාවත්කාලීනයක්`
      : 'ඔබට නව යාවත්කාලීනයක් ඇත',
  }),
  ta: (c) => ({
    title: 'Pay&Save',
    body: c.circle
      ? `${c.circle}-இல் புதிய தகவல்`
      : 'உங்களுக்கு ஒரு புதிய தகவல்',
  }),
};

export function pushText(language: Language, p: PushContext): Text {
  const ctx: Ctx = {
    circle: p.circle ?? '',
    cycle: num(p.payload.cycleNumber),
    ref: str(p.payload.reference),
    amount: formatLkr(num(p.payload.amountMinor) || num(p.payload.totalMinor)),
    days: num(p.payload.daysLeft),
    sender: str(p.payload.senderName) || 'Pay&Save',
  };
  return (T[p.kind]?.[language] ?? GENERIC[language])(ctx);
}

/** Everything the app needs to open the right screen; FCM data must be strings. */
export function pushData(
  id: number,
  p: PushContext & { circleId: string | null },
): Record<string, string> {
  const data: Record<string, string> = { kind: p.kind, pushId: String(id) };
  if (p.circleId) data.circleId = p.circleId;
  for (const k of ['chatId', 'invitationId', 'disputeId', 'entryId'])
    if (typeof p.payload[k] === 'string') data[k] = p.payload[k];
  return data;
}
