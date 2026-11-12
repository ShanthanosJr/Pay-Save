import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pay_and_save/core/providers/prefs_store.dart';
import 'package:pay_and_save/core/trust/app_lock.dart';
import 'package:pay_and_save/features/trust/scam_warning.dart';

import 'support/fake_circles.dart';
import 'support/pump.dart';

Future<void> tapText(WidgetTester tester, String text) async {
  final f = find.text(text).last;
  await tester.ensureVisible(f);
  await tester.pumpAndSettle();
  await tester.tap(f);
  await tester.pumpAndSettle();
}

Future<void> tapButton(WidgetTester tester, String label) async {
  final f = find.widgetWithText(InkWell, label).last;
  await tester.ensureVisible(f);
  await tester.pumpAndSettle();
  await tester.tap(f);
  await tester.pumpAndSettle();
}

/// C1 trust foundation, client side.
void main() {
  group('scam warning in chat', () {
    test('flags payment requests, account numbers, links and code requests', () {
      for (final text in [
        'Please send money to 0071 2345 6789',
        'My new account is BOC 007123456789',
        'Pay me here: https://pay-me.example',
        'Tell me the OTP you got',
        'මගේ අලුත් ගිණුමට දාන්න',
        'என் புதிய கணக்குக்கு அனுப்புங்கள்',
      ]) {
        expect(looksLikePaymentRequest(text), isTrue, reason: text);
      }
    });

    test('leaves ordinary chat alone', () {
      for (final text in ['See you at the meeting on 12th', 'Paid my share today', 'Thanks akka!', 'Call me at 5']) {
        expect(looksLikePaymentRequest(text), isFalse, reason: text);
      }
    });
  });

  group('app lock', () {
    late ProviderContainer container;
    late MemoryPrefsStore prefs;

    setUp(() async {
      prefs = MemoryPrefsStore();
      container = ProviderContainer(overrides: [prefsStoreProvider.overrideWithValue(prefs)]);
      addTearDown(container.dispose);
      container.read(appLockProvider);
      await Future<void>.delayed(Duration.zero);
    });

    test('keeps only a salted hash of the PIN and checks it', () async {
      final lock = container.read(appLockProvider.notifier);
      await lock.setPin('4826');
      final saved = prefs.values['app_lock_pin']!;
      expect(saved, isNot(contains('4826')));
      expect(saved.split(':'), hasLength(2));
      expect(container.read(appLockProvider).enabled, isTrue);

      expect(await lock.checkPin('1111'), isFalse);
      expect(container.read(appLockProvider).failedAttempts, 1);
      expect(await lock.checkPin('4826'), isTrue);
      expect(container.read(appLockProvider).failedAttempts, 0);
    });

    test('accepts only 4 to 6 digits', () {
      expect(AppLockController.validPin('123'), isFalse);
      expect(AppLockController.validPin('1234'), isTrue);
      expect(AppLockController.validPin('123456'), isTrue);
      expect(AppLockController.validPin('1234567'), isFalse);
      expect(AppLockController.validPin('12a4'), isFalse);
    });

    test('a saved PIN locks the app when it opens', () async {
      await container.read(appLockProvider.notifier).setPin('4826');
      final next = ProviderContainer(overrides: [prefsStoreProvider.overrideWithValue(prefs)]);
      addTearDown(next.dispose);
      next.read(appLockProvider);
      await Future<void>.delayed(Duration.zero);
      expect(next.read(appLockProvider), isA<AppLockState>().having((s) => s.locked, 'locked', isTrue));
    });
  });

  group('circle agreement', () {
    testWidgets('a member reads the terms and signs before the circle can start', (tester) async {
      final circles = FakeCirclesApi(seed: FakeSeed.draftFixedOrganizer)..clearSignatures('c2');
      await pumpApp(tester, signedIn: true, circles: circles);
      await tapText(tester, 'Circles');

      expect(find.text('Circle agreement'), findsOneWidget);
      expect(find.textContaining('until every member has received the pot once'), findsOneWidget);
      expect(find.text('0 of 3 members have signed'), findsOneWidget);
      expect(find.text('3 still to sign the agreement'), findsOneWidget);

      await tapText(tester, 'I agree and sign');
      expect(circles.calls.last, 'sign:c2:${'ab' * 32}');
      expect(find.textContaining('You signed on'), findsOneWidget);
    });
  });

  group('payout change warning', () {
    testWidgets('payers see what changed and that it is new', (tester) async {
      final circles = FakeCirclesApi(seed: FakeSeed.activeMember)
        ..payToJson = {
          'cycleNumber': 1,
          'dueDate': '2026-10-30',
          'collectionMode': 'direct_to_recipient',
          'youReceive': false,
          'payee': {'id': 'u-kamala', 'fullName': 'Kamala Silva', 'username': null, 'avatarUrl': null},
          'amount': {'count': 1, 'unitMinor': 500000, 'totalMinor': 500000, 'entryIds': <String>[]},
          'reference': 'RC-101 C1 Nadeeshi',
          'recentChange': {
            'changedAt': DateTime.now().subtract(const Duration(hours: 2)).toUtc().toIso8601String(),
            'coolingUntil': DateTime.now().add(const Duration(hours: 46)).toUtc().toIso8601String(),
            'previous': ['Cash in person'],
            'added': ['Sampath · ••••9911'],
          },
          'methods': [
            {
              'id': 'pm-new',
              'kind': 'bank_transfer',
              'summary': 'Sampath · ••••9911',
              'preferred': true,
              'recentlyAdded': true,
              'details': {'kind': 'bank_transfer', 'bankName': 'Sampath', 'accountName': 'K Silva', 'accountNumber': '000199119911'},
            },
          ],
        };
      await pumpApp(tester, signedIn: true, circles: circles);
      await tapButton(tester, 'Pay now');

      expect(find.textContaining('Kamala Silva changed how they are paid'), findsOneWidget);
      expect(find.textContaining('Call Kamala Silva on a number you already know'), findsOneWidget);
      expect(find.text('Added: Sampath · ••••9911'), findsOneWidget);
      expect(find.text('Before: Cash in person'), findsOneWidget);
      expect(find.text('New'), findsOneWidget);
    });
  });

  group('step-up confirmation', () {
    testWidgets('with app lock on, verifying a payment asks for the PIN first', (tester) async {
      final prefs = MemoryPrefsStore();
      final circles = FakeCirclesApi(seed: FakeSeed.activeOrganizer);
      await pumpApp(tester, signedIn: true, circles: circles, prefs: prefs);
      final container = ProviderScope.containerOf(tester.element(find.byType(MaterialApp)));
      await container.read(appLockProvider.notifier).setPin('4826');
      await tester.pumpAndSettle();

      await tapText(tester, 'Payments to verify');
      await tapText(tester, 'Ruwan Perera');
      await tapButton(tester, 'Verify');
      expect(circles.calls.where((c) => c.startsWith('verify:')), isEmpty);

      expect(find.text('Confirm it is you'), findsOneWidget);
      for (final d in ['4', '8', '2', '6']) {
        await tester.tap(find.text(d).last);
        await tester.pump();
      }
      await tester.tap(find.byIcon(Icons.check_rounded).last);
      await tester.pumpAndSettle();
      expect(circles.calls.where((c) => c.startsWith('verify:')), hasLength(1));
    });
  });
}
