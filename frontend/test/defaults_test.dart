import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'support/fake_circles.dart';
import 'support/pump.dart';

Future<void> tapText(WidgetTester tester, String text) async {
  final f = find.text(text).last;
  await tester.ensureVisible(f);
  await tester.pumpAndSettle();
  await tester.tap(f);
  await tester.pumpAndSettle();
}

Future<void> openActionsFor(WidgetTester tester, String name) async {
  final more = find.byTooltip('More for $name');
  await tester.ensureVisible(more);
  await tester.pumpAndSettle();
  await tester.tap(more);
  await tester.pumpAndSettle();
}

/// Default workflow (CF-CE-11).
void main() {
  testWidgets('organizer marks an overdue payment as a default, with a note', (tester) async {
    final circles = FakeCirclesApi(seed: FakeSeed.activeOrganizer)..overdue.add(FakeCirclesApi.me);
    await pumpApp(tester, signedIn: true, circles: circles);
    await tapText(tester, 'Circles');

    await openActionsFor(tester, 'Nadeeshi Perera');
    await tapText(tester, 'Mark cycle 1 as a default');
    expect(find.text('Mark a default?'), findsOneWidget);
    // a note is required
    await tester.tap(find.widgetWithText(InkWell, 'Mark cycle 1 as a default').last);
    await tester.pumpAndSettle();
    expect(circles.calls.where((c) => c.startsWith('default:')), isEmpty);

    await tester.enterText(find.byType(TextFormField).last, 'No payment after two reminders');
    await tester.tap(find.widgetWithText(InkWell, 'Mark cycle 1 as a default').last);
    await tester.pumpAndSettle();
    expect(circles.calls.last, 'default:c1:1:u-me:No payment after two reminders');
    expect(find.textContaining('Defaulted: cycle 1'), findsOneWidget);

    // and can withdraw it once settled
    await openActionsFor(tester, 'Nadeeshi Perera');
    expect(find.text('Mark cycle 1 as a default'), findsNothing);
    await tapText(tester, 'Withdraw default for cycle 1');
    await tester.enterText(find.byType(TextFormField).last, 'Paid in cash on Friday');
    await tester.tap(find.widgetWithText(InkWell, 'Withdraw default for cycle 1').last);
    await tester.pumpAndSettle();
    expect(circles.calls.last, startsWith('withdraw:c1:'));
    expect(find.textContaining('Defaulted: cycle 1'), findsNothing);
  });

  testWidgets('the evidence pack is shared as a PDF', (tester) async {
    final shared = <String>[];
    final circles = FakeCirclesApi(seed: FakeSeed.activeOrganizer);
    await pumpApp(tester, signedIn: true, circles: circles, sharedFiles: shared);
    await tapText(tester, 'Circles');

    await openActionsFor(tester, 'Kamala Silva');
    // nothing overdue: only the evidence pack
    expect(find.textContaining('as a default'), findsNothing);
    await tapText(tester, 'Evidence pack (PDF)');
    expect(circles.calls.last, 'evidence:c1:u-kamala');
    expect(shared.single, endsWith('.pdf'));
  });

  testWidgets('a member sees actions only on their own row', (tester) async {
    await pumpApp(tester, signedIn: true, circles: FakeCirclesApi(seed: FakeSeed.activeMember));
    await tapText(tester, 'Circles');
    expect(find.byTooltip('More for Nadeeshi Perera'), findsOneWidget);
    expect(find.byTooltip('More for Kamala Silva'), findsNothing);
  });
}
