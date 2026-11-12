import 'package:dio/dio.dart';
import '../platform/crash_reporting.dart';

/// Server error in the shape `{ statusCode, code, message }`, or a transport failure.
class ApiException implements Exception {
  ApiException({required this.code, this.statusCode, this.message});

  final String code;
  final int? statusCode;
  final String? message;

  bool get isNetwork => code == 'NETWORK';

  factory ApiException.from(Object error) {
    if (error is ApiException) return error;
    if (error is! DioException) {
      // not a transport or server error: our code could not read a response
      Crash.nonFatal(error, StackTrace.current, reason: 'api_client_error');
      return ApiException(code: 'UNKNOWN');
    }
    final data = error.response?.data;
    if (data is Map && data['code'] is String) {
      if (data['code'] == 'LEDGER_INTEGRITY') {
        // a broken hash chain is never "expected": always worth a report
        Crash.reporter.record(StateError('ledger integrity check failed'), StackTrace.current,
            fatal: false, reason: 'ledger_integrity');
      }
      return ApiException(
        code: data['code'] as String,
        statusCode: error.response?.statusCode,
        message: data['message']?.toString(),
      );
    }
    final status = error.response?.statusCode;
    if (status != null) {
      return ApiException(code: _codeForStatus(status), statusCode: status);
    }
    return ApiException(code: 'NETWORK');
  }

  static String _codeForStatus(int status) => switch (status) {
        401 => 'UNAUTHORIZED',
        409 => 'CONFLICT',
        429 => 'TOO_MANY_REQUESTS',
        _ => 'UNKNOWN',
      };

  @override
  String toString() => 'ApiException($code, $statusCode)';
}
