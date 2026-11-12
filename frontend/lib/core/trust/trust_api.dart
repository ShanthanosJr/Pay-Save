import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../api/api_exception.dart';
import '../auth/auth_controller.dart';

/// Result of the latest identity check.
enum KycStatus { approved, rejected, needsReview }

class KycCheck {
  const KycCheck({required this.status, required this.reasons, required this.createdAt});

  final KycStatus status;

  /// e.g. `nic_mismatch`, `liveness_failed`, `face_mismatch`, `nic_unreadable`.
  final List<String> reasons;
  final DateTime createdAt;

  factory KycCheck.fromJson(Map<String, dynamic> j) => KycCheck(
        status: switch (j['status']) {
          'approved' => KycStatus.approved,
          'rejected' => KycStatus.rejected,
          _ => KycStatus.needsReview,
        },
        reasons: [for (final r in j['reasons'] as List? ?? const []) r as String],
        createdAt: DateTime.parse(j['createdAt'] as String).toLocal(),
      );
}

/// Where the signed-in person stands on identity verification.
class KycState {
  const KycState({
    required this.tier,
    required this.available,
    required this.attemptsLeft,
    this.verifiedAt,
    this.lastCheck,
  });

  /// 0 phone only, 1 NIC + selfie ("Verified"), 2 bank / national e-KYC.
  final int tier;

  /// False until Pay&Save has an identity partner.
  final bool available;
  final int attemptsLeft;
  final DateTime? verifiedAt;
  final KycCheck? lastCheck;

  bool get verified => tier >= 1;

  factory KycState.fromJson(Map<String, dynamic> j) => KycState(
        tier: (j['tier'] as num?)?.toInt() ?? 0,
        available: j['available'] as bool? ?? false,
        attemptsLeft: (j['attemptsLeft'] as num?)?.toInt() ?? 0,
        verifiedAt: j['verifiedAt'] == null ? null : DateTime.parse(j['verifiedAt'] as String).toLocal(),
        lastCheck: j['lastCheck'] == null ? null : KycCheck.fromJson(j['lastCheck'] as Map<String, dynamic>),
      );
}

/// Why someone reports a person or a circle.
enum ReportReason { scam, payOutside, impersonation, pyramid, harassment, other }

String reportReasonWire(ReportReason r) => switch (r) {
      ReportReason.scam => 'scam',
      ReportReason.payOutside => 'pay_outside',
      ReportReason.impersonation => 'impersonation',
      ReportReason.pyramid => 'pyramid',
      ReportReason.harassment => 'harassment',
      ReportReason.other => 'other',
    };

/// Identity checks, safety reports and the person's own data.
class TrustApi {
  TrustApi(this._dio);

  final Dio _dio;

  Future<T> _call<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  Future<KycState> kycState() => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>('/users/me/kyc');
        return KycState.fromJson(r.data!);
      });

  /// Photos go to the identity partner through the API and are not kept.
  Future<KycState> verifyIdentity({
    required Uint8List nicFront,
    required Uint8List nicBack,
    required Uint8List selfie,
  }) =>
      _call(() async {
        final form = FormData.fromMap({
          'nicFront': MultipartFile.fromBytes(nicFront, filename: 'nic-front.jpg'),
          'nicBack': MultipartFile.fromBytes(nicBack, filename: 'nic-back.jpg'),
          'selfie': MultipartFile.fromBytes(selfie, filename: 'selfie.jpg'),
        });
        final r = await _dio.post<Map<String, dynamic>>('/users/me/kyc', data: form);
        return KycState.fromJson(r.data!);
      });

  Future<void> report({
    String? userId,
    String? circleId,
    required ReportReason reason,
    String? details,
  }) =>
      _call(() async {
        await _dio.post<void>('/reports', data: {
          'targetUserId': ?userId,
          'targetCircleId': ?circleId,
          'reason': reportReasonWire(reason),
          if (details != null && details.trim().isNotEmpty) 'details': details.trim(),
        });
      });

  /// Everything Pay&Save holds about me, as JSON text.
  Future<String> exportMyData() => _call(() async {
        final r = await _dio.get<String>('/users/me/export', options: Options(responseType: ResponseType.plain));
        return r.data ?? '{}';
      });

  Future<void> deleteAccount(String password) => _call(() async {
        await _dio.post<void>('/users/me/delete', data: {'password': password});
      });
}

final trustApiProvider = Provider<TrustApi>((ref) => TrustApi(ref.watch(apiClientProvider)));

final kycStateProvider = FutureProvider.autoDispose<KycState>((ref) => ref.watch(trustApiProvider).kycState());
