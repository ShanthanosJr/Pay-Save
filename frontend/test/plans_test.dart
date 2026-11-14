import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'package:pay_and_save/core/platform/platform_api.dart';

import 'support/fake_plans.dart';
import 'support/fake_platform.dart';
import 'support/pump.dart';

Future<void> tapText(WidgetTester tester, String text) async {
  final f = find.text(text).last;
  await tester.ensureVisible(f);
  await tester.pumpAndSettle();
  await tester.tap(f);
  await tester.pumpAndSettle();
}

void main() {
  testWidgets('Your plan: limits and usage in words, Pro price, and a promo code switches it on', (tester) async {
    final plans = FakePlansApi();
    await pumpApp(tester, signedIn: true, plans: plans);
    await tapText(tester, 'Profile');
    await tapText(tester, 'All settings');
    await tapText(tester, 'Limits for organizers, promo codes');

    expect(find.text('Free, with no end date'), findsOneWidget);
    expect(find.text('1 of 2'), findsOneWidget);
    expect(find.text('Up to 12'), findsOneWidget);
    expect(find.textContaining('3 not sent'), findsOneWidget);
    expect(find.text('LKR 490 a month, or LKR 4,900 a year'), findsOneWidget);

    await tester.enterText(find.byType(TextFormField).last, 'nope');
    await tapText(tester, 'Use code');
    expect(find.text('This code is not valid. Check it and try again.'), findsOneWidget);
    // let the message go so it does not cover the button
    await tester.pump(const Duration(seconds: 5));
    await tester.pumpAndSettle();

    await tester.enterText(find.byType(TextFormField).last, 'pilot2026');
    await tapText(tester, 'Use code');
    expect(plans.calls.last, 'promo:pilot2026');
    expect(find.textContaining('Organizer Pro is on until'), findsOneWidget);
    await tester.pumpAndSettle();
    expect(find.text('1 · no limit'), findsOneWidget);
    expect(find.text('LKR 490 a month, or LKR 4,900 a year'), findsNothing);
  });

  testWidgets('Buying Pro: PayHere opens outside the app; the paid plan and its receipt show on return', (tester) async {
    final plans = FakePlansApi();
    final links = <Uri>[];
    final shared = <String>[];
    await pumpApp(
      tester,
      signedIn: true,
      plans: plans,
      openedLinks: links,
      sharedFiles: shared,
      platform: FakePlatformApi(remote: const RemoteConfig(flags: {'billing_in_app': true})),
    );
    await tapText(tester, 'Profile');
    await tapText(tester, 'All settings');
    await tapText(tester, 'Limits for organizers, promo codes');

    expect(find.text('Get Organizer Pro'), findsOneWidget);
    expect(find.textContaining('Paying in the app is coming soon'), findsNothing);
    expect(find.textContaining('nothing renews by itself'), findsOneWidget);

    await tapText(tester, 'Pay LKR 490 for 1 month');
    expect(plans.calls, contains('checkout:pro:month'));
    expect(links.single.path, '/billing/pay/o1');
    expect(find.textContaining('Finish paying in your browser'), findsOneWidget);

    // PayHere confirms while the person is in the browser; they come back
    plans.pay();
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.inactive);
    tester.binding.handleAppLifecycleStateChanged(AppLifecycleState.resumed);
    await tester.pumpAndSettle();

    expect(find.textContaining('Organizer Pro'), findsWidgets);
    expect(find.text('Add more Pro time'), findsOneWidget);
    expect(find.text('Payments and receipts'), findsOneWidget);
    expect(find.text('Organizer Pro · 1 month'), findsOneWidget);
    expect(find.text('Paid'), findsOneWidget);
    expect(find.text('Receipt PS-2026-000001'), findsOneWidget);

    await tapText(tester, 'Get receipt');
    expect(plans.calls, contains('receipt:o1'));
    expect(shared, ['pay-and-save-PS-2026-000001.pdf']);
  });

  testWidgets('Without the billing flag there is nothing to buy', (tester) async {
    await pumpApp(tester, signedIn: true, plans: FakePlansApi());
    await tapText(tester, 'Profile');
    await tapText(tester, 'All settings');
    await tapText(tester, 'Limits for organizers, promo codes');
    expect(find.textContaining('Pay LKR'), findsNothing);
    expect(find.textContaining('Paying in the app is coming soon'), findsOneWidget);
  });
}
