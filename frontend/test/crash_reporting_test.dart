import 'dart:async';
import 'dart:ui';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter/services.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:pay_and_save/core/api/api_exception.dart';
import 'package:pay_and_save/core/platform/crash_reporting.dart';

class RecordingReporter implements CrashReporter {
  final records = <({String error, bool fatal, String? reason})>[];
  final crumbs = <String>[];
  @override
  void record(Object error, StackTrace? stack, {required bool fatal, String? reason}) =>
      records.add((error: ScrubbedError(error).toString(), fatal: fatal, reason: reason));
  @override
  void breadcrumb(String message) => crumbs.add(scrubText(message));
  @override
  void setKey(String key, Object value) {}
  @override
  Future<void> setEnabled(bool enabled) async {}
  @override
  void testNativeCrash() {}
}

DioException dio(int? status, {DioExceptionType type = DioExceptionType.badResponse, Object? data}) {
  final req = RequestOptions(path: '/circles/5f0a1b2c-1111-4222-8333-444455556666/contributions', method: 'POST',
      data: {'nic': '199012300123'});
  return DioException(
    requestOptions: req,
    type: type,
    response: status == null ? null : Response(requestOptions: req, statusCode: status, data: data),
  );
}

void main() {
  late RecordingReporter rec;
  setUp(() => Crash.reporter = rec = RecordingReporter());
  tearDown(() => Crash.reporter = const NoopCrashReporter());

  group('scrubbing', () {
    test('removes every kind of personal or secret value', () {
      const raw = 'NIC 199012300123 old 901230012V phone +94 77 123 4567 email amaya@example.lk '
          'OTP 482913 account 0071-2345-6789 token eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.abc '
          'Authorization: Bearer abc.def password=Secret1 id 5f0a1b2c-1111-4222-8333-444455556666 '
          'url /x?phone=0771234567 body {"receiptReference":"BOC-77812","accountNumber":"007123456789"}';
      final s = scrubText(raw);
      for (final leak in [
        '199012300123', '901230012V', '123 4567', 'amaya@', '482913', '2345', 'eyJ', 'Secret1', 'abc.def',
        '5f0a1b2c', 'phone=', 'BOC-77812', '007123456789', 'receiptReference',
      ]) {
        expect(s, isNot(contains(leak)), reason: leak);
      }
      expect(s, contains('<email>'));
      expect(s, contains('<number>'));
    });

    test('keeps what helps a developer: error kind, short words, small numbers', () {
      expect(scrubText('RangeError (index): Invalid value: Not in inclusive range 0..2: 3'),
          'RangeError (index): Invalid value: Not in inclusive range 0..2: 3');
      expect(scrubText('x' * 400).length, lessThanOrEqualTo(301));
    });

    test('API errors carry code, status, method and route pattern only', () {
      final api = ScrubbedError(ApiException(code: 'CYCLE_CLOSED', statusCode: 409, message: 'Amaya Perera owes 5000'));
      expect(api.toString(), 'ApiException: code=CYCLE_CLOSED status=409');
      final d = ScrubbedError(dio(500, data: {'message': 'NIC 199012300123'}));
      expect(d.toString(), 'DioException: badResponse status=500 POST /circles/:id/contributions');
      final p = ScrubbedError(PlatformException(code: 'read_error', message: 'key ps_access_token value eyJhbG…'));
      expect(p.toString(), 'PlatformException: code=read_error');
    });
  });

  group('what counts as a bug', () {
    test('offline, refusals (4xx) and timeouts are expected; server errors and our own bugs are not', () {
      expect(isExpected(ApiException(code: 'NETWORK')), isTrue);
      expect(isExpected(ApiException(code: 'ALREADY_RECORDED', statusCode: 409)), isTrue);
      expect(isExpected(ApiException(code: 'UNAUTHORIZED', statusCode: 401)), isTrue);
      expect(isExpected(dio(null, type: DioExceptionType.connectionError)), isTrue);
      expect(isExpected(dio(null, type: DioExceptionType.receiveTimeout)), isTrue);
      expect(isExpected(dio(422)), isTrue);
      expect(isExpected(TimeoutException('slow')), isTrue);

      expect(isExpected(dio(500)), isFalse);
      expect(isExpected(ApiException(code: 'UNKNOWN', statusCode: 503)), isFalse);
      expect(isExpected(StateError('bad state')), isFalse);
      expect(isExpected(const FormatException('bad json')), isFalse);
    });

    test('non-fatals skip expected conditions', () {
      Crash.nonFatal(ApiException(code: 'NETWORK'), null, reason: 'outbox_sync_failed');
      Crash.nonFatal(ApiException(code: 'CYCLE_CLOSED', statusCode: 409), null, reason: 'outbox_sync_failed');
      Crash.nonFatal(ApiException(code: 'UNKNOWN', statusCode: 500), null, reason: 'outbox_sync_failed');
      expect(rec.records, [
        (error: 'ApiException: code=UNKNOWN status=500', fatal: false, reason: 'outbox_sync_failed'),
      ]);
    });

    test('a response our code cannot read, and a broken ledger, are always reported', () {
      final e = ApiException.from(TypeError());
      expect(e.code, 'UNKNOWN');
      ApiException.from(dio(409, data: {'code': 'LEDGER_INTEGRITY', 'message': 'x'}));
      ApiException.from(dio(409, data: {'code': 'CYCLE_CLOSED', 'message': 'x'}));
      expect(rec.records.map((r) => r.reason), ['api_client_error', 'ledger_integrity']);
    });
  });

  group('global handlers', () {
    late FlutterExceptionHandler? savedFlutter;
    late ErrorCallback? savedPlatform;
    setUp(() {
      savedFlutter = FlutterError.onError;
      savedPlatform = PlatformDispatcher.instance.onError;
      FlutterError.onError = (_) {};
      installCrashHandlers();
    });
    tearDown(() {
      FlutterError.onError = savedFlutter;
      PlatformDispatcher.instance.onError = savedPlatform;
    });

    test('framework errors are fatal reports; silent ones are skipped', () {
      FlutterError.onError!(FlutterErrorDetails(exception: StateError('layout broke'), stack: StackTrace.current));
      FlutterError.onError!(FlutterErrorDetails(exception: StateError('quiet'), silent: true));
      expect(rec.records.single, (error: 'StateError: Bad state: layout broke', fatal: true, reason: 'flutter_framework'));
    });

    test('uncaught async errors are fatal reports unless they are just offline', () {
      expect(PlatformDispatcher.instance.onError!(StateError('boom'), StackTrace.current), isTrue);
      expect(PlatformDispatcher.instance.onError!(ApiException(code: 'NETWORK'), StackTrace.current), isTrue);
      expect(rec.records.single.reason, 'uncaught_async');
    });
  });

  test('the diagnostics test report arrives scrubbed', () {
    sendTestNonFatal();
    final r = rec.records.single;
    expect(r.reason, 'diagnostics_test');
    expect(r.error, isNot(contains('199012300123')));
    expect(r.error, isNot(contains('+94771234567')));
    expect(r.error, isNot(contains('test@example.com')));
  });

  test('route templates hide ids', () {
    expect(routeTemplate('/circles/5f0a1b2c-1111-4222-8333-444455556666/cycles/3/close?x=1'),
        '/circles/:id/cycles/:id/close');
  });
}
