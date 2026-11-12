import 'package:dio/dio.dart';
import '../platform/analytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import '../api/api_config.dart';
import '../api/api_exception.dart';
import 'auth_api.dart';
import 'auth_models.dart';
import '../platform/push.dart';
import 'token_store.dart';

sealed class AuthState {
  const AuthState();
}

class AuthUnknown extends AuthState {
  const AuthUnknown();
}

class AuthLoggedOut extends AuthState {
  const AuthLoggedOut();
}

class AuthLoggedIn extends AuthState {
  const AuthLoggedIn(this.user);
  final UserProfile user;
}

final tokenStoreProvider = Provider<TokenStore>((ref) => SecureTokenStore());

/// The one authenticated HTTP client every feature API shares.
final apiClientProvider = Provider<Dio>((ref) {
  return buildApiClient(
    baseUrl: apiBaseUrl,
    tokens: ref.watch(tokenStoreProvider),
    onSessionExpired: () => ref.read(authControllerProvider.notifier).sessionExpired(),
  );
});

final authApiProvider = Provider<AuthApi>((ref) => AuthApi(ref.watch(apiClientProvider)));

final authControllerProvider =
    NotifierProvider<AuthController, AuthState>(AuthController.new);

class AuthController extends Notifier<AuthState> {
  @override
  AuthState build() {
    Future.microtask(_restore);
    return const AuthUnknown();
  }

  TokenStore get _tokens => ref.read(tokenStoreProvider);
  AuthApi get _api => ref.read(authApiProvider);

  Future<void> _restore() async {
    final tokens = await _tokens.read();
    if (tokens == null) {
      state = const AuthLoggedOut();
      return;
    }
    try {
      state = AuthLoggedIn(await _api.me());
    } on ApiException catch (e) {
      if (e.isNetwork && tokens.accessToken.isNotEmpty) {
        state = const AuthLoggedOut();
      } else {
        await _tokens.clear();
        state = const AuthLoggedOut();
      }
    }
  }

  Future<void> login(String identifier, String password) async {
    final session = await _api.login(identifier, password);
    await _tokens.save(session.tokens);
    state = AuthLoggedIn(session.user);
    ref.read(analyticsProvider).track('login');
  }

  Future<void> completeRegistration(AuthSession session) async {
    await _tokens.save(session.tokens);
    state = AuthLoggedIn(session.user);
    ref.read(analyticsProvider).track('sign_up_completed');
  }

  Future<void> refreshProfile() async {
    if (state is! AuthLoggedIn) return;
    state = AuthLoggedIn(await _api.me());
  }

  /// Replaces the signed-in user after a profile edit.
  void setUser(UserProfile user) {
    if (state is AuthLoggedIn) state = AuthLoggedIn(user);
  }

  void markEmailVerified() {
    final s = state;
    if (s is AuthLoggedIn) state = AuthLoggedIn(s.user.copyWith(emailVerified: true));
  }

  Future<void> changePassword(String currentPassword, String newPassword) async {
    await _tokens.save(await _api.changePassword(currentPassword: currentPassword, newPassword: newPassword));
  }

  Future<void> logout() async {
    // this phone stops getting the person's pushes before the session ends
    await ref.read(pushRegistrationProvider).signOut();
    try {
      await _api.logout();
    } catch (e) {
      debugPrint('logout request failed: $e');
    }
    await _tokens.clear();
    state = const AuthLoggedOut();
  }

  void sessionExpired() {
    state = const AuthLoggedOut();
  }
}
