import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/fake_plans.dart';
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
}
