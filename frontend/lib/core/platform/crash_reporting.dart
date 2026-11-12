import 'dart:async';

import 'package:dio/dio.dart';
import 'package:firebase_crashlytics/firebase_crashlytics.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';

import '../api/api_exception.dart';

/// Which build this is; dev and production report to different Firebase apps
/// and carry this as a key too, so their reports never mix.
const appEnvironment = String.fromEnvironment('APP_ENV', defaultValue: 'development');

/// Debug builds do not report unless this is set (to test the pipeline).
const _reportInDebug = bool.fromEnvironment('CRASHLYTICS_IN_DEBUG');

/// An error stripped down to its type and a scrubbed message. This is the
/// only thing that leaves the phone: never the original object, whose
/// toString() may hold a NIC, phone, receipt or a whole API payload.
class ScrubbedError implements Exception {
  ScrubbedError(Object error)
      : type = error.runtimeType.toString(),
        message = scrubText(_describe(error));

  final String type;
  final String message;

  static String _describe(Object e) => switch (e) {
        // our own errors: code and status only, never the server message
        ApiException(:final code, :final statusCode) => 'code=$code status=${statusCode ?? '-'}',
        DioException(:final type, :final response, :final requestOptions) =>
          '${type.name} status=${response?.statusCode ?? '-'} ${requestOptions.method} ${routeTemplate(requestOptions.path)}',
        PlatformException(:final code) => 'code=$code',
        _ => e.toString(),
      };

  @override
  String toString() => message.isEmpty ? type : '$type: $message';
}

final _email = RegExp(r'[\w.+-]+@[\w-]+(\.[\w-]+)+');
final _bearerValue = RegExp(r'bearer\s+\S+', caseSensitive: false);
final _bearer = RegExp(r'(token|authorization|password|otp|pin|nic)\s*[:=]?\s*\S+', caseSensitive: false);
final _jwt = RegExp(r'eyJ[\w-]+\.[\w-]+\.[\w-]*');
final _uuid = RegExp(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}');
final _longToken = RegExp(r'[A-Za-z0-9_\-+=]{24,}');
// 6+ digits, with spaces or dashes: phones, NICs (and 9 digits + V), accounts, OTPs, amounts
final _digits = RegExp(r'\+?\d(?:[\d\s-]{4,}\d)[vVxX]?');
final _query = RegExp(r'\?[^\s]*');
final _json = RegExp(r'\{.*\}|\[.*\]', dotAll: true);

/// Removes anything that could identify a person or carry money details.
/// Order matters: whole payloads first, then tokens, then numbers.
String scrubText(String input) {
  var s = input.replaceAll(_json, '{…}');
  s = s.replaceAll(_email, '<email>');
  s = s.replaceAll(_jwt, '<token>');
  s = s.replaceAll(_bearerValue, '<secret>');
  s = s.replaceAll(_bearer, '<secret>');
  s = s.replaceAll(_uuid, '<id>');
  s = s.replaceAll(_query, '?…');
  s = s.replaceAll(_longToken, '<token>');
  s = s.replaceAll(_digits, '<number>');
  return s.length > 300 ? '${s.substring(0, 300)}…' : s;
}

/// `/circles/5f0…/contributions/9a1…/verify` → `/circles/:id/contributions/:id/verify`.
String routeTemplate(String path) => path
    .split('?')
    .first
    .split('/')
    .map((p) => _uuid.hasMatch(p) || RegExp(r'^\d+$').hasMatch(p) || p.length > 40 ? ':id' : p)
    .join('/');

/// dart:io is not available on the web build, so transport errors are
/// recognised by name.
bool _isTransport(Object? e) =>
    e != null && const {'SocketException', 'HttpException', 'HandshakeException'}.contains(e.runtimeType.toString());

/// Expected conditions are not bugs: no signal, the server saying no (4xx),
/// a session that expired, the person cancelling.
bool isExpected(Object error) {
  if (error is ApiException) {
    if (error.isNetwork) return true;
    final s = error.statusCode;
    if (s != null && s >= 400 && s < 500) return true;
    return error.code == 'UNAUTHORIZED' || error.code == 'NOT_READY';
  }
  if (error is DioException) {
    if (error.type != DioExceptionType.badResponse && error.type != DioExceptionType.unknown) return true;
    final s = error.response?.statusCode;
    if (s != null && s < 500) return true;
    if (_isTransport(error.error)) return true;
  }
  return error is TimeoutException || _isTransport(error);
}

/// Crash and error reporting. Every call is fire-and-forget: reporting must
/// never delay startup or a payment, and its own failures are swallowed.
abstract class CrashReporter {
  void record(Object error, StackTrace? stack, {required bool fatal, String? reason});
  void breadcrumb(String message);
  void setKey(String key, Object value);
  Future<void> setEnabled(bool enabled);

  /// Diagnostics only: crashes the native layer to prove native reporting.
  void testNativeCrash();
}

class NoopCrashReporter implements CrashReporter {
  const NoopCrashReporter();
  @override
  void record(Object error, StackTrace? stack, {required bool fatal, String? reason}) {}
  @override
  void breadcrumb(String message) {}
  @override
  void setKey(String key, Object value) {}
  @override
  Future<void> setEnabled(bool enabled) async {}
  @override
  void testNativeCrash() {}
}

class FirebaseCrashReporter implements CrashReporter {
  FirebaseCrashReporter(this._c);

  final FirebaseCrashlytics _c;

  /// Starts with collection on in release builds; the person can switch it off.
  static Future<CrashReporter> create({required bool enabledByPerson}) async {
    final c = FirebaseCrashlytics.instance;
    final r = FirebaseCrashReporter(c);
    await r.setEnabled(enabledByPerson);
    // who the person is is never sent: no user id, email or phone
    await c.setCustomKey('environment', appEnvironment);
    return r;
  }

  void _safe(Future<void> Function() f) {
    unawaited(f().catchError((Object _) {}));
  }

  @override
  void record(Object error, StackTrace? stack, {required bool fatal, String? reason}) {
    _safe(() => _c.recordError(
          ScrubbedError(error),
          stack,
          reason: reason == null ? null : scrubText(reason),
          fatal: fatal,
          printDetails: false,
        ));
  }

  @override
  void breadcrumb(String message) => _safe(() => _c.log(scrubText(message)));

  @override
  void setKey(String key, Object value) =>
      _safe(() => _c.setCustomKey(key, value is String ? scrubText(value) : value));

  @override
  void testNativeCrash() => _c.crash();

  @override
  Future<void> setEnabled(bool enabled) async {
    try {
      await _c.setCrashlyticsCollectionEnabled(enabled && (!kDebugMode || _reportInDebug));
    } catch (_) {}
  }
}

/// The app-wide reporter. Set once in main(); tests replace it.
class Crash {
  Crash._();

  static CrashReporter reporter = const NoopCrashReporter();

  /// A failure that matters but did not crash the app (sync refused for an
  /// unexpected reason, a server error, a response we could not read).
  static void nonFatal(Object error, StackTrace? stack, {required String reason}) {
    if (isExpected(error)) return;
    reporter.record(error, stack, fatal: false, reason: reason);
  }

  static void breadcrumb(String message) => reporter.breadcrumb(message);
}

/// Routes uncaught Flutter, async and isolate errors to [Crash.reporter].
void installCrashHandlers() {
  final previous = FlutterError.onError;
  FlutterError.onError = (details) {
    previous?.call(details); // keeps the red screen and console output in debug
    if (details.silent) return;
    Crash.reporter.record(details.exception, details.stack, fatal: true, reason: 'flutter_framework');
  };
  PlatformDispatcher.instance.onError = (error, stack) {
    if (isExpected(error)) return true; // e.g. a request that failed offline and was not awaited
    Crash.reporter.record(error, stack, fatal: true, reason: 'uncaught_async');
    return true;
  };
}

/// Staging builds only (`--dart-define=DIAGNOSTICS_TOOLS=true`): buttons in
/// Settings that send controlled test reports.
const diagnosticsTools = bool.fromEnvironment('DIAGNOSTICS_TOOLS');

/// A non-fatal whose message holds fake personal data, so the dashboard
/// shows the scrubbing works: it must arrive as `<number>` and `<email>`.
void sendTestNonFatal() => Crash.reporter.record(
      StateError('diagnostics test: NIC 199012300123, phone +94771234567, test@example.com'),
      StackTrace.current,
      fatal: false,
      reason: 'diagnostics_test',
    );

/// An uncaught asynchronous error, as a real bug would throw.
void throwTestDartCrash() {
  Future<void>(() => throw StateError('diagnostics test: uncaught async error'));
}
