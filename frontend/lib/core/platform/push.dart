import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:firebase_messaging/firebase_messaging.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../auth/auth_controller.dart';
import 'platform_api.dart';
import 'crash_reporting.dart';

/// A tapped or received push, reduced to what the app needs to react.
class PushTap {
  const PushTap(this.data);

  final Map<String, String> data;

  String get kind => data['kind'] ?? '';
  String? get circleId => data['circleId'];
  String? get chatId => data['chatId'];
}

/// The phone's push service, behind an interface so tests and web use a no-op.
abstract class PushClient {
  bool get available;
  Future<String?> token();
  Stream<String> get tokenRefreshes;
  Stream<PushTap> get foreground;
  Stream<PushTap> get opened;
  Future<PushTap?> initialTap();
  Future<void> deleteToken();
}

class NoopPushClient implements PushClient {
  const NoopPushClient();
  @override
  bool get available => false;
  @override
  Future<String?> token() async => null;
  @override
  Stream<String> get tokenRefreshes => const Stream.empty();
  @override
  Stream<PushTap> get foreground => const Stream.empty();
  @override
  Stream<PushTap> get opened => const Stream.empty();
  @override
  Future<PushTap?> initialTap() async => null;
  @override
  Future<void> deleteToken() async {}
}

/// Firebase options come from `--dart-define`s, so no google-services.json
/// is needed in the repo. Missing values = push off (development, web).
const _apiKey = String.fromEnvironment('FIREBASE_API_KEY');
const _projectId = String.fromEnvironment('FIREBASE_PROJECT_ID');
const _senderId = String.fromEnvironment('FIREBASE_SENDER_ID');
const _androidAppId = String.fromEnvironment('FIREBASE_ANDROID_APP_ID');
const _iosAppId = String.fromEnvironment('FIREBASE_IOS_APP_ID');
const _iosBundleId = String.fromEnvironment('FIREBASE_IOS_BUNDLE_ID', defaultValue: 'lk.payandsave.payAndSave');

FirebaseOptions? firebaseOptions() {
  if (kIsWeb || _apiKey.isEmpty || _projectId.isEmpty || _senderId.isEmpty) return null;
  final ios = defaultTargetPlatform == TargetPlatform.iOS;
  final appId = ios ? _iosAppId : _androidAppId;
  if (appId.isEmpty) return null;
  return FirebaseOptions(
    apiKey: _apiKey,
    appId: appId,
    messagingSenderId: _senderId,
    projectId: _projectId,
    iosBundleId: ios ? _iosBundleId : null,
  );
}

class FirebasePushClient implements PushClient {
  FirebasePushClient._();

  /// A no-op client when Firebase did not start (see initFirebase).
  static PushClient create({required bool firebaseReady}) =>
      firebaseReady ? FirebasePushClient._() : const NoopPushClient();

  FirebaseMessaging get _fm => FirebaseMessaging.instance;

  static PushTap _tap(RemoteMessage m) => PushTap({for (final e in m.data.entries) e.key: '${e.value}'});

  @override
  bool get available => true;

  @override
  Future<String?> token() async {
    // Android 13+ and iOS ask the person once; a refusal leaves SMS reminders.
    final settings = await _fm.requestPermission();
    if (settings.authorizationStatus == AuthorizationStatus.denied) return null;
    // Registration tokens are what FCM HTTP v1 `message.token` takes; the
    // newer installation-ID flow can replace this once the backend sends to FIDs.
    // ignore: deprecated_member_use
    return _fm.getToken();
  }

  @override
  // ignore: deprecated_member_use
  Stream<String> get tokenRefreshes => _fm.onTokenRefresh;

  @override
  Stream<PushTap> get foreground => FirebaseMessaging.onMessage.map(_tap);

  @override
  Stream<PushTap> get opened => FirebaseMessaging.onMessageOpenedApp.map(_tap);

  @override
  Future<PushTap?> initialTap() async {
    final m = await _fm.getInitialMessage();
    return m == null ? null : _tap(m);
  }

  @override
  // ignore: deprecated_member_use
  Future<void> deleteToken() => _fm.deleteToken();
}

/// Overridden in main() with the real client once Firebase is ready.
final pushClientProvider = Provider<PushClient>((ref) => const NoopPushClient());

/// Keeps this phone registered for the signed-in person and forwards taps.
class PushRegistration {
  PushRegistration(this._ref);

  final Ref _ref;
  String? _token;
  final _subs = <StreamSubscription<Object?>>[];

  PushClient get _client => _ref.read(pushClientProvider);

  Future<void> start() async {
    if (!_client.available) return;
    _subs.add(_client.tokenRefreshes.listen((t) => _register(t)));
    _ref.listen(authControllerProvider, (prev, next) {
      if (next is AuthLoggedIn && prev is! AuthLoggedIn) _signIn();
    }, fireImmediately: true);
  }

  Future<void> _signIn() async {
    try {
      final t = await _client.token();
      if (t != null) await _register(t);
    } catch (e, st) {
      Crash.nonFatal(e, st, reason: 'push_registration');
    }
  }

  Future<void> _register(String token) async {
    _token = token;
    if (_ref.read(authControllerProvider) is! AuthLoggedIn) return;
    final app = await _ref.read(appInfoProvider.future);
    await _ref.read(platformApiProvider).registerDevice(token, app);
  }

  /// Before signing out: this phone stops receiving the person's pushes.
  Future<void> signOut() async {
    final t = _token;
    if (t == null) return;
    try {
      await _ref.read(platformApiProvider).unregisterDevice(t);
      await _client.deleteToken();
    } catch (_) {}
    _token = null;
  }

  void dispose() {
    for (final s in _subs) {
      s.cancel();
    }
  }
}

final pushRegistrationProvider = Provider<PushRegistration>((ref) {
  final r = PushRegistration(ref);
  ref.onDispose(r.dispose);
  return r;
});
