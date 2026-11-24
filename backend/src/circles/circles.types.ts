import type { AgreementTerms } from './domain/agreement';
import type { PaymentMethod } from '../ledger/ledger.types';
import type { MemberRole } from './circle-role.guard';
import type { PayoutKind } from '../payouts/payout-details';
import type {
  PayoutSummary,
  PayoutChangeNotice,
  SharedPayoutMethod,
} from '../payouts/payouts.service';
import type {
  CircleStatus,
  CollectionMode,
  MemberCycleStatus,
} from './circles.repository';
import type { CircleInterval } from './domain/schedule';
import type { TurnRule } from './dto/circles.dto';

export interface Total {
  count: number;
  unitMinor: number;
  totalMinor: number;
  entryIds: string[];
}

export interface MyContribution {
  entryId: string;
  reference: string | null;
  method: PaymentMethod | null;
  recordedAt: string | null;
  verifiedAt: string | null;
}

export interface CircleSummary {
  id: string;
  name: string;
  publicCode: string;
  joinCode: string | null;
  role: MemberRole;
  status: CircleStatus;
  collectionMode: CollectionMode;
  contributionMinor: number;
  interval: CircleInterval;
  intervalDays: number | null;
  turnRule: TurnRule;
  plannedCycles: number;
  memberCount: number;
  firstDueDate: string | null;
  /** My first turn once started. */
  myTurn: number | null;
  /** Every turn I hold, one per slot (CF-CE-03). */
  myTurns: number[];
  mySlots: number;
  currentCycle: null | {
    number: number;
    dueDate: string;
    myStatus: MemberCycleStatus | null;
    /** What I owe this cycle: unit × my slots, 0 while I receive. */
    myDueMinor: number;
    myContribution: MyContribution | null;
    recipient: { userId: string; displayName: string; isYou: boolean } | null;
    /** Shared turn: the second partner receiving half. */
    recipientPartner: {
      userId: string;
      displayName: string;
      isYou: boolean;
    } | null;
  };
}

export interface CircleDetail extends CircleSummary {
  members: {
    userId: string;
    displayName: string;
    avatarUrl: string | null;
    role: MemberRole;
    payoutPosition: number | null;
    /** Slots held: pays unit × slots, receives once per slot. */
    slots: number;
    /** The other half of a shared slot (then slots is 0). */
    halfPartnerId: string | null;
    /** Cycle numbers this member receives, once started. */
    turns: number[];
    isYou: boolean;
    joinedCycle: number;
    /** Identity tier: 0 phone, 1 NIC + selfie (shown as "Verified"), 2 bank. */
    kycTier: number;
    /** Kinds only; never details. Ready = at least one way to pay them. */
    payout: { ready: boolean; kinds: PayoutKind[] };
  }[];
  /** My methods shared with this circle (masked). */
  myPayout: PayoutSummary[];
  setup: {
    seatsTotal: number;
    seatsTaken: number;
    pendingInvitations: number;
    membersMissingPayout: string[];
    /** Members who have not signed the current agreement terms. */
    membersMissingAgreement: string[];
    /** Large circles only: members who must verify their identity first. */
    membersNeedingVerification: string[];
    canStart: boolean;
  };
  /** What every member signs before the circle starts. */
  agreement: {
    terms: AgreementTerms;
    termsHash: string;
    signedUserIds: string[];
    signedByMe: boolean;
    mySignedAt: string | null;
  };
  /** Pot above LKR 100,000 per turn or more than 10 members. */
  largeCircle: boolean;
  /** Organizer only; empty for members. */
  invitations: {
    id: string;
    invitedAt: string;
    person: InvitePerson;
  }[];
  cycles: {
    number: number;
    dueDate: string;
    status: 'open' | 'closed';
    recipientUserId: string | null;
    /** Shared turn: the second partner; the pot is split equally. */
    recipientPartnerUserId: string | null;
    closedAt: string | null;
    /** The recipient confirmed they received the pot. */
    payoutConfirmedAt: string | null;
    /** Who has confirmed (each partner of a shared turn confirms). */
    payoutConfirmedBy: string[];
  }[];
  lottery: {
    commitment: string | null;
    seed: string | null;
    committedAt: string | null;
    revealedAt: string | null;
  };
  current: null | {
    number: number;
    dueDate: string;
    members: {
      userId: string;
      displayName: string;
      status: MemberCycleStatus;
      contributionEntryId: string | null;
      reference: string | null;
      method: PaymentMethod | null;
      recordedAt: string | null;
      verifiedAt: string | null;
      dueMinor: number;
    }[];
    totals: {
      verified: Total;
      awaiting: Total;
      unpaid: { count: number; userIds: string[] };
      membersDue: number;
      /** Slots paying this cycle; sharesDue × unit = expectedMinor. */
      sharesDue: number;
      expectedMinor: number;
    };
  };
}

export interface InvitePerson {
  id: string;
  fullName: string;
  username: string | null;
  avatarUrl: string | null;
}

export interface InvitablePal extends InvitePerson {
  state: 'member' | 'invited' | 'available';
  invitationId: string | null;
}

export interface MyInvitation {
  id: string;
  message: string | null;
  invitedAt: string;
  organizer: InvitePerson;
  circle: {
    id: string;
    name: string;
    contributionMinor: number;
    interval: CircleInterval;
    intervalDays: number | null;
    turnRule: TurnRule;
    plannedCycles: number;
    collectionMode: CollectionMode;
    firstDueDate: string | null;
    memberCount: number;
    seatsLeft: number;
    /** The pot each member receives on their turn, with its arithmetic. */
    payout: Total;
    palsInside: string[];
  };
}

/** Who to pay this cycle and how, for the signed-in member. */
export interface PayTo {
  cycleNumber: number;
  dueDate: string;
  collectionMode: CollectionMode;
  /** You are the one being paid this cycle. */
  youReceive: boolean;
  payee: InvitePerson;
  /** What to send: one contribution, or the verified pot when the organizer hands it over. */
  amount: Total;
  /** Suggested text for the bank or wallet note, so the payee can match it. */
  reference: string;
  methods: SharedPayoutMethod[];
  /** The payee changed where they are paid in the last 48 hours. */
  recentChange: PayoutChangeNotice | null;
  /**
   * A shared turn: the second partner, paid the same half (amount above is
   * already half of what is owed). Null otherwise.
   */
  alsoPay: null | {
    payee: InvitePerson;
    amount: Total;
    methods: SharedPayoutMethod[];
    recentChange: PayoutChangeNotice | null;
  };
  /** A shared turn I receive: my half of the verified pot so far. */
  myShareMinor: number | null;
}
