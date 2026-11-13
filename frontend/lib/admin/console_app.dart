import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/theme/app_colors.dart';
import '../core/theme/app_theme.dart';
import '../core/widgets/ps_section.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'console_shell.dart';
import 'sign_in_page.dart';

/// Console language. Not stored: staff pick it on the sign-in page.
class ConsoleLocale extends Notifier<Locale> {
  @override
  Locale build() => const Locale('en');

  void set(Locale l) => state = l;
}

final consoleLocaleProvider = NotifierProvider<ConsoleLocale, Locale>(ConsoleLocale.new);

/// The staff back office (CF-OP-01): a web app built from the same Flutter
/// project with `flutter build web -t lib/main_admin.dart`.
class ConsoleApp extends ConsumerWidget {
  const ConsoleApp({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final signedIn = ref.watch(staffSessionProvider.select((s) => s.staff != null));
    return MaterialApp(
      title: 'Pay&Save Console',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.light.copyWith(scaffoldBackgroundColor: AppColors.canvas),
      locale: ref.watch(consoleLocaleProvider),
      supportedLocales: AppLocalizations.supportedLocales,
      localizationsDelegates: const [
        AppLocalizations.delegate,
        GlobalMaterialLocalizations.delegate,
        GlobalWidgetsLocalizations.delegate,
        GlobalCupertinoLocalizations.delegate,
      ],
      // A new sign-in starts on a fresh navigator, so nothing from the
      // previous session stays on screen.
      home: signedIn ? const ConsoleShell() : const SignInPage(),
    );
  }
}

class ConsoleLanguagePicker extends ConsumerWidget {
  const ConsoleLanguagePicker({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    return PsSegmented<String>(
      segments: [('en', l10n.languageEnglish), ('si', l10n.languageSinhala), ('ta', l10n.languageTamil)],
      selected: ref.watch(consoleLocaleProvider).languageCode,
      onChanged: (code) => ref.read(consoleLocaleProvider.notifier).set(Locale(code)),
    );
  }
}
