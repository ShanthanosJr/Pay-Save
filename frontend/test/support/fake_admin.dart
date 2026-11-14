import 'package:dio/dio.dart';
import 'package:pay_and_save/admin/admin_api.dart';
import 'package:pay_and_save/core/api/api_exception.dart';

/// In-memory back office. Sign in with code 123456; the role comes from [role].
class FakeAdminApi extends AdminApi {
  FakeAdminApi({this.role = StaffRole.admin}) : super(Dio());

  StaffRole role;
  final calls = <String>[];
  bool suspended = false;
  final kyc = <KycReview>[
    KycReview(
      id: 'k1',
      userId: 'u1',
      name: 'Amaya Perera',
      provider: 'fake',
      reasons: const ['face_match_low'],
      nicMatches: true,
      nameMatches: true,
      livenessPassed: true,
      faceMatchBp: 7800,
      createdAt: DateTime(2026, 11, 12, 9, 30),
    ),
  ];
  final reportList = <Report>[
    Report(
      id: 'r1',
      reason: 'pay_outside',
      details: 'Asked me to pay a different account',
      status: ReportStatus.open,
      createdAt: DateTime(2026, 11, 12, 10),
      reporterName: 'Bimal',
      targetUserId: 'u1',
      targetUserName: 'Amaya',
      reportsOnTarget: 3,
    ),
  ];
  final promoList = <Promo>[];
  int newSignalsOnScan = 0;
  final signalList = <RiskSignal>[
    RiskSignal(
      id: 's1',
      rule: 'new_organizer_big_pot',
      severity: SignalSeverity.high,
      subjectType: 'circle',
      subjectId: 'c1',
      subjectName: 'Big seettu',
      details: const {
        'organizerId': 'u1',
        'organizerKycTier': 0,
        'accountAgeDays': 4,
        'potPerTurn': {'count': 3, 'unitMinor': 5000000, 'totalMinor': 15000000},
      },
      status: ReportStatus.open,
      evidenceAt: DateTime(2026, 11, 13, 9),
      createdAt: DateTime(2026, 11, 13, 9, 15),
    ),
    RiskSignal(
      id: 's2',
      rule: 'reused_receipt_reference',
      severity: SignalSeverity.medium,
      subjectType: 'user',
      subjectId: 'u2',
      subjectName: 'Bimal',
      details: const {'otherPeople': true},
      status: ReportStatus.open,
      evidenceAt: DateTime(2026, 11, 13, 10),
      createdAt: DateTime(2026, 11, 13, 10, 15),
    ),
  ];

  @override
  Future<({String token, Staff staff})> login(String email, String password, String code) async {
    calls.add('login:$email');
    if (code != '123456') throw ApiException(code: 'STAFF_LOGIN_FAILED', statusCode: 401);
    return (token: 't', staff: Staff(id: 's1', email: email, name: 'Nimali', role: role));
  }

  @override
  Future<List<PersonHit>> searchPeople(String q) async {
    calls.add('search:$q');
    return [PersonHit(id: 'u1', name: 'Amaya Perera', kycTier: 0, createdAt: DateTime(2026, 1, 5))];
  }

  @override
  Future<Person> person(String id) async => Person(
    id: id,
    name: 'Amaya Perera',
    phone: '+94771100002',
    nicMasked: '*******02V',
    email: 'amaya@example.com',
    kycTier: 0,
    suspendedAt: suspended ? DateTime(2026, 11, 12) : null,
    createdAt: DateTime(2026, 1, 5),
    planCode: 'free',
    circles: const [PersonCircle(id: 'c1', name: 'Office seettu', status: 'active', role: 'organizer', members: 6)],
    kycStatuses: const ['needs_review'],
    reportsAgainst: 3,
    reportsMade: 0,
    grants: const [],
  );

  @override
  Future<void> suspend(String id, String reason) async {
    calls.add('suspend:$id:$reason');
    suspended = true;
  }

  @override
  Future<void> grantPlan(String id, {required String planCode, required int days, required String reason}) async {
    calls.add('grant:$id:$planCode:$days:$reason');
  }

  @override
  Future<List<KycReview>> kycQueue() async {
    calls.add('queue:kyc');
    return List.of(kyc);
  }

  @override
  Future<void> decideKyc(String id, {required bool approve, required String note}) async {
    calls.add('kyc:$id:${approve ? 'approve' : 'reject'}:$note');
    kyc.removeWhere((k) => k.id == id);
  }

  @override
  Future<List<Report>> reports(ReportStatus status) async {
    calls.add('queue:reports:${status.name}');
    return reportList.where((r) => r.status == status).toList();
  }

  @override
  Future<void> resolveReport(String id, {required bool actioned, required String resolution}) async {
    calls.add('report:$id:${actioned ? 'actioned' : 'dismissed'}:$resolution');
    reportList.removeWhere((r) => r.id == id);
  }

  @override
  Future<RiskQueue> riskSignals(ReportStatus status) async {
    calls.add('queue:risk:${status.name}');
    final open = signalList.where((s) => s.status == ReportStatus.open);
    int n(SignalSeverity v) => open.where((s) => s.severity == v).length;
    return RiskQueue(
      openHigh: n(SignalSeverity.high),
      openMedium: n(SignalSeverity.medium),
      openLow: n(SignalSeverity.low),
      signals: signalList.where((s) => s.status == status).toList(),
    );
  }

  @override
  Future<void> resolveRisk(String id, {required bool actioned, required String resolution}) async {
    calls.add('risk:$id:${actioned ? 'actioned' : 'dismissed'}:$resolution');
    signalList.removeWhere((s) => s.id == id);
  }

  @override
  Future<int> scanRisk() async {
    calls.add('risk:scan');
    return newSignalsOnScan;
  }

  @override
  Future<List<Promo>> promos() async => List.of(promoList);

  @override
  Future<void> createPromo({
    required String code,
    required String planCode,
    required int days,
    int? maxRedemptions,
    DateTime? expiresAt,
    String? note,
  }) async {
    calls.add('promo:$code:$planCode:$days:${maxRedemptions ?? '-'}');
    promoList.add(
      Promo(
        id: 'p${promoList.length}',
        code: code,
        planCode: planCode,
        days: days,
        redeemed: 0,
        maxRedemptions: maxRedemptions,
        note: note,
      ),
    );
  }

  @override
  Future<List<AuditEntry>> audit(String targetType, String targetId) async => [
    AuditEntry(action: 'user.view', at: DateTime(2026, 11, 12, 11), staffName: 'Nimali'),
  ];
}
