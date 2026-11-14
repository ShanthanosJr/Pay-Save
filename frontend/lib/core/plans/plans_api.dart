import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../api/api_exception.dart';
import '../auth/auth_controller.dart';

/// A plan an organizer can hold. Null limits mean unlimited; prices are minor units.
class Plan {
  const Plan({
    required this.code,
    required this.name,
    this.maxActiveCircles,
    this.maxMembersPerCircle,
    required this.smsPerMonth,
    required this.reports,
    required this.bulkCash,
    required this.badge,
    this.priceMonthMinor,
    this.priceYearMinor,
  });

  final String code;
  final String name;
  final int? maxActiveCircles;
  final int? maxMembersPerCircle;
  final int smsPerMonth;
  final bool reports;
  final bool bulkCash;
  final bool badge;
  final int? priceMonthMinor;
  final int? priceYearMinor;

  bool get isFree => code == 'free';

  factory Plan.fromJson(Map<String, dynamic> j) => Plan(
        code: j['code'] as String,
        name: j['name'] as String? ?? j['code'] as String,
        maxActiveCircles: (j['maxActiveCircles'] as num?)?.toInt(),
        maxMembersPerCircle: (j['maxMembersPerCircle'] as num?)?.toInt(),
        smsPerMonth: (j['smsPerMonth'] as num?)?.toInt() ?? 0,
        reports: j['reports'] as bool? ?? false,
        bulkCash: j['bulkCash'] as bool? ?? false,
        badge: j['badge'] as bool? ?? false,
        priceMonthMinor: (j['priceMonthMinor'] as num?)?.toInt(),
        priceYearMinor: (j['priceYearMinor'] as num?)?.toInt(),
      );
}

/// What the signed-in person's plan lets them do, and how much they have used.
class Entitlements {
  const Entitlements({
    required this.plan,
    this.until,
    required this.source,
    required this.enforced,
    required this.activeCircles,
    required this.smsThisMonth,
    required this.smsSkippedThisMonth,
  });

  final Plan plan;
  final DateTime? until;

  /// free, promo, staff or payment.
  final String source;

  /// False while limits are only shown, not applied.
  final bool enforced;
  final int activeCircles;
  final int smsThisMonth;
  final int smsSkippedThisMonth;

  factory Entitlements.fromJson(Map<String, dynamic> j) {
    final usage = j['usage'] as Map<String, dynamic>? ?? const {};
    return Entitlements(
      plan: Plan.fromJson(j['plan'] as Map<String, dynamic>),
      until: j['until'] == null ? null : DateTime.parse(j['until'] as String).toLocal(),
      source: j['source'] as String? ?? 'free',
      enforced: j['enforced'] as bool? ?? false,
      activeCircles: (usage['activeCircles'] as num?)?.toInt() ?? 0,
      smsThisMonth: (usage['smsThisMonth'] as num?)?.toInt() ?? 0,
      smsSkippedThisMonth: (usage['smsSkippedThisMonth'] as num?)?.toInt() ?? 0,
    );
  }
}

/// Plans, the person's entitlements and promo codes (C3).
enum PurchasePeriod { month, year }

/// One purchase of a plan through PayHere (ADR-0005). Amounts are minor units.
class BillingOrder {
  const BillingOrder({
    required this.id,
    required this.planCode,
    required this.period,
    required this.amountMinor,
    required this.status,
    this.receiptNo,
    this.paymentMethod,
    required this.createdAt,
    this.paidAt,
  });

  final String id;
  final String planCode;
  final PurchasePeriod period;
  final int amountMinor;

  /// pending, paid, failed, cancelled or chargedback.
  final String status;
  final String? receiptNo;
  final String? paymentMethod;
  final DateTime createdAt;
  final DateTime? paidAt;

  bool get hasReceipt => receiptNo != null;

  factory BillingOrder.fromJson(Map<String, dynamic> j) => BillingOrder(
        id: j['id'] as String,
        planCode: j['planCode'] as String,
        period: PurchasePeriod.values.byName(j['period'] as String),
        amountMinor: (j['amountMinor'] as num).toInt(),
        status: j['status'] as String,
        receiptNo: j['receiptNo'] as String?,
        paymentMethod: j['paymentMethod'] as String?,
        createdAt: DateTime.parse(j['createdAt'] as String).toLocal(),
        paidAt: j['paidAt'] == null ? null : DateTime.parse(j['paidAt'] as String).toLocal(),
      );
}

class PlansApi {
  PlansApi(this._dio);

  final Dio _dio;

  Future<T> _call<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  Future<List<Plan>> catalogue() => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>('/plans');
        return [for (final p in r.data!['plans'] as List) Plan.fromJson(p as Map<String, dynamic>)];
      });

  Future<Entitlements> mine() => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>('/users/me/plan');
        return Entitlements.fromJson(r.data!);
      });

  Future<Entitlements> redeemPromo(String code) => _call(() async {
        final r = await _dio.post<Map<String, dynamic>>('/users/me/plan/promo', data: {'code': code});
        return Entitlements.fromJson(r.data!);
      });

  /// Starts a purchase; the returned link opens PayHere's hosted checkout.
  Future<Uri> checkout(String planCode, PurchasePeriod period) => _call(() async {
        final r = await _dio.post<Map<String, dynamic>>(
          '/billing/checkout',
          data: {'planCode': planCode, 'period': period.name},
        );
        return Uri.parse(r.data!['checkoutUrl'] as String);
      });

  Future<List<BillingOrder>> orders() => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>('/billing/orders');
        return [for (final o in r.data!['orders'] as List) BillingOrder.fromJson(o as Map<String, dynamic>)];
      });

  Future<Uint8List> receipt(String orderId) => _call(() async {
        final r = await _dio.get<List<int>>(
          '/billing/orders/$orderId/receipt',
          options: Options(responseType: ResponseType.bytes),
        );
        return Uint8List.fromList(r.data!);
      });
}

/// Opens a link outside the app (the browser for PayHere's checkout).
typedef ExternalLinkOpener = Future<void> Function(Uri uri);

final externalLinkOpenerProvider = Provider<ExternalLinkOpener>(
  (ref) => (uri) async {
    await launchUrl(uri, mode: LaunchMode.externalApplication);
  },
);

final billingOrdersProvider =
    FutureProvider.autoDispose<List<BillingOrder>>((ref) => ref.watch(plansApiProvider).orders());

final plansApiProvider = Provider<PlansApi>((ref) => PlansApi(ref.watch(apiClientProvider)));

final myPlanProvider = FutureProvider.autoDispose<Entitlements>((ref) => ref.watch(plansApiProvider).mine());

final planCatalogueProvider = FutureProvider.autoDispose<List<Plan>>((ref) => ref.watch(plansApiProvider).catalogue());
