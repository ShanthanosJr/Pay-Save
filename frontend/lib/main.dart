import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'core/auth/auth_controller.dart';
import 'core/platform/analytics.dart' show CrashReportsPref;
import 'core/platform/crash_reporting.dart';
import 'core/platform/firebase_init.dart';
import 'core/platform/push.dart';
import 'core/providers/prefs_store.dart';
import 'core/providers/locale_provider.dart';
import 'core/providers/text_scale_provider.dart';
import 'core/router/app_router.dart';
import 'core/theme/app_theme.dart';
import 'core/widgets/ps_brand_loader.dart';
import 'features/platform/app_notices.dart';
import 'features/platform/platform_bootstrap.dart';
import 'features/trust/app_lock_ui.dart';
import 'l10n/gen/app_localizations.dart';

Future<void> main() async {
  WidgetsFlutterBinding.ensureInitialized();
  // Errors from here on are routed to the reporter (a no-op until Firebase is up).
  installCrashHandlers();
  final firebaseReady = await initFirebase();
  if (firebaseReady) {
    try {
      final saved = await const SecurePrefsStore().read(CrashReportsPref.key);
      Crash.reporter = await FirebaseCrashReporter.create(enabledByPerson: saved != 'false')
          .timeout(const Duration(seconds: 3));
    } catch (_) {
      // reporting must never stop the app from opening
    }
  }
  final push = FirebasePushClient.create(firebaseReady: firebaseReady);
  runApp(ProviderScope(
    overrides: [pushClientProvider.overrideWithValue(push)],
    child: const PayAndSaveApp(),
  ));
}

class PayAndSaveApp extends ConsumerWidget {
  const PayAndSaveApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final router = ref.watch(appRouterProvider);
    final locale = ref.watch(localeProvider);
    final textSize = ref.watch(textScaleProvider);

    return MaterialApp.router(
      title: 'Pay&Save',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light,
      scrollBehavior: const _AppScrollBehavior(),
      scaffoldMessengerKey: rootMessengerKey,
      locale: locale,
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      routerConfig: router,
      builder: (context, child) {
        final mq = MediaQuery.of(context);
        return MediaQuery(
          data: mq.copyWith(textScaler: TextScaler.linear(mq.textScaler.scale(1) * textSize.factor)),
          // The branded loader covers the app until the saved session has
          // been checked, then fades out over the first real screen.
          child: Consumer(
            builder: (context, ref, _) => PsSplashGate(
              ready: ref.watch(authControllerProvider.select((a) => a is! AuthUnknown)),
              child: PlatformBootstrap(
                // an unsupported version is stopped before anything else (CF-OP-04)
                child: ForceUpdateGate(
                  // a PIN or fingerprint before anything shows (CF-ID-06)
                  child: AppLockGate(child: child!),
                ),
              ),
            ),
          ),
        );
      },
    );
  }
}

/// Lists stop at their ends instead of Android's default overscroll effect,
/// which stretches the whole page, text included.
class _AppScrollBehavior extends MaterialScrollBehavior {
  const _AppScrollBehavior();

  @override
  Widget buildOverscrollIndicator(BuildContext context, Widget child, ScrollableDetails details) => child;

  @override
  ScrollPhysics getScrollPhysics(BuildContext context) => const ClampingScrollPhysics();
}
