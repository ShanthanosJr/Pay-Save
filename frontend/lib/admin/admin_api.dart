import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/api_config.dart';
import '../core/api/api_exception.dart';

/// support < reviewer < admin, as on the server.
enum StaffRole { support, reviewer, admin }

StaffRole _role(Object? v) => switch (v) {
  'admin' => StaffRole.admin,
  'reviewer' => StaffRole.reviewer,
  _ => StaffRole.support,
};

DateTime? _date(Object? v) => v == null ? null : DateTime.parse(v as String).toLocal();

class Staff {
  const Staff({required this.id, required this.email, required this.name, required this.role});

  final String id;
  final String email;
  final String name;
  final StaffRole role;

  bool can(StaffRole needed) => role.index >= needed.index;

  factory Staff.fromJson(Map<String, dynamic> j) =>
      Staff(id: j['id'] as String, email: j['email'] as String, name: j['name'] as String, role: _role(j['role']));
}

class PersonHit {
  const PersonHit({
    required this.id,
    required this.name,
    required this.kycTier,
    this.suspendedAt,
    this.deletedAt,
    required this.createdAt,
  });

  final String id;
  final String name;
  final int kycTier;
  final DateTime? suspendedAt;
  final DateTime? deletedAt;
  final DateTime createdAt;

  factory PersonHit.fromJson(Map<String, dynamic> j) => PersonHit(
    id: j['id'] as String,
    name: (j['fullName'] ?? j['displayName']) as String,
    kycTier: (j['kycTier'] as num).toInt(),
    suspendedAt: _date(j['suspendedAt']),
    deletedAt: _date(j['deletedAt']),
    createdAt: _date(j['createdAt'])!,
  );
}

class PersonCircle {
  const PersonCircle({
    required this.id,
    required this.name,
    required this.status,
    required this.role,
    required this.members,
  });
  final String id;
  final String name;
  final String status;
  final String role;
  final int members;

  factory PersonCircle.fromJson(Map<String, dynamic> j) => PersonCircle(
    id: j['id'] as String,
    name: j['name'] as String,
    status: j['status'] as String,
    role: j['role'] as String,
    members: (j['members'] as num).toInt(),
  );
}

class PlanGrant {
  const PlanGrant({
    required this.id,
    required this.planCode,
    required this.source,
    required this.startsAt,
    required this.endsAt,
    this.endedAt,
    this.endReason,
  });

  final String id;
  final String planCode;
  final String source;
  final DateTime startsAt;
  final DateTime endsAt;
  final DateTime? endedAt;
  final String? endReason;

  bool get running => endedAt == null && endsAt.isAfter(DateTime.now());

  factory PlanGrant.fromJson(Map<String, dynamic> j) => PlanGrant(
    id: j['id'] as String,
    planCode: j['planCode'] as String,
    source: j['source'] as String,
    startsAt: _date(j['startsAt'])!,
    endsAt: _date(j['endsAt'])!,
    endedAt: _date(j['endedAt']),
    endReason: j['endReason'] as String?,
  );
}

class Person {
  const Person({
    required this.id,
    required this.name,
    this.phone,
    this.nicMasked,
    this.email,
    required this.kycTier,
    this.suspendedAt,
    this.bannedReason,
    this.deletedAt,
    required this.createdAt,
    required this.planCode,
    this.planUntil,
    required this.circles,
    required this.kycStatuses,
    required this.reportsAgainst,
    required this.reportsMade,
    required this.grants,
  });

  final String id;
  final String name;
  final String? phone;
  final String? nicMasked;
  final String? email;
  final int kycTier;
  final DateTime? suspendedAt;
  final String? bannedReason;
  final DateTime? deletedAt;
  final DateTime createdAt;
  final String planCode;
  final DateTime? planUntil;
  final List<PersonCircle> circles;
  final List<String> kycStatuses;
  final int reportsAgainst;
  final int reportsMade;
  final List<PlanGrant> grants;

  factory Person.fromJson(Map<String, dynamic> j) {
    final plan = j['plan'] as Map<String, dynamic>;
    final reports = j['reports'] as Map<String, dynamic>? ?? const {};
    return Person(
      id: j['id'] as String,
      name: (j['fullName'] ?? j['displayName']) as String,
      phone: j['phone'] as String?,
      nicMasked: j['nic'] as String?,
      email: j['email'] as String?,
      kycTier: (j['kycTier'] as num).toInt(),
      suspendedAt: _date(j['suspendedAt']),
      bannedReason: j['bannedReason'] as String?,
      deletedAt: _date(j['deletedAt']),
      createdAt: _date(j['createdAt'])!,
      planCode: (plan['plan'] as Map<String, dynamic>)['code'] as String,
      planUntil: _date(plan['until']),
      circles: [for (final c in j['circles'] as List? ?? const []) PersonCircle.fromJson(c as Map<String, dynamic>)],
      kycStatuses: [for (final k in j['kycChecks'] as List? ?? const []) (k as Map)['status'] as String],
      reportsAgainst: (reports['against'] as num?)?.toInt() ?? 0,
      reportsMade: (reports['made'] as num?)?.toInt() ?? 0,
      grants: [for (final g in j['grants'] as List? ?? const []) PlanGrant.fromJson(g as Map<String, dynamic>)],
    );
  }
}

class KycReview {
  const KycReview({
    required this.id,
    required this.userId,
    this.name,
    required this.provider,
    required this.reasons,
    this.nicMatches,
    this.nameMatches,
    this.livenessPassed,
    this.faceMatchBp,
    required this.createdAt,
  });

  final String id;
  final String userId;
  final String? name;
  final String provider;
  final List<String> reasons;
  final bool? nicMatches;
  final bool? nameMatches;
  final bool? livenessPassed;

  /// Basis points: 9000 = 90 %.
  final int? faceMatchBp;
  final DateTime createdAt;

  factory KycReview.fromJson(Map<String, dynamic> j) => KycReview(
    id: j['id'] as String,
    userId: j['userId'] as String,
    name: j['fullName'] as String?,
    provider: j['provider'] as String,
    reasons: [for (final r in j['reasons'] as List? ?? const []) r as String],
    nicMatches: j['nicMatches'] as bool?,
    nameMatches: j['nameMatches'] as bool?,
    livenessPassed: j['livenessPassed'] as bool?,
    faceMatchBp: (j['faceMatchBp'] as num?)?.toInt(),
    createdAt: _date(j['createdAt'])!,
  );
}

enum ReportStatus { open, actioned, dismissed }

class Report {
  const Report({
    required this.id,
    required this.reason,
    this.details,
    required this.status,
    this.resolution,
    required this.createdAt,
    required this.reporterName,
    this.targetUserId,
    this.targetUserName,
    this.targetCircleName,
    required this.reportsOnTarget,
  });

  final String id;
  final String reason;
  final String? details;
  final ReportStatus status;
  final String? resolution;
  final DateTime createdAt;
  final String reporterName;
  final String? targetUserId;
  final String? targetUserName;
  final String? targetCircleName;
  final int reportsOnTarget;

  factory Report.fromJson(Map<String, dynamic> j) {
    final user = j['targetUser'] as Map<String, dynamic>?;
    final circle = j['targetCircle'] as Map<String, dynamic>?;
    return Report(
      id: j['id'] as String,
      reason: j['reason'] as String,
      details: j['details'] as String?,
      status: ReportStatus.values.byName(j['status'] as String),
      resolution: j['resolution'] as String?,
      createdAt: _date(j['createdAt'])!,
      reporterName: (j['reporter'] as Map<String, dynamic>)['name'] as String,
      targetUserId: user?['id'] as String?,
      targetUserName: user?['name'] as String?,
      targetCircleName: circle?['name'] as String?,
      reportsOnTarget: (j['reportsOnTarget'] as num).toInt(),
    );
  }
}

enum SignalSeverity { high, medium, low }

/// One finding of the fraud rules. [details] holds numbers and ids only.
class RiskSignal {
  const RiskSignal({
    required this.id,
    required this.rule,
    required this.severity,
    required this.subjectType,
    required this.subjectId,
    this.subjectName,
    required this.details,
    required this.status,
    this.resolution,
    required this.evidenceAt,
    required this.createdAt,
  });

  final String id;
  final String rule;
  final SignalSeverity severity;
  final String subjectType;
  final String subjectId;
  final String? subjectName;
  final Map<String, dynamic> details;
  final ReportStatus status;
  final String? resolution;
  final DateTime evidenceAt;
  final DateTime createdAt;

  bool get aboutPerson => subjectType == 'user';

  int detailInt(String key) => (details[key] as num?)?.toInt() ?? 0;

  /// The person to look at: the subject, or a circle's organizer.
  String? get personId => aboutPerson ? subjectId : details['organizerId'] as String?;

  factory RiskSignal.fromJson(Map<String, dynamic> j) {
    final subject = j['subject'] as Map<String, dynamic>;
    return RiskSignal(
      id: j['id'] as String,
      rule: j['rule'] as String,
      severity: SignalSeverity.values.byName(j['severity'] as String),
      subjectType: subject['type'] as String,
      subjectId: subject['id'] as String,
      subjectName: subject['name'] as String?,
      details: (j['details'] as Map<String, dynamic>?) ?? const {},
      status: ReportStatus.values.byName(j['status'] as String),
      resolution: j['resolution'] as String?,
      evidenceAt: _date(j['evidenceAt'])!,
      createdAt: _date(j['createdAt'])!,
    );
  }
}

class RiskQueue {
  const RiskQueue({required this.openHigh, required this.openMedium, required this.openLow, required this.signals});

  final int openHigh;
  final int openMedium;
  final int openLow;
  final List<RiskSignal> signals;

  factory RiskQueue.fromJson(Map<String, dynamic> j) {
    final open = j['open'] as Map<String, dynamic>;
    int n(String k) => (open[k] as num?)?.toInt() ?? 0;
    return RiskQueue(
      openHigh: n('high'),
      openMedium: n('medium'),
      openLow: n('low'),
      signals: [for (final s in j['signals'] as List) RiskSignal.fromJson(s as Map<String, dynamic>)],
    );
  }
}

class Promo {
  const Promo({
    required this.id,
    required this.code,
    required this.planCode,
    required this.days,
    this.maxRedemptions,
    required this.redeemed,
    this.expiresAt,
    this.disabledAt,
    this.note,
  });

  final String id;
  final String code;
  final String planCode;
  final int days;
  final int? maxRedemptions;
  final int redeemed;
  final DateTime? expiresAt;
  final DateTime? disabledAt;
  final String? note;

  factory Promo.fromJson(Map<String, dynamic> j) => Promo(
    id: j['id'] as String,
    code: j['code'] as String,
    planCode: j['planCode'] as String,
    days: (j['days'] as num).toInt(),
    maxRedemptions: (j['maxRedemptions'] as num?)?.toInt(),
    redeemed: (j['redeemed'] as num).toInt(),
    expiresAt: _date(j['expiresAt']),
    disabledAt: _date(j['disabledAt']),
    note: j['note'] as String?,
  );
}

class AuditEntry {
  const AuditEntry({required this.action, this.reason, required this.at, required this.staffName});
  final String action;
  final String? reason;
  final DateTime at;
  final String staffName;

  factory AuditEntry.fromJson(Map<String, dynamic> j) => AuditEntry(
    action: j['action'] as String,
    reason: j['reason'] as String?,
    at: _date(j['at'])!,
    staffName: (j['staff'] as Map<String, dynamic>)['name'] as String,
  );
}

/// Calls the back-office API (/admin). The token lives in memory only: closing
/// or reloading the tab signs the person out, and sessions last 30 minutes.
class AdminApi {
  AdminApi(this._dio);

  final Dio _dio;
  String? _token;

  set token(String? t) => _token = t;

  Options get _auth => Options(headers: {if (_token != null) 'Authorization': 'Bearer $_token'});

  Future<T> _call<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  Future<Map<String, dynamic>> _get(String path, [Map<String, dynamic>? query]) async =>
      (await _dio.get<Map<String, dynamic>>(path, queryParameters: query, options: _auth)).data!;

  Future<Map<String, dynamic>?> _post(String path, Map<String, dynamic> body) async =>
      (await _dio.post<Map<String, dynamic>>(path, data: body, options: _auth)).data;

  Future<({String token, Staff staff})> login(String email, String password, String code) => _call(() async {
    final r = await _dio.post<Map<String, dynamic>>(
      '/admin/auth/login',
      data: {'email': email, 'password': password, 'code': code},
    );
    return (token: r.data!['token'] as String, staff: Staff.fromJson(r.data!['staff'] as Map<String, dynamic>));
  });

  Future<List<PersonHit>> searchPeople(String q) => _call(() async {
    final d = await _get('/admin/users', {'q': q});
    return [for (final u in d['users'] as List) PersonHit.fromJson(u as Map<String, dynamic>)];
  });

  Future<Person> person(String id) => _call(() async => Person.fromJson(await _get('/admin/users/$id')));

  Future<void> suspend(String id, String reason) => _call(() => _post('/admin/users/$id/suspend', {'reason': reason}));

  Future<void> unsuspend(String id, String reason) =>
      _call(() => _post('/admin/users/$id/unsuspend', {'reason': reason}));

  Future<void> grantPlan(String id, {required String planCode, required int days, required String reason}) =>
      _call(() => _post('/admin/users/$id/plan-grants', {'planCode': planCode, 'days': days, 'reason': reason}));

  Future<void> endGrant(String grantId, String reason) =>
      _call(() => _post('/admin/plan-grants/$grantId/end', {'reason': reason}));

  Future<List<KycReview>> kycQueue() => _call(() async {
    final d = await _get('/admin/kyc-checks');
    return [for (final c in d['checks'] as List) KycReview.fromJson(c as Map<String, dynamic>)];
  });

  Future<void> decideKyc(String id, {required bool approve, required String note}) => _call(
    () => _post('/admin/kyc-checks/$id/decision', {'decision': approve ? 'approved' : 'rejected', 'note': note}),
  );

  Future<List<Report>> reports(ReportStatus status) => _call(() async {
    final d = await _get('/admin/reports', {'status': status.name});
    return [for (final r in d['reports'] as List) Report.fromJson(r as Map<String, dynamic>)];
  });

  Future<void> resolveReport(String id, {required bool actioned, required String resolution}) => _call(
    () =>
        _post('/admin/reports/$id/resolve', {'status': actioned ? 'actioned' : 'dismissed', 'resolution': resolution}),
  );

  Future<RiskQueue> riskSignals(ReportStatus status) =>
      _call(() async => RiskQueue.fromJson(await _get('/admin/risk-signals', {'status': status.name})));

  Future<void> resolveRisk(String id, {required bool actioned, required String resolution}) => _call(
    () => _post('/admin/risk-signals/$id/resolve', {
      'status': actioned ? 'actioned' : 'dismissed',
      'resolution': resolution,
    }),
  );

  /// New signals raised, summed over every rule.
  Future<int> scanRisk() => _call(() async {
    final d = await _post('/admin/risk-signals/scan', const {});
    final raised = (d?['raised'] as Map<String, dynamic>?) ?? const {};
    return raised.values.fold<int>(0, (sum, v) => sum + (v as num).toInt());
  });

  Future<List<Promo>> promos() => _call(() async {
    final d = await _get('/admin/promo-codes');
    return [for (final p in d['promos'] as List) Promo.fromJson(p as Map<String, dynamic>)];
  });

  Future<void> createPromo({
    required String code,
    required String planCode,
    required int days,
    int? maxRedemptions,
    DateTime? expiresAt,
    String? note,
  }) => _call(
    () => _post('/admin/promo-codes', {
      'code': code,
      'planCode': planCode,
      'days': days,
      'maxRedemptions': ?maxRedemptions,
      'expiresAt': ?expiresAt?.toUtc().toIso8601String(),
      'note': ?note,
    }),
  );

  Future<List<AuditEntry>> audit(String targetType, String targetId) => _call(() async {
    final d = await _get('/admin/audit', {'targetType': targetType, 'targetId': targetId});
    return [for (final e in d['entries'] as List) AuditEntry.fromJson(e as Map<String, dynamic>)];
  });
}

/// Signed-in staff member, or null.
class StaffSession {
  const StaffSession({required this.staff, this.expiredNotice = false});
  final Staff? staff;

  /// True right after the server refused the token (30 minutes passed, or the account was disabled).
  final bool expiredNotice;
}

class StaffSessionController extends Notifier<StaffSession> {
  @override
  StaffSession build() => const StaffSession(staff: null);

  AdminApi get _api => ref.read(adminApiProvider);

  Future<void> signIn(String email, String password, String code) async {
    final r = await _api.login(email, password, code);
    _api.token = r.token;
    state = StaffSession(staff: r.staff);
  }

  void signOut({bool expired = false}) {
    _api.token = null;
    state = StaffSession(staff: null, expiredNotice: expired);
  }
}

Dio buildConsoleClient(void Function() onUnauthorized) {
  final dio = Dio(
    BaseOptions(
      baseUrl: apiBaseUrl,
      connectTimeout: const Duration(seconds: 10),
      receiveTimeout: const Duration(seconds: 20),
    ),
  );
  dio.interceptors.add(
    InterceptorsWrapper(
      onError: (e, handler) {
        final isLogin = e.requestOptions.path.endsWith('/admin/auth/login');
        if (e.response?.statusCode == 401 && !isLogin) onUnauthorized();
        handler.next(e);
      },
    ),
  );
  return dio;
}

final adminApiProvider = Provider<AdminApi>((ref) {
  return AdminApi(buildConsoleClient(() => ref.read(staffSessionProvider.notifier).signOut(expired: true)));
});

final staffSessionProvider = NotifierProvider<StaffSessionController, StaffSession>(StaffSessionController.new);
