import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pay_and_save/admin/admin_api.dart';
import 'package:pay_and_save/admin/console_app.dart';

import 'support/fake_admin.dart';

Future<ProviderContainer> pumpConsole(WidgetTester tester, FakeAdminApi api, {bool wide = true, Size? size}) async {
  tester.view.physicalSize = size ?? (wide ? const Size(1280, 900) : const Size(390 * 2, 844 * 2));
  tester.view.devicePixelRatio = size != null
      ? 1
      : wide
      ? 1
      : 2;
  addTearDown(tester.view.reset);
  final container = ProviderContainer(overrides: [adminApiProvider.overrideWithValue(api)]);
  addTearDown(container.dispose);
  await tester.pumpWidget(UncontrolledProviderScope(container: container, child: const ConsoleApp()));
  await tester.pumpAndSettle();
  return container;
}

Future<void> signIn(WidgetTester tester, {String code = '123456'}) async {
  final fields = find.byType(TextFormField);
  await tester.enterText(fields.at(0), 'nimali@payandsave.lk');
  await tester.enterText(fields.at(1), 'correct-horse-battery');
  await tester.enterText(fields.at(2), code);
  await tap(tester, find.text('Sign in'));
}

Future<void> tap(WidgetTester tester, Finder f) async {
  await tester.ensureVisible(f.last);
  await tester.pumpAndSettle();
  await tester.tap(f.last);
  await tester.pumpAndSettle();
}

Future<void> giveReason(WidgetTester tester, String reason, String action) async {
  await tester.enterText(
    find.descendant(of: find.byType(AlertDialog), matching: find.byType(TextFormField)).last,
    reason,
  );
  await tap(tester, find.descendant(of: find.byType(AlertDialog), matching: find.text(action)));
}

void main() {
  testWidgets('sign-in needs the right code; support staff see People only', (tester) async {
    final api = FakeAdminApi(role: StaffRole.support);
    await pumpConsole(tester, api);
    expect(find.text('Staff sign-in'), findsOneWidget);

    await signIn(tester, code: '000000');
    expect(find.text('Email, password or code is wrong.'), findsOneWidget);

    await signIn(tester);
    expect(find.text('Nimali · Support'), findsOneWidget);
    expect(find.text('People'), findsWidgets);
    expect(find.text('Identity checks'), findsNothing);
    expect(find.text('Promo codes'), findsNothing);

    // support can look, not act
    await tester.enterText(find.byType(TextFormField).first, '0771100002');
    await tap(tester, find.text('Search'));
    await tap(tester, find.text('Amaya Perera'));
    expect(find.text('+94771100002'), findsOneWidget);
    expect(find.text('Suspend and ban NIC'), findsNothing);
  });

  testWidgets('an admin finds a person, suspends with a reason, gives Pro and reads the audit trail', (tester) async {
    final api = FakeAdminApi();
    await pumpConsole(tester, api);
    await signIn(tester);

    await tester.enterText(find.byType(TextFormField).first, '0771100002');
    await tap(tester, find.text('Search'));
    expect(api.calls, contains('search:0771100002'));
    await tap(tester, find.text('Amaya Perera'));
    expect(find.text('*******02V'), findsOneWidget);
    expect(find.text('Organizer · 6 members · running'), findsOneWidget);
    expect(find.text('Active'), findsOneWidget);

    await tap(tester, find.text('Suspend and ban NIC'));
    // a reason is required
    await tap(tester, find.descendant(of: find.byType(AlertDialog), matching: find.text('Suspend and ban NIC')));
    expect(find.text('Give a reason (at least 3 characters)'), findsOneWidget);
    await giveReason(tester, 'Collected a pot and disappeared', 'Suspend and ban NIC');
    expect(api.calls.last, 'suspend:u1:Collected a pot and disappeared');
    expect(find.text('Suspended'), findsOneWidget);
    expect(find.text('Lift suspension'), findsOneWidget);

    await tap(tester, find.text('Give Organizer Pro'));
    await giveReason(tester, 'Cooperative pilot', 'Give Pro');
    expect(api.calls.last, 'grant:u1:pro:30:Cooperative pilot');

    await tap(tester, find.text('Show'));
    expect(find.text('user.view · Nimali'), findsOneWidget);
  });

  testWidgets('a reviewer approves an identity check and dismisses a report', (tester) async {
    final api = FakeAdminApi(role: StaffRole.reviewer);
    await pumpConsole(tester, api);
    await signIn(tester);
    // queues are audited reads: nothing loads before the reviewer opens one
    expect(api.calls.where((c) => c.startsWith('queue:')), isEmpty);
    expect(find.text('Promo codes'), findsNothing);

    await tap(tester, find.text('Identity checks'));
    expect(find.text('Face match is borderline'), findsOneWidget);
    expect(find.text('Face match 78%'), findsOneWidget);
    expect(find.text('Liveness: yes'), findsOneWidget);
    await tap(tester, find.text('Approve'));
    await giveReason(tester, 'Selfie in poor light; NIC matches', 'Approve');
    expect(api.calls, contains('kyc:k1:approve:Selfie in poor light; NIC matches'));
    expect(find.text('Nothing waiting for review'), findsOneWidget);

    await tap(tester, find.text('Reports'));
    expect(find.text('Amaya, reported by Bimal'), findsOneWidget);
    expect(find.text('3 reports in all'), findsOneWidget);
    await tap(tester, find.text('Dismiss'));
    await giveReason(tester, 'Their own second account', 'Dismiss');
    expect(api.calls, contains('report:r1:dismissed:Their own second account'));
    expect(find.text('No reports here'), findsOneWidget);
  });

  testWidgets('a reviewer reads risk signals with their arithmetic and dismisses one', (tester) async {
    final api = FakeAdminApi(role: StaffRole.reviewer);
    await pumpConsole(tester, api);
    await signIn(tester);
    expect(api.calls.where((c) => c.startsWith('queue:risk')), isEmpty);

    await tap(tester, find.text('Risk signals'));
    expect(api.calls, contains('queue:risk:open'));
    expect(find.text('Open: 1 high · 1 medium · 0 low'), findsOneWidget);
    // severity is a word and an icon, not colour alone
    expect(find.text('High'), findsOneWidget);
    expect(find.text('New organizer, large pot'), findsOneWidget);
    expect(find.text('Circle: Big seettu'), findsOneWidget);
    expect(find.text('3 turns × LKR 50,000 = LKR 150,000 per turn'), findsOneWidget);
    expect(find.text('Open organizer'), findsOneWidget);
    expect(find.text('Person: Bimal'), findsOneWidget);
    expect(find.text("The earlier payment was someone else's."), findsOneWidget);
    // only admins run the rules by hand
    expect(find.text('Run rules now'), findsNothing);

    await tap(tester, find.text('Dismiss').first);
    expect(find.text('It comes back only if something new happens.'), findsOneWidget);
    await giveReason(tester, 'Known cooperative organizer', 'Dismiss');
    expect(api.calls, contains('risk:s1:dismissed:Known cooperative organizer'));
    expect(find.text('Circle: Big seettu'), findsNothing);
    expect(find.text('Open: 0 high · 1 medium · 0 low'), findsOneWidget);
  });

  testWidgets('an admin runs the fraud rules by hand', (tester) async {
    final api = FakeAdminApi()..newSignalsOnScan = 2;
    await pumpConsole(tester, api);
    await signIn(tester);
    await tap(tester, find.text('Risk signals'));
    await tap(tester, find.text('Run rules now'));
    expect(api.calls, contains('risk:scan'));
    expect(find.text('2 new signals'), findsOneWidget);
  });

  testWidgets('an admin creates a promo code; an expired session returns to sign-in', (tester) async {
    final api = FakeAdminApi();
    final container = await pumpConsole(tester, api, wide: false);
    await signIn(tester);
    // narrow screens get a labelled bottom bar
    expect(find.byType(NavigationBar), findsOneWidget);
    await tap(tester, find.text('Promo codes'));
    await tester.enterText(find.byType(TextFormField).at(0), 'pilot2026');
    await tester.enterText(find.byType(TextFormField).at(2), '5');
    await tap(tester, find.text('Create code'));
    expect(api.calls.last, 'promo:PILOT2026:pro:180:5');
    expect(find.text('PILOT2026'), findsOneWidget);
    expect(find.text('Live'), findsOneWidget);

    container.read(staffSessionProvider.notifier).signOut(expired: true);
    await tester.pumpAndSettle();
    expect(find.text('Your session ended. Sign in again.'), findsOneWidget);
  });

  for (final size in const [Size(800, 600), Size(360, 740)]) {
    testWidgets('every section lays out at ${size.width.toInt()} px', (tester) async {
      final api = FakeAdminApi();
      await pumpConsole(tester, api, size: size);
      await signIn(tester);
      for (final section in ['Identity checks', 'Reports', 'Risk signals', 'Promo codes', 'People']) {
        await tap(tester, find.text(section));
      }
      await tester.enterText(find.byType(TextFormField).first, '0771100002');
      await tap(tester, find.text('Search'));
      await tap(tester, find.text('Amaya Perera'));
      await tap(tester, find.text('Suspend and ban NIC'));
    });
  }
}
