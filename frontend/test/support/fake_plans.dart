import 'dart:typed_data';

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

  /// Orders the server knows; [pay] makes the newest one paid, as PayHere's notification would.
  final orderList = <BillingOrder>[];

  @override
  Future<Uri> checkout(String planCode, PurchasePeriod period) async {
    calls.add('checkout:$planCode:${period.name}');
    orderList.insert(
      0,
      BillingOrder(
        id: 'o${orderList.length + 1}',
        planCode: planCode,
        period: period,
        amountMinor: period == PurchasePeriod.year ? 490000 : 49000,
        status: 'pending',
        createdAt: DateTime(2026, 11, 14, 10),
      ),
    );
    return Uri.parse('https://api.example.test/billing/pay/${orderList.first.id}?t=x');
  }

  void pay() {
    final o = orderList.first;
    orderList[0] = BillingOrder(
      id: o.id,
      planCode: o.planCode,
      period: o.period,
      amountMinor: o.amountMinor,
      status: 'paid',
      receiptNo: 'PS-2026-000001',
      paymentMethod: 'VISA',
      createdAt: o.createdAt,
      paidAt: DateTime(2026, 11, 14, 10, 2),
    );
    current = Entitlements(
      plan: pro,
      until: DateTime(2026, 12, 14),
      source: 'payment',
      enforced: true,
      activeCircles: 1,
      smsThisMonth: 20,
      smsSkippedThisMonth: 3,
    );
  }

  @override
  Future<List<BillingOrder>> orders() async => List.of(orderList);

  @override
  Future<Uint8List> receipt(String orderId) async {
    calls.add('receipt:$orderId');
    return Uint8List.fromList('%PDF'.codeUnits);
  }
}
