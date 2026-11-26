import '../payouts/payout_models.dart';
import '../widgets/ps_status_badge.dart';

// Mirrors the M1 API contract. Money is always integer minor units.

enum CircleInterval { daily, weekly, fortnightly, monthly, custom }

enum TurnRule { fixed, lottery, needBased }

enum CircleStatus { draft, active, completed }

enum CircleRole { organizer, member }

enum PaymentMethod { cash, bankTransfer, lankaqr, mobileWallet }

/// Who members pay each cycle.
enum CollectionMode {
  /// Every member pays this cycle's turn recipient.
  directToRecipient,

  /// Members pay the organizer, who hands the pot to the recipient.
  viaOrganizer,
}

enum LedgerType {
  contributionRecorded,
  contributionVerified,
  correction,
  payout,
  memberAdded,
  memberRemoved,
  turnOrderSet,
  cycleClosed,
  agreementSigned,
  payoutConfirmed,

  /// A payment recorded after the grace period (CF-CE-04); targets it.
  lateFee,

  /// Two members traded turns (CF-CE-05).
  turnSwapped,

  /// The organizer marked a missed payment as a default (CF-CE-11).
  defaultMarked,

  /// An evidence pack PDF was issued about a member.
  evidencePackIssued,

  /// A type this version of the app does not know yet.
  unknown,
}

String _snake(String camel) => camel.replaceAllMapped(RegExp('[A-Z]'), (m) => '_${m[0]!.toLowerCase()}');

T _enum<T extends Enum>(List<T> values, Object? raw, T fallback) {
  for (final v in values) {
    if (_snake(v.name) == raw) return v;
  }
  return fallback;
}

String wireName(Enum e) => _snake(e.name);

ContributionStatus contributionStatusFrom(Object? raw) => switch (raw) {
      'verified' => ContributionStatus.verified,
      'recorded' => ContributionStatus.recorded,
      'overdue' => ContributionStatus.overdue,
      _ => ContributionStatus.due,
    };

DateTime? _ts(Object? v) => v == null ? null : DateTime.parse(v as String).toLocal();
DateTime _date(Object? v) => DateTime.parse(v as String);
int _int(Object? v) => (v as num).toInt();

class Total {
  const Total({required this.count, required this.unitMinor, required this.totalMinor, required this.entryIds});

  final int count;
  final int unitMinor;
  final int totalMinor;
  final List<String> entryIds;

  factory Total.fromJson(Map<String, dynamic> j) => Total(
        count: _int(j['count']),
        unitMinor: _int(j['unitMinor']),
        totalMinor: _int(j['totalMinor']),
        entryIds: (j['entryIds'] as List? ?? const []).cast<String>(),
      );
}

class Recipient {
  const Recipient({required this.userId, required this.displayName, required this.isYou});

  final String userId;
  final String displayName;
  final bool isYou;

  factory Recipient.fromJson(Map<String, dynamic> j) => Recipient(
        userId: j['userId'] as String,
        displayName: j['displayName'] as String,
        isYou: j['isYou'] as bool? ?? false,
      );
}

class MyContribution {
  const MyContribution({
    required this.entryId,
    required this.reference,
    required this.method,
    required this.recordedAt,
    this.verifiedAt,
  });

  final String entryId;
  final String reference;
  final PaymentMethod? method;
  final DateTime recordedAt;
  final DateTime? verifiedAt;

  factory MyContribution.fromJson(Map<String, dynamic> j) => MyContribution(
        entryId: j['entryId'] as String,
        reference: j['reference'] as String,
        method: j['method'] == null ? null : _enum(PaymentMethod.values, j['method'], PaymentMethod.cash),
        recordedAt: _ts(j['recordedAt'])!,
        verifiedAt: _ts(j['verifiedAt']),
      );
}

class CurrentCycleSummary {
  const CurrentCycleSummary({
    required this.number,
    required this.dueDate,
    required this.myStatus,
    required this.recipient,
    this.recipientPartner,
    this.myContribution,
    this.myDueMinor,
    this.graceUntil,
    this.myLateFeeMinor = 0,
  });

  final int number;
  final DateTime dueDate;
  final ContributionStatus myStatus;
  final Recipient? recipient;

  /// Shared turn: the second partner receiving half.
  final Recipient? recipientPartner;

  /// I receive this cycle, alone or as one of the partners.
  bool get iReceive => (recipient?.isYou ?? false) || (recipientPartner?.isYou ?? false);
  final MyContribution? myContribution;

  /// What I owe this cycle: unit × my slots (0 while I receive). Null from
  /// servers before slots existed; use [CircleSummary.myDueMinor].
  final int? myDueMinor;

  /// Last day to pay without being overdue (due date + grace days).
  final DateTime? graceUntil;

  /// Late fee on my payment: charged, or due now if I pay after grace.
  final int myLateFeeMinor;

  factory CurrentCycleSummary.fromJson(Map<String, dynamic> j) => CurrentCycleSummary(
        number: _int(j['number']),
        dueDate: _date(j['dueDate']),
        myStatus: contributionStatusFrom(j['myStatus']),
        recipient: j['recipient'] == null ? null : Recipient.fromJson(j['recipient'] as Map<String, dynamic>),
        recipientPartner: j['recipientPartner'] == null
            ? null
            : Recipient.fromJson(j['recipientPartner'] as Map<String, dynamic>),
        myContribution: j['myContribution'] == null
            ? null
            : MyContribution.fromJson(j['myContribution'] as Map<String, dynamic>),
        myDueMinor: j['myDueMinor'] == null ? null : _int(j['myDueMinor']),
        graceUntil: j['graceUntil'] == null ? null : _date(j['graceUntil']),
        myLateFeeMinor: _int(j['myLateFeeMinor'] ?? 0),
      );
}

class CircleSummary {
  const CircleSummary({
    required this.id,
    required this.name,
    required this.publicCode,
    required this.joinCode,
    required this.role,
    required this.status,
    required this.contributionMinor,
    required this.interval,
    required this.turnRule,
    required this.plannedCycles,
    required this.memberCount,
    this.intervalDays,
    this.graceDays = 0,
    this.lateFeeMinor = 0,
    required this.firstDueDate,
    this.myTurn,
    this.myTurns = const [],
    this.mySlots = 1,
    this.currentCycle,
    this.collectionMode = CollectionMode.directToRecipient,
  });

  final String id;
  final String name;
  final String publicCode;
  final String? joinCode;
  final CircleRole role;
  final CircleStatus status;
  final int contributionMinor;
  final CircleInterval interval;

  /// Days between due dates; set only when [interval] is custom.
  final int? intervalDays;

  /// Days after the due date before a payment is overdue.
  final int graceDays;

  /// Flat fee on a payment recorded after the grace period; 0 = none.
  final int lateFeeMinor;
  final TurnRule turnRule;
  final int plannedCycles;
  final int memberCount;
  final DateTime? firstDueDate;
  /// My first turn once started.
  final int? myTurn;

  /// Every turn I hold, one per slot.
  final List<int> myTurns;
  final int mySlots;
  final CurrentCycleSummary? currentCycle;

  /// What I pay this cycle: one unit for each slot I hold.
  int get myDueMinor => currentCycle?.myDueMinor ?? contributionMinor * mySlots;
  final CollectionMode collectionMode;

  bool get isOrganizer => role == CircleRole.organizer;

  factory CircleSummary.fromJson(Map<String, dynamic> j) => CircleSummary(
        id: j['id'] as String,
        name: j['name'] as String,
        publicCode: j['publicCode'] as String? ?? '',
        joinCode: j['joinCode'] as String?,
        role: _enum(CircleRole.values, j['role'], CircleRole.member),
        status: _enum(CircleStatus.values, j['status'], CircleStatus.draft),
        contributionMinor: _int(j['contributionMinor']),
        interval: _enum(CircleInterval.values, j['interval'], CircleInterval.monthly),
        intervalDays: j['intervalDays'] == null ? null : _int(j['intervalDays']),
        graceDays: _int(j['graceDays'] ?? 0),
        lateFeeMinor: _int(j['lateFeeMinor'] ?? 0),
        turnRule: _enum(TurnRule.values, j['turnRule'], TurnRule.fixed),
        plannedCycles: _int(j['plannedCycles']),
        memberCount: _int(j['memberCount'] ?? 0),
        firstDueDate: j['firstDueDate'] == null ? null : _date(j['firstDueDate']),
        myTurn: j['myTurn'] == null ? null : _int(j['myTurn']),
        myTurns: [for (final t in j['myTurns'] as List? ?? const []) _int(t)],
        mySlots: _int(j['mySlots'] ?? 1),
        currentCycle: j['currentCycle'] == null
            ? null
            : CurrentCycleSummary.fromJson(j['currentCycle'] as Map<String, dynamic>),
        collectionMode: _enum(CollectionMode.values, j['collectionMode'], CollectionMode.directToRecipient),
      );
}

class CircleMember {
  const CircleMember({
    required this.userId,
    required this.displayName,
    required this.role,
    required this.isYou,
    this.payoutPosition,
    this.slots = 1,
    this.halfPartnerId,
    this.turns = const [],
    this.defaults = const [],
    this.avatarUrl,
    this.payoutReady = false,
    this.payoutKinds = const [],
    this.kycTier = 0,
  });

  final String userId;
  final String displayName;
  final CircleRole role;
  final bool isYou;
  /// First turn once started.
  final int? payoutPosition;

  /// Slots held: pays unit × slots each cycle, receives once per slot.
  final int slots;

  /// The other half of a shared slot ("half seettu"); then [slots] is 0.
  final String? halfPartnerId;
  bool get sharesSlot => halfPartnerId != null;

  /// Every cycle this member receives, once started.
  final List<int> turns;

  /// Missed payments marked as defaults (not withdrawn).
  final List<MemberDefault> defaults;
  final String? avatarUrl;

  /// Has shared at least one way to be paid (kinds only, never details).
  final bool payoutReady;
  final List<PayoutKind> payoutKinds;

  /// Identity tier; 1 and above shows as "Verified".
  final int kycTier;
  bool get isVerified => kycTier >= 1;

  factory CircleMember.fromJson(Map<String, dynamic> j) => CircleMember(
        userId: j['userId'] as String,
        displayName: j['displayName'] as String,
        role: _enum(CircleRole.values, j['role'], CircleRole.member),
        isYou: j['isYou'] as bool? ?? false,
        payoutPosition: j['payoutPosition'] == null ? null : _int(j['payoutPosition']),
        slots: _int(j['slots'] ?? 1),
        halfPartnerId: j['halfPartnerId'] as String?,
        defaults: [
          for (final d in j['defaults'] as List? ?? const []) MemberDefault.fromJson(d as Map<String, dynamic>),
        ],
        turns: [
          for (final t in j['turns'] as List? ?? [?j['payoutPosition']]) _int(t),
        ],
        avatarUrl: j['avatarUrl'] as String?,
        payoutReady: (j['payout'] as Map?)?['ready'] as bool? ?? false,
        payoutKinds: [for (final k in (j['payout'] as Map?)?['kinds'] as List? ?? const []) PayoutKind.parse(k)],
        kycTier: (j['kycTier'] as num?)?.toInt() ?? 0,
      );
}

/// A missed payment the organizer marked as a default; its ledger entry.
class MemberDefault {
  const MemberDefault({required this.entryId, required this.cycleNumber, required this.amountMinor});

  final String entryId;
  final int cycleNumber;
  final int amountMinor;

  factory MemberDefault.fromJson(Map<String, dynamic> j) => MemberDefault(
        entryId: j['entryId'] as String,
        cycleNumber: _int(j['cycleNumber']),
        amountMinor: _int(j['amountMinor']),
      );
}

class CycleInfo {
  const CycleInfo({
    required this.number,
    required this.dueDate,
    required this.closed,
    this.recipientUserId,
    this.recipientPartnerUserId,
    this.payoutConfirmedAt,
    this.payoutConfirmedBy = const [],
  });

  final int number;
  final DateTime dueDate;
  final bool closed;
  final String? recipientUserId;

  /// Shared turn: the second partner; the pot is split equally.
  final String? recipientPartnerUserId;

  /// Who has confirmed receiving (each partner of a shared turn confirms).
  final List<String> payoutConfirmedBy;

  bool receives(String userId) => recipientUserId == userId || recipientPartnerUserId == userId;

  /// The recipient confirmed the pot reached them.
  final DateTime? payoutConfirmedAt;

  factory CycleInfo.fromJson(Map<String, dynamic> j) => CycleInfo(
        number: _int(j['number']),
        dueDate: _date(j['dueDate']),
        closed: j['status'] == 'closed',
        recipientUserId: j['recipientUserId'] as String?,
        recipientPartnerUserId: j['recipientPartnerUserId'] as String?,
        payoutConfirmedBy: [for (final u in j['payoutConfirmedBy'] as List? ?? const []) u as String],
        payoutConfirmedAt: _ts(j['payoutConfirmedAt']),
      );
}

class CycleMemberStatus {
  const CycleMemberStatus({
    required this.userId,
    required this.displayName,
    required this.status,
    this.contributionEntryId,
    this.reference,
    this.method,
    this.recordedAt,
    this.verifiedAt,
    this.dueMinor,
    this.lateFeeMinor,
    this.lateFeeEntryId,
  });

  final String userId;
  final String displayName;
  final ContributionStatus status;

  /// Late fee charged on this payment (not waived), and its entry.
  final int? lateFeeMinor;
  final String? lateFeeEntryId;

  /// What this member owes this cycle (unit × slots); null from older servers.
  final int? dueMinor;
  final String? contributionEntryId;
  final String? reference;
  final PaymentMethod? method;
  final DateTime? recordedAt;
  final DateTime? verifiedAt;

  factory CycleMemberStatus.fromJson(Map<String, dynamic> j) => CycleMemberStatus(
        userId: j['userId'] as String,
        displayName: j['displayName'] as String,
        status: contributionStatusFrom(j['status']),
        contributionEntryId: j['contributionEntryId'] as String?,
        reference: j['reference'] as String?,
        method: j['method'] == null ? null : _enum(PaymentMethod.values, j['method'], PaymentMethod.cash),
        recordedAt: _ts(j['recordedAt']),
        verifiedAt: _ts(j['verifiedAt']),
        dueMinor: j['dueMinor'] == null ? null : _int(j['dueMinor']),
        lateFeeMinor: j['lateFeeMinor'] == null ? null : _int(j['lateFeeMinor']),
        lateFeeEntryId: j['lateFeeEntryId'] as String?,
      );
}

class CycleTotals {
  const CycleTotals({
    required this.verified,
    required this.awaiting,
    required this.unpaidCount,
    required this.unpaidUserIds,
    required this.membersDue,
    required this.expectedMinor,
    int? sharesDue,
    this.lateFeesVerified,
  }) : sharesDue = sharesDue ?? membersDue;

  /// Late fees on verified payments; they go into the pot.
  final Total? lateFeesVerified;

  final Total verified;
  final Total awaiting;
  final int unpaidCount;
  final List<String> unpaidUserIds;
  final int membersDue;

  /// Slots paying this cycle: sharesDue × unit = expectedMinor. Verified and
  /// awaiting counts are slots too, so they compare with this, not people.
  final int sharesDue;
  final int expectedMinor;

  /// Slots not yet recorded this cycle.
  int get unpaidShares => (sharesDue - verified.count - awaiting.count).clamp(0, sharesDue);

  factory CycleTotals.fromJson(Map<String, dynamic> j) {
    final unpaid = j['unpaid'] as Map<String, dynamic>? ?? const {};
    return CycleTotals(
      verified: Total.fromJson(j['verified'] as Map<String, dynamic>),
      awaiting: Total.fromJson(j['awaiting'] as Map<String, dynamic>),
      unpaidCount: _int(unpaid['count'] ?? 0),
      unpaidUserIds: (unpaid['userIds'] as List? ?? const []).cast<String>(),
      membersDue: _int(j['membersDue']),
      expectedMinor: _int(j['expectedMinor']),
      sharesDue: j['sharesDue'] == null ? null : _int(j['sharesDue']),
      lateFeesVerified: (j['lateFees'] as Map?)?['verified'] == null
          ? null
          : Total.fromJson((j['lateFees'] as Map)['verified'] as Map<String, dynamic>),
    );
  }
}

class CurrentCycleDetail {
  const CurrentCycleDetail({required this.number, required this.dueDate, required this.members, required this.totals});

  final int number;
  final DateTime dueDate;
  final List<CycleMemberStatus> members;
  final CycleTotals totals;

  factory CurrentCycleDetail.fromJson(Map<String, dynamic> j) => CurrentCycleDetail(
        number: _int(j['number']),
        dueDate: _date(j['dueDate']),
        members: (j['members'] as List).map((m) => CycleMemberStatus.fromJson(m as Map<String, dynamic>)).toList(),
        totals: CycleTotals.fromJson(j['totals'] as Map<String, dynamic>),
      );
}

class LotteryState {
  const LotteryState({this.commitment, this.seed});

  final String? commitment;
  final String? seed;

  factory LotteryState.fromJson(Map<String, dynamic>? j) =>
      LotteryState(commitment: j?['commitment'] as String?, seed: j?['seed'] as String?);
}

class CircleDetail {
  const CircleDetail({
    required this.summary,
    required this.members,
    required this.cycles,
    required this.lottery,
    this.current,
    this.myPayout = const [],
    this.setup = const CircleSetup(),
    this.invitations = const [],
    this.agreement = const CircleAgreement(),
    this.largeCircle = false,
    this.swaps = const [],
  });

  /// Turn swaps waiting (two members and the organizer see them).
  final List<SwapRequest> swaps;

  final CircleSummary summary;
  final List<CircleMember> members;
  final List<CycleInfo> cycles;
  final LotteryState lottery;
  final CurrentCycleDetail? current;

  /// My methods shared with this circle.
  final List<PayoutSummary> myPayout;
  final CircleSetup setup;

  /// Pending invitations (organizer only).
  final List<CircleInvite> invitations;

  /// What every member signs before the circle starts.
  final CircleAgreement agreement;

  /// Pot above LKR 100,000 per turn or more than 10 members: needs verified people.
  final bool largeCircle;

  String get id => summary.id;
  CircleMember? get me => members.where((m) => m.isYou).firstOrNull;

  CircleMember? memberById(String id) => members.where((m) => m.userId == id).firstOrNull;

  factory CircleDetail.fromJson(Map<String, dynamic> j) => CircleDetail(
        summary: CircleSummary.fromJson(j),
        members: (j['members'] as List? ?? const [])
            .map((m) => CircleMember.fromJson(m as Map<String, dynamic>))
            .toList(),
        cycles: (j['cycles'] as List? ?? const []).map((c) => CycleInfo.fromJson(c as Map<String, dynamic>)).toList(),
        lottery: LotteryState.fromJson(j['lottery'] as Map<String, dynamic>?),
        current: j['current'] == null ? null : CurrentCycleDetail.fromJson(j['current'] as Map<String, dynamic>),
        myPayout: [for (final m in j['myPayout'] as List? ?? const []) PayoutSummary.fromJson(m as Map<String, dynamic>)],
        setup: j['setup'] == null ? const CircleSetup() : CircleSetup.fromJson(j['setup'] as Map<String, dynamic>),
        invitations: [for (final i in j['invitations'] as List? ?? const []) CircleInvite.fromJson(i as Map<String, dynamic>)],
        agreement: j['agreement'] == null
            ? const CircleAgreement()
            : CircleAgreement.fromJson(j['agreement'] as Map<String, dynamic>),
        largeCircle: j['largeCircle'] as bool? ?? false,
        swaps: [for (final s in j['swaps'] as List? ?? const []) SwapRequest.fromJson(s as Map<String, dynamic>)],
      );
}

/// A member asked to trade their turn [fromCycle] for [toUserId]'s
/// [toCycle]. Waiting for that member, or (once they agreed) the organizer.
class SwapRequest {
  const SwapRequest({
    required this.id,
    required this.requestedBy,
    required this.fromCycle,
    required this.toUserId,
    required this.toCycle,
    required this.accepted,
  });

  final String id;
  final String requestedBy;
  final int fromCycle;
  final String toUserId;
  final int toCycle;

  /// The other member agreed; the organizer decides.
  final bool accepted;

  factory SwapRequest.fromJson(Map<String, dynamic> j) => SwapRequest(
        id: j['id'] as String,
        requestedBy: j['requestedBy'] as String,
        fromCycle: _int(j['fromCycle']),
        toUserId: j['toUserId'] as String,
        toCycle: _int(j['toCycle']),
        accepted: j['status'] == 'accepted',
      );
}

/// The terms each member signs in the app before the circle starts. The app
/// words them in the member's language; the hash binds the signature to them.
class CircleAgreement {
  const CircleAgreement({
    this.termsHash = '',
    this.signedUserIds = const [],
    this.signedByMe = false,
    this.mySignedAt,
    this.collectionMode = CollectionMode.directToRecipient,
  });

  final String termsHash;
  final List<String> signedUserIds;
  final bool signedByMe;
  final DateTime? mySignedAt;
  final CollectionMode collectionMode;

  factory CircleAgreement.fromJson(Map<String, dynamic> j) => CircleAgreement(
        termsHash: j['termsHash'] as String? ?? '',
        signedUserIds: [for (final id in j['signedUserIds'] as List? ?? const []) id as String],
        signedByMe: j['signedByMe'] as bool? ?? false,
        mySignedAt: _ts(j['mySignedAt']),
        collectionMode: _enum(
          CollectionMode.values,
          (j['terms'] as Map?)?['collectionMode'],
          CollectionMode.directToRecipient,
        ),
      );
}

/// What still stands between a draft circle and its start.
class CircleSetup {
  const CircleSetup({
    this.seatsTotal = 0,
    this.seatsTaken = 0,
    this.pendingInvitations = 0,
    this.membersMissingPayout = const [],
    this.membersMissingAgreement = const [],
    this.membersNeedingVerification = const [],
    this.canStart = false,
  });

  final int seatsTotal;
  final int seatsTaken;
  final int pendingInvitations;
  final List<String> membersMissingPayout;

  /// Members who have not signed the current terms.
  final List<String> membersMissingAgreement;

  /// Large circles: members who must verify their identity before the start.
  final List<String> membersNeedingVerification;
  final bool canStart;

  int get seatsOpen => (seatsTotal - seatsTaken - pendingInvitations).clamp(0, seatsTotal);

  factory CircleSetup.fromJson(Map<String, dynamic> j) => CircleSetup(
        seatsTotal: _int(j['seatsTotal'] ?? 0),
        seatsTaken: _int(j['seatsTaken'] ?? 0),
        pendingInvitations: _int(j['pendingInvitations'] ?? 0),
        membersMissingPayout: [for (final id in j['membersMissingPayout'] as List? ?? const []) id as String],
        membersMissingAgreement: [for (final id in j['membersMissingAgreement'] as List? ?? const []) id as String],
        membersNeedingVerification: [
          for (final id in j['membersNeedingVerification'] as List? ?? const []) id as String,
        ],
        canStart: j['canStart'] as bool? ?? false,
      );
}

/// Someone shown in invitation lists (public fields only).
class InvitePerson {
  const InvitePerson({required this.id, required this.fullName, this.username, this.avatarUrl});

  final String id;
  final String fullName;
  final String? username;
  final String? avatarUrl;

  factory InvitePerson.fromJson(Map<String, dynamic> j) => InvitePerson(
        id: j['id'] as String,
        fullName: j['fullName'] as String,
        username: j['username'] as String?,
        avatarUrl: j['avatarUrl'] as String?,
      );
}

class CircleInvite {
  const CircleInvite({required this.id, required this.person, required this.invitedAt});

  final String id;
  final InvitePerson person;
  final DateTime invitedAt;

  factory CircleInvite.fromJson(Map<String, dynamic> j) => CircleInvite(
        id: j['id'] as String,
        person: InvitePerson.fromJson(j['person'] as Map<String, dynamic>),
        invitedAt: _ts(j['invitedAt'])!,
      );
}

enum InvitableState { available, invited, member }

class InvitablePal {
  const InvitablePal({required this.person, required this.state});

  final InvitePerson person;
  final InvitableState state;

  factory InvitablePal.fromJson(Map<String, dynamic> j) => InvitablePal(
        person: InvitePerson.fromJson(j),
        state: _enum(InvitableState.values, j['state'], InvitableState.available),
      );
}

/// An invitation to me, with everything needed to decide.
class MyInvitation {
  const MyInvitation({
    required this.id,
    required this.organizer,
    required this.invitedAt,
    required this.circleId,
    required this.name,
    required this.contributionMinor,
    required this.interval,
    required this.turnRule,
    required this.plannedCycles,
    required this.collectionMode,
    required this.memberCount,
    required this.seatsLeft,
    required this.payout,
    this.intervalDays,
    this.firstDueDate,
    this.message,
    this.palsInside = const [],
  });

  final String id;
  final InvitePerson organizer;
  final DateTime invitedAt;
  final String? message;
  final String circleId;
  final String name;
  final int contributionMinor;
  final CircleInterval interval;
  final int? intervalDays;
  final TurnRule turnRule;
  final int plannedCycles;
  final CollectionMode collectionMode;
  final DateTime? firstDueDate;
  final int memberCount;
  final int seatsLeft;

  /// The pot each member receives on their turn, with its parts.
  final Total payout;
  final List<String> palsInside;

  factory MyInvitation.fromJson(Map<String, dynamic> j) {
    final c = j['circle'] as Map<String, dynamic>;
    return MyInvitation(
      id: j['id'] as String,
      organizer: InvitePerson.fromJson(j['organizer'] as Map<String, dynamic>),
      invitedAt: _ts(j['invitedAt'])!,
      message: j['message'] as String?,
      circleId: c['id'] as String,
      name: c['name'] as String,
      contributionMinor: _int(c['contributionMinor']),
      interval: _enum(CircleInterval.values, c['interval'], CircleInterval.monthly),
      intervalDays: c['intervalDays'] == null ? null : _int(c['intervalDays']),
      turnRule: _enum(TurnRule.values, c['turnRule'], TurnRule.fixed),
      plannedCycles: _int(c['plannedCycles']),
      collectionMode: _enum(CollectionMode.values, c['collectionMode'], CollectionMode.directToRecipient),
      firstDueDate: c['firstDueDate'] == null ? null : _date(c['firstDueDate']),
      memberCount: _int(c['memberCount']),
      seatsLeft: _int(c['seatsLeft']),
      payout: Total.fromJson(c['payout'] as Map<String, dynamic>),
      palsInside: [for (final n in c['palsInside'] as List? ?? const []) n as String],
    );
  }
}

/// Who I pay this cycle and how.
class PayTo {
  const PayTo({
    required this.cycleNumber,
    required this.dueDate,
    required this.collectionMode,
    required this.youReceive,
    required this.payee,
    required this.amount,
    required this.reference,
    this.methods = const [],
    this.recentChange,
    this.alsoPay,
    this.myShareMinor,
    this.lateFee,
  });

  final int cycleNumber;
  final DateTime dueDate;
  final CollectionMode collectionMode;
  final bool youReceive;
  final InvitePerson payee;
  final Total amount;

  /// Suggested note for the transfer so the payee can match it.
  final String reference;
  final List<PayoutMethod> methods;

  /// The payee changed where they are paid in the last 48 hours.
  final PayoutChange? recentChange;

  /// A shared turn: the second partner, paid the same half as [amount].
  final SecondPayee? alsoPay;

  /// A shared turn I receive: my half of the verified pot so far.
  final int? myShareMinor;

  /// Paying late: the fee on top of [amount]. Receiving or handing over:
  /// the verified late fees in the pot so far.
  final Total? lateFee;

  /// The same card for the second partner of a shared turn.
  PayTo forSecondPayee() => PayTo(
        cycleNumber: cycleNumber,
        dueDate: dueDate,
        collectionMode: collectionMode,
        youReceive: false,
        payee: alsoPay!.payee,
        amount: alsoPay!.amount,
        reference: reference,
        methods: alsoPay!.methods,
        recentChange: alsoPay!.recentChange,
        lateFee: lateFee,
      );

  factory PayTo.fromJson(Map<String, dynamic> j) => PayTo(
        cycleNumber: _int(j['cycleNumber']),
        dueDate: _date(j['dueDate']),
        collectionMode: _enum(CollectionMode.values, j['collectionMode'], CollectionMode.directToRecipient),
        youReceive: j['youReceive'] as bool? ?? false,
        payee: InvitePerson.fromJson(j['payee'] as Map<String, dynamic>),
        amount: Total.fromJson(j['amount'] as Map<String, dynamic>),
        reference: j['reference'] as String? ?? '',
        methods: [for (final m in j['methods'] as List? ?? const []) PayoutMethod.fromJson(m as Map<String, dynamic>)],
        recentChange: j['recentChange'] == null
            ? null
            : PayoutChange.fromJson(j['recentChange'] as Map<String, dynamic>),
        alsoPay: j['alsoPay'] == null ? null : SecondPayee.fromJson(j['alsoPay'] as Map<String, dynamic>),
        myShareMinor: j['myShareMinor'] == null ? null : _int(j['myShareMinor']),
        lateFee: j['lateFee'] == null ? null : Total.fromJson(j['lateFee'] as Map<String, dynamic>),
      );
}

/// The second partner of a shared turn on the Pay-to card.
class SecondPayee {
  const SecondPayee({required this.payee, required this.amount, this.methods = const [], this.recentChange});

  final InvitePerson payee;
  final Total amount;
  final List<PayoutMethod> methods;
  final PayoutChange? recentChange;

  factory SecondPayee.fromJson(Map<String, dynamic> j) => SecondPayee(
        payee: InvitePerson.fromJson(j['payee'] as Map<String, dynamic>),
        amount: Total.fromJson(j['amount'] as Map<String, dynamic>),
        methods: [for (final m in j['methods'] as List? ?? const []) PayoutMethod.fromJson(m as Map<String, dynamic>)],
        recentChange: j['recentChange'] == null
            ? null
            : PayoutChange.fromJson(j['recentChange'] as Map<String, dynamic>),
      );
}

/// "Pay my new account" is the classic seettu scam, so a change is shown to
/// every payer for 48 hours.
class PayoutChange {
  const PayoutChange({
    required this.changedAt,
    required this.coolingUntil,
    this.previous = const [],
    this.added = const [],
  });

  final DateTime changedAt;
  final DateTime coolingUntil;
  final List<String> previous;
  final List<String> added;

  factory PayoutChange.fromJson(Map<String, dynamic> j) => PayoutChange(
        changedAt: _ts(j['changedAt'])!,
        coolingUntil: _ts(j['coolingUntil'])!,
        previous: [for (final x in j['previous'] as List? ?? const []) x as String],
        added: [for (final x in j['added'] as List? ?? const []) x as String],
      );
}

class LedgerEntry {
  const LedgerEntry({
    required this.id,
    required this.seq,
    required this.type,
    required this.reference,
    required this.actorName,
    required this.createdAt,
    required this.hash,
    this.cycleNumber,
    this.subjectUserId,
    this.subjectName,
    this.amountMinor,
    this.method,
    this.provider,
    this.receiptReference,
    this.targetEntryId,
    this.note,
    this.status,
  });

  final String id;
  final int seq;
  final LedgerType type;
  final String reference;
  final String actorName;
  final DateTime createdAt;
  final String hash;
  final int? cycleNumber;
  final String? subjectUserId;
  final String? subjectName;
  final int? amountMinor;
  final PaymentMethod? method;
  final String? provider;
  final String? receiptReference;
  final String? targetEntryId;
  final String? note;

  /// Only for contribution_recorded: 'recorded' | 'verified' | 'corrected'.
  final String? status;

  factory LedgerEntry.fromJson(Map<String, dynamic> j) => LedgerEntry(
        id: j['id'] as String,
        seq: _int(j['seq']),
        type: _enum(LedgerType.values, j['type'], LedgerType.unknown),
        reference: j['reference'] as String,
        actorName: j['actorName'] as String? ?? '',
        createdAt: _ts(j['createdAt'])!,
        hash: j['hash'] as String? ?? '',
        cycleNumber: j['cycleNumber'] == null ? null : _int(j['cycleNumber']),
        subjectUserId: j['subjectUserId'] as String?,
        subjectName: j['subjectName'] as String?,
        amountMinor: j['amountMinor'] == null ? null : _int(j['amountMinor']),
        method: j['method'] == null ? null : _enum(PaymentMethod.values, j['method'], PaymentMethod.cash),
        provider: j['provider'] as String?,
        receiptReference: j['receiptReference'] as String?,
        targetEntryId: j['targetEntryId'] as String?,
        note: j['note'] as String?,
        status: j['status'] as String?,
      );
}

class VerifyItem {
  const VerifyItem({
    required this.entryId,
    required this.reference,
    required this.cycleNumber,
    required this.subjectUserId,
    required this.subjectName,
    required this.amountMinor,
    required this.recordedAt,
    required this.actorName,
    this.method,
    this.provider,
    this.receiptReference,
    this.lateFeeMinor,
    this.lateFeeEntryId,
  });

  final String entryId;
  final String reference;
  final int cycleNumber;
  final String subjectUserId;

  /// Late fee paid with it; verifying the payment verifies both.
  final int? lateFeeMinor;
  final String? lateFeeEntryId;
  final String subjectName;
  final int amountMinor;
  final DateTime recordedAt;
  final String actorName;
  final PaymentMethod? method;
  final String? provider;
  final String? receiptReference;

  factory VerifyItem.fromJson(Map<String, dynamic> j) => VerifyItem(
        entryId: j['entryId'] as String,
        reference: j['reference'] as String,
        cycleNumber: _int(j['cycleNumber']),
        subjectUserId: j['subjectUserId'] as String,
        subjectName: j['subjectName'] as String,
        amountMinor: _int(j['amountMinor']),
        recordedAt: _ts(j['recordedAt'])!,
        actorName: j['actorName'] as String? ?? '',
        method: j['method'] == null ? null : _enum(PaymentMethod.values, j['method'], PaymentMethod.cash),
        provider: j['provider'] as String?,
        receiptReference: j['receiptReference'] as String?,
        lateFeeMinor: j['lateFeeMinor'] == null ? null : _int(j['lateFeeMinor']),
        lateFeeEntryId: j['lateFeeEntryId'] as String?,
      );
}
