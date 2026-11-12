import 'dart:convert';
import 'dart:math';

import 'package:crypto/crypto.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:local_auth/local_auth.dart';

import '../auth/auth_controller.dart';
import '../providers/prefs_store.dart';

/// Wrong PINs in a row before the app signs out and asks for the password.
const kMaxPinAttempts = 5;

/// How long the app may sit in the background before it locks again.
const kRelockAfter = Duration(seconds: 30);

class AppLockState {
  const AppLockState({
    this.loaded = false,
    this.enabled = false,
    this.biometrics = false,
    this.locked = false,
    this.failedAttempts = 0,
  });

  final bool loaded;

  /// A PIN is set; the app locks on open and after [kRelockAfter] away.
  final bool enabled;

  /// Fingerprint or face may unlock instead of the PIN.
  final bool biometrics;
  final bool locked;
  final int failedAttempts;

  AppLockState copyWith({bool? loaded, bool? enabled, bool? biometrics, bool? locked, int? failedAttempts}) =>
      AppLockState(
        loaded: loaded ?? this.loaded,
        enabled: enabled ?? this.enabled,
        biometrics: biometrics ?? this.biometrics,
        locked: locked ?? this.locked,
        failedAttempts: failedAttempts ?? this.failedAttempts,
      );
}

/// Fingerprint / face unlock, behind an interface so tests can fake it.
abstract class BiometricUnlock {
  Future<bool> available();
  Future<bool> authenticate(String reason);
}

class DeviceBiometricUnlock implements BiometricUnlock {
  final _auth = LocalAuthentication();

  @override
  Future<bool> available() async {
    if (kIsWeb) return false;
    try {
      return await _auth.isDeviceSupported() && await _auth.canCheckBiometrics;
    } catch (_) {
      return false;
    }
  }

  @override
  Future<bool> authenticate(String reason) async {
    try {
      return await _auth.authenticate(localizedReason: reason, biometricOnly: true);
    } catch (_) {
      return false;
    }
  }
}

final biometricUnlockProvider = Provider<BiometricUnlock>((ref) => DeviceBiometricUnlock());

/// The PIN is stored only as a salted hash in the phone's secure storage.
/// It protects the app on shared family phones (CF-ID-06) and confirms
/// sensitive actions: verifying payments, closing a cycle, changing where
/// you are paid, deleting the account.
class AppLockController extends Notifier<AppLockState> {
  static const _pinKey = 'app_lock_pin';
  static const _bioKey = 'app_lock_biometrics';

  DateTime? _backgroundedAt;

  PrefsStore get _store => ref.read(prefsStoreProvider);

  @override
  AppLockState build() {
    Future.microtask(_load);
    return const AppLockState();
  }

  Future<void> _load() async {
    final pin = await _store.read(_pinKey);
    final bio = await _store.read(_bioKey);
    final enabled = pin != null && pin.isNotEmpty;
    state = AppLockState(loaded: true, enabled: enabled, biometrics: enabled && bio == 'true', locked: enabled);
  }

  static String _hash(String salt, String pin) => sha256.convert(utf8.encode('$salt:$pin')).toString();

  static bool validPin(String pin) => RegExp(r'^\d{4,6}$').hasMatch(pin);

  Future<void> setPin(String pin) async {
    if (!validPin(pin)) throw ArgumentError('PIN must be 4 to 6 digits');
    final rnd = Random.secure();
    final salt = base64Url.encode(List<int>.generate(16, (_) => rnd.nextInt(256)));
    await _store.write(_pinKey, '$salt:${_hash(salt, pin)}');
    state = state.copyWith(enabled: true, locked: false, failedAttempts: 0);
  }

  Future<void> disable() async {
    await _store.write(_pinKey, '');
    await _store.write(_bioKey, 'false');
    state = state.copyWith(enabled: false, biometrics: false, locked: false, failedAttempts: 0);
  }

  Future<void> setBiometrics(bool on) async {
    await _store.write(_bioKey, '$on');
    state = state.copyWith(biometrics: on);
  }

  /// Checks a PIN. Too many wrong ones sign the person out.
  Future<bool> checkPin(String pin) async {
    final saved = await _store.read(_pinKey);
    final parts = saved?.split(':');
    final ok = parts != null && parts.length == 2 && _hash(parts[0], pin) == parts[1];
    if (ok) {
      state = state.copyWith(locked: false, failedAttempts: 0);
      return true;
    }
    final failed = state.failedAttempts + 1;
    state = state.copyWith(failedAttempts: failed);
    if (failed >= kMaxPinAttempts) {
      await disable();
      await ref.read(authControllerProvider.notifier).logout();
    }
    return false;
  }

  Future<bool> unlockWithBiometrics(String reason) async {
    if (!state.biometrics) return false;
    final ok = await ref.read(biometricUnlockProvider).authenticate(reason);
    if (ok) state = state.copyWith(locked: false, failedAttempts: 0);
    return ok;
  }

  void onBackgrounded() => _backgroundedAt = DateTime.now();

  void onResumed() {
    final away = _backgroundedAt;
    _backgroundedAt = null;
    if (state.enabled && away != null && DateTime.now().difference(away) >= kRelockAfter) {
      state = state.copyWith(locked: true);
    }
  }
}

final appLockProvider = NotifierProvider<AppLockController, AppLockState>(AppLockController.new);
