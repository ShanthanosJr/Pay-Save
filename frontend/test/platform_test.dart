import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pay_and_save/core/platform/analytics.dart';
import 'package:pay_and_save/core/platform/platform_api.dart';
import 'package:pay_and_save/core/providers/prefs_store.dart';

import 'support/fake_platform.dart';
import 'support/pump.dart';

Future<void> tapText(WidgetTester tester, String text) async {
  final f = find.text(text).last;
  await tester.ensureVisible(f);
  await tester.pumpAndSettle();
  await tester.tap(f);
  await tester.pumpAndSettle();
}

/// C2 production platform, client side.
void main() {
  group('remote config', () {
    testWidgets('an unsupported version is blocked with an update button', (tester) async {
      await pumpApp(
        tester,
        signedIn: true,
        platform: FakePlatformApi(
          remote: const RemoteConfig(updateRequired: true, storeUrl: 'https://play.google.com/store/apps/details?id=x'),
        ),
      );
      expect(find.text('Please update Pay&Save'), findsOneWidget);
      expect(find.text('Update now'), findsOneWidget);
    });

    testWidgets('home shows the service notice in the reader’s language and a dismissible update hint', (tester) async {
      await pumpApp(
        tester,
        signedIn: true,
        platform: FakePlatformApi(
          remote: const RemoteConfig(
            updateAvailable: true,
            storeUrl: 'https://play.google.com/store/apps/details?id=x',
            statusBanner: StatusBanner(warning: true, text: {'en': 'SMS codes are slow on one network today'}),
          ),
        ),
      );
      expect(find.text('Service notice'), findsOneWidget);
      expect(find.text('SMS codes are slow on one network today'), findsOneWidget);
      expect(find.text('A new version is ready'), findsOneWidget);
      await tester.tap(find.byTooltip('Close').first);
      await tester.pumpAndSettle();
      expect(find.text('A new version is ready'), findsNothing);
      expect(find.text('Please update Pay&Save'), findsNothing);
    });
  });

  group('support', () {
    testWidgets('a member reads an answer, sends a request and sees its reference', (tester) async {
      final platform = FakePlatformApi(remote: const RemoteConfig(supportWhatsapp: '94770000000'));
      await pumpApp(tester, signedIn: true, platform: platform);
      await tapText(tester, 'Profile');
      await tapText(tester, 'All settings');
      await tapText(tester, 'Help and support');

      await tapText(tester, 'Does Pay&Save hold or move my money?');
      expect(find.textContaining('Pay&Save keeps a shared record'), findsOneWidget);
      expect(find.text('Chat on WhatsApp'), findsOneWidget);
      expect(find.text('You have not sent any requests.'), findsOneWidget);

      await tapText(tester, 'A payment');
      await tester.enterText(find.byType(TextField).last, 'My payment shows pending for three days');
      await tester.pumpAndSettle();
      await tapText(tester, 'Send');
      expect(platform.calls, contains('ticket:payment'));
      expect(find.text('Sent. Your reference is SR-1001.'), findsOneWidget);
      expect(find.textContaining('SR-1001 · A payment'), findsOneWidget);
    });
  });

  group('analytics', () {
    test('batches known events with no personal data, and stops when switched off', () async {
      final api = FakePlatformApi();
      final prefs = MemoryPrefsStore();
      final c = ProviderContainer(overrides: [
        platformApiProvider.overrideWithValue(api),
        prefsStoreProvider.overrideWithValue(prefs),
        appInfoProvider.overrideWith((ref) async => const AppInfo(platform: 'ios', version: '1.2.3')),
      ]);
      addTearDown(c.dispose);
      c.read(shareUsageProvider);
      await Future<void>.delayed(Duration.zero);

      final a = c.read(analyticsProvider)
        ..track('circle_created', {'interval': 'monthly', 'members': 6})
        ..screen('/circles/:id/verify');
      await a.flush();
      expect(api.eventBatches, hasLength(1));
      final batch = api.eventBatches.single;
      expect(batch['platform'], 'ios');
      expect(batch['appVersion'], '1.2.3');
      expect(batch['sessionId'], a.sessionId);
      expect((batch['events'] as List).map((e) => (e as Map)['name']), ['circle_created', 'screen_view']);

      c.read(shareUsageProvider.notifier).set(false);
      expect(prefs.values['share_usage'], 'false');
      a.track('app_open');
      await a.flush();
      expect(api.eventBatches, hasLength(1));
    });
  });

  group('push', () {
    testWidgets('signing in registers this phone and a tapped push opens the inbox', (tester) async {
      final platform = FakePlatformApi();
      final push = FakePushClient();
      await pumpApp(tester, signedIn: true, platform: platform, push: push);
      await tester.pumpAndSettle();
      expect(platform.calls, contains('register:fake-fcm-token-0001'));

      push.tap({'kind': 'dispute_updated'});
      await tester.pumpAndSettle();
      expect(find.text('Notifications'), findsWidgets);
    });
  });
}
