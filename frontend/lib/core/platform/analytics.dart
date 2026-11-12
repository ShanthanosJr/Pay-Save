import 'dart:async';

import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../providers/prefs_store.dart';
import 'platform_api.dart';
import 'crash_reporting.dart';

/// "Share anonymous usage" — on unless the person switches it off. Events
/// carry no names, numbers or amounts the server could tie to a person.
class ShareUsagePref extends Notifier<bool> {
  static const key = 'share_usage';

  @override
  bool build() {
    Future.microtask(() async {
      final saved = await ref.read(prefsStoreProvider).read(key);
      if (saved != null) state = saved == 'true';
    });
    return true;
  }

  void set(bool value) {
    state = value;
    ref.read(prefsStoreProvider).write(key, '$value');
    if (!value) ref.read(analyticsProvider).clear();
  }
}

final shareUsageProvider = NotifierProvider<ShareUsagePref, bool>(ShareUsagePref.new);

/// "Send crash reports" — on unless switched off. Reports carry the error
/// type, a scrubbed message, the stack, device model and OS, never personal data.
class CrashReportsPref extends Notifier<bool> {
  static const key = 'crash_reports';

  @override
  bool build() {
    Future.microtask(() async {
      final saved = await ref.read(prefsStoreProvider).read(key);
      if (saved != null) state = saved == 'true';
    });
    return true;
  }

  void set(bool value) {
    state = value;
    ref.read(prefsStoreProvider).write(key, '$value');
    Crash.reporter.setEnabled(value);
  }
}

final crashReportsProvider = NotifierProvider<CrashReportsPref, bool>(CrashReportsPref.new);

/// Batches product events and sends them every 30 seconds (or 20 events).
/// Never blocks or fails a screen: errors drop the batch.
class Analytics {
  Analytics(this._ref);

  final Ref _ref;
  final _queue = <Map<String, dynamic>>[];
  final sessionId = const Uuid().v4();
  Timer? _timer;
  bool _sending = false;

  /// Only names the server knows are stored (see backend `ANALYTICS_EVENTS`).
  void track(String name, [Map<String, Object> props = const {}]) {
    // the event name only (never its props) helps read a crash report
    Crash.breadcrumb('event $name');
    if (!_ref.read(shareUsageProvider)) return;
    _queue.add({'name': name, 'at': DateTime.now().toUtc().toIso8601String(), if (props.isNotEmpty) 'props': props});
    if (_queue.length >= 20) {
      flush();
    } else {
      _timer ??= Timer(const Duration(seconds: 30), flush);
    }
  }

  /// Screens are reported by route pattern (`/circles/:id/verify`), never by ids.
  void screen(String pattern) => track('screen_view', {'screen': pattern});

  void clear() {
    _queue.clear();
    _timer?.cancel();
    _timer = null;
  }

  Future<void> flush() async {
    _timer?.cancel();
    _timer = null;
    if (_sending || _queue.isEmpty) return;
    _sending = true;
    final batch = List.of(_queue.take(50));
    _queue.removeRange(0, batch.length);
    try {
      final app = await _ref.read(appInfoProvider.future);
      await _ref.read(platformApiProvider).sendEvents({
        'sessionId': sessionId,
        'platform': app.platform,
        'appVersion': app.version,
        'events': batch,
      });
    } catch (_) {
      // analytics must never get in the way
    } finally {
      _sending = false;
      if (_queue.isNotEmpty) _timer ??= Timer(const Duration(seconds: 30), flush);
    }
  }
}

final analyticsProvider = Provider<Analytics>((ref) {
  final a = Analytics(ref);
  ref.onDispose(a.clear);
  return a;
});
