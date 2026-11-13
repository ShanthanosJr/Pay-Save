import 'package:dio/dio.dart';
import 'package:pay_and_save/core/api/api_exception.dart';
import 'package:pay_and_save/core/plans/plans_api.dart';

/// In-memory plans: Free with one circle; promo code PILOT2026 gives 180 days of Pro.
class FakePlansApi extends PlansApi {
  FakePlansApi() : super(Dio());

  static const free = Plan(
    code: 'free',
    name: 'Free',
    maxActiveCircles: 2,
    maxMembersPerCircle: 12,
    smsPerMonth: 20,
    reports: false,
    bulkCash: false,
    badge: false,
    priceMonthMinor: 0,
    priceYearMinor: 0,
  );
  static const pro = Plan(
    code: 'pro',
    name: 'Organizer Pro',
    smsPerMonth: 200,
    reports: true,
    bulkCash: true,
    badge: true,
    priceMonthMinor: 49000,
    priceYearMinor: 490000,
  );

  final calls = <String>[];
  Entitlements current = const Entitlements(
    plan: free,
    source: 'free',
    enforced: true,
    activeCircles: 1,
    smsThisMonth: 20,
    smsSkippedThisMonth: 3,
  );

  @override
  Future<List<Plan>> catalogue() async => const [free, pro];

  @override
  Future<Entitlements> mine() async => current;

  @override
  Future<Entitlements> redeemPromo(String code) async {
    calls.add('promo:$code');
    if (code.toUpperCase() != 'PILOT2026') throw ApiException(code: 'PROMO_INVALID', statusCode: 404);
    current = Entitlements(
      plan: pro,
      until: DateTime(2027, 5, 11),
      source: 'promo',
      enforced: true,
      activeCircles: 1,
      smsThisMonth: 20,
      smsSkippedThisMonth: 3,
    );
    return current;
  }
}
