import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/auth/auth_controller.dart';
import '../../core/circles/circles_providers.dart';
import '../../core/platform/crash_reporting.dart';
import '../../core/platform/platform_api.dart';
import '../../core/notifications/notifications.dart';
import '../../core/platform/analytics.dart';
import '../../core/platform/push.dart';
import '../../core/router/app_router.dart';
import '../../l10n/gen/app_localizations.dart';

/// Lets code outside a Scaffold show a snack bar (a push arriving).
final rootMessengerKey = GlobalKey<ScaffoldMessengerState>();

/// Starts push registration, opens the right screen when a push is tapped,
/// reports screens to analytics by route pattern, and flushes analytics
/// when the app goes to the background.
class PlatformBootstrap extends ConsumerStatefulWidget {
  const PlatformBootstrap({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<PlatformBootstrap> createState() => _PlatformBootstrapState();
}

class _PlatformBootstrapState extends ConsumerState<PlatformBootstrap> with WidgetsBindingObserver {
  final _subs = <StreamSubscription<Object?>>[];
  GoRouter? _router;
  String? _lastScreen;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
    WidgetsBinding.instance.addPostFrameCallback((_) => _start());
  }

  Future<void> _start() async {
    if (!mounted) return;
    final analytics = ref.read(analyticsProvider)..track('app_open');
    _setCrashContext();
    ref.listenManual(authControllerProvider, (_, _) => _setCrashContext());
    final GoRouter router = ref.read(appRouterProvider);
    router.routerDelegate.addListener(_onRoute);
    _router = router;

    final push = ref.read(pushClientProvider);
    await ref.read(pushRegistrationProvider).start();
    _subs
      ..add(push.opened.listen(_open))
      ..add(push.foreground.listen(_arrived));
    final first = await push.initialTap();
    if (first != null) _open(first);
    analytics.flush();
  }

  /// Coarse context that helps read a report and identifies nobody.
  Future<void> _setCrashContext() async {
    final app = await ref.read(appInfoProvider.future);
    if (!mounted) return;
    Crash.reporter
      ..setKey('app_version', app.version)
      ..setKey('locale', Localizations.localeOf(context).languageCode)
      ..setKey('signed_in', ref.read(authControllerProvider) is AuthLoggedIn);
  }

  void _onRoute() {
    final pattern = _router?.state.fullPath;
    if (pattern == null || pattern.isEmpty || pattern == _lastScreen) return;
    _lastScreen = pattern;
    // route patterns only (`/circles/:id/verify`), never ids
    Crash.reporter.setKey('screen', pattern);
    Crash.breadcrumb('screen $pattern');
    ref.read(analyticsProvider).screen(pattern);
  }

  /// Fresh data for whatever the push was about.
  void _refresh(PushTap t) {
    ref.invalidate(inboxProvider);
    if (t.circleId != null) {
      ref.invalidate(circleDetailProvider(t.circleId!));
      ref.invalidate(myCirclesProvider);
    }
  }

  void _arrived(PushTap t) {
    _refresh(t);
    if (!mounted || t.kind == 'chat_message') return;
    final l10n = AppLocalizations.of(context);
    rootMessengerKey.currentState?.showSnackBar(SnackBar(
      content: Text(l10n.pushArrived),
      action: SnackBarAction(label: l10n.pushOpen, onPressed: () => _open(t)),
    ));
  }

  void _open(PushTap t) {
    _refresh(t);
    ref.read(analyticsProvider).track('push_opened', {'kind': t.kind});
    final GoRouter router = _router ?? ref.read(appRouterProvider);
    if (t.chatId != null) {
      router.push('/chats/${t.chatId}');
    } else if (t.kind == 'circle_invitation') {
      router.go('/home');
    } else if (t.circleId != null) {
      ref.read(selectedCircleIdProvider.notifier).select(t.circleId!);
      router.go(t.kind == 'payment_recorded' ? '/circles/${t.circleId}/verify' : '/circle');
    } else {
      router.push('/notifications');
    }
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) {
      ref.read(analyticsProvider).flush();
    }
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    _router?.routerDelegate.removeListener(_onRoute);
    for (final s in _subs) {
      s.cancel();
    }
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
