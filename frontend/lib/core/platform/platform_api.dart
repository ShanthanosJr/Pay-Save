import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:package_info_plus/package_info_plus.dart';

import '../api/api_exception.dart';
import '../auth/auth_controller.dart';

/// Which store build this is and its version, sent with config, events and tickets.
class AppInfo {
  const AppInfo({required this.platform, required this.version});

  /// 'android' | 'ios' | 'web'
  final String platform;
  final String version;

  static Future<AppInfo> load() async {
    final platform = kIsWeb
        ? 'web'
        : defaultTargetPlatform == TargetPlatform.iOS
            ? 'ios'
            : 'android';
    try {
      final info = await PackageInfo.fromPlatform();
      return AppInfo(platform: platform, version: info.version);
    } catch (_) {
      return AppInfo(platform: platform, version: '0.0.0');
    }
  }
}

final appInfoProvider = FutureProvider<AppInfo>((ref) => AppInfo.load());

class StatusBanner {
  const StatusBanner({required this.warning, required this.text});

  final bool warning;

  /// en / si / ta; falls back to English.
  final Map<String, String> text;

  String forLanguage(String code) => text[code] ?? text['en'] ?? '';
}

/// Read on every start: force update, notices, support contacts, flags.
class RemoteConfig {
  const RemoteConfig({
    this.updateRequired = false,
    this.updateAvailable = false,
    this.storeUrl,
    this.statusBanner,
    this.supportEmail,
    this.supportWhatsapp,
    this.flags = const {},
  });

  final bool updateRequired;
  final bool updateAvailable;
  final String? storeUrl;
  final StatusBanner? statusBanner;
  final String? supportEmail;

  /// International number without "+", for wa.me links.
  final String? supportWhatsapp;
  final Map<String, bool> flags;

  factory RemoteConfig.fromJson(Map<String, dynamic> j) {
    final banner = j['statusBanner'] as Map<String, dynamic>?;
    final support = j['support'] as Map<String, dynamic>? ?? const {};
    return RemoteConfig(
      updateRequired: j['updateRequired'] as bool? ?? false,
      updateAvailable: j['updateAvailable'] as bool? ?? false,
      storeUrl: j['storeUrl'] as String?,
      statusBanner: banner == null
          ? null
          : StatusBanner(
              warning: banner['level'] == 'warning',
              text: {
                for (final l in const ['en', 'si', 'ta'])
                  if (banner[l] is String && (banner[l] as String).isNotEmpty) l: banner[l] as String,
              },
            ),
      supportEmail: support['email'] as String?,
      supportWhatsapp: support['whatsapp'] as String?,
      flags: {for (final e in (j['flags'] as Map? ?? const {}).entries) e.key as String: e.value == true},
    );
  }
}

enum SupportCategory { payment, circle, account, safety, appProblem, other }

String supportCategoryWire(SupportCategory c) => c == SupportCategory.appProblem ? 'app_problem' : c.name;

class SupportTicket {
  const SupportTicket({
    required this.reference,
    required this.category,
    required this.message,
    required this.status,
    required this.createdAt,
    this.reply,
  });

  final String reference;
  final SupportCategory category;
  final String message;

  /// open | answered | closed
  final String status;
  final String? reply;
  final DateTime createdAt;

  factory SupportTicket.fromJson(Map<String, dynamic> j) => SupportTicket(
        reference: j['reference'] as String,
        category: SupportCategory.values.firstWhere(
          (c) => supportCategoryWire(c) == j['category'],
          orElse: () => SupportCategory.other,
        ),
        message: j['message'] as String,
        status: j['status'] as String? ?? 'open',
        reply: j['reply'] as String?,
        createdAt: DateTime.parse(j['createdAt'] as String).toLocal(),
      );
}

/// Remote config, feature flags, push devices, support and analytics.
class PlatformApi {
  PlatformApi(this._dio);

  final Dio _dio;

  Future<T> _call<T>(Future<T> Function() fn) async {
    try {
      return await fn();
    } catch (e) {
      throw ApiException.from(e);
    }
  }

  Future<RemoteConfig> config(AppInfo app) => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>(
          '/app/config',
          queryParameters: {'platform': app.platform, 'version': app.version},
        );
        return RemoteConfig.fromJson(r.data!);
      });

  Future<Map<String, bool>> flags() => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>('/app/flags');
        return {for (final e in (r.data!['flags'] as Map).entries) e.key as String: e.value == true};
      });

  Future<void> registerDevice(String token, AppInfo app) => _call(() async {
        await _dio.put<void>('/devices/${Uri.encodeComponent(token)}',
            data: {'platform': app.platform, 'appVersion': app.version});
      });

  Future<void> unregisterDevice(String token) => _call(() async {
        await _dio.delete<void>('/devices/${Uri.encodeComponent(token)}');
      });

  Future<SupportTicket> createTicket({
    required SupportCategory category,
    required String message,
    required AppInfo app,
  }) =>
      _call(() async {
        final r = await _dio.post<Map<String, dynamic>>('/support/tickets', data: {
          'category': supportCategoryWire(category),
          'message': message,
          'platform': app.platform,
          'appVersion': app.version,
        });
        return SupportTicket.fromJson(r.data!);
      });

  Future<List<SupportTicket>> tickets() => _call(() async {
        final r = await _dio.get<Map<String, dynamic>>('/support/tickets');
        return [for (final t in r.data!['tickets'] as List) SupportTicket.fromJson(t as Map<String, dynamic>)];
      });

  Future<void> sendEvents(Map<String, dynamic> batch) => _call(() async {
        await _dio.post<void>('/events', data: batch);
      });
}

final platformApiProvider = Provider<PlatformApi>((ref) => PlatformApi(ref.watch(apiClientProvider)));

/// Null when the server cannot be reached: the app keeps working offline.
final remoteConfigProvider = FutureProvider<RemoteConfig?>((ref) async {
  try {
    final app = await ref.watch(appInfoProvider.future);
    return await ref.watch(platformApiProvider).config(app);
  } catch (_) {
    return null;
  }
});

/// Feature flags for the signed-in person (gradual rollouts included).
final featureFlagsProvider = FutureProvider<Map<String, bool>>((ref) async {
  final auth = ref.watch(authControllerProvider);
  if (auth is! AuthLoggedIn) return (await ref.watch(remoteConfigProvider.future))?.flags ?? const {};
  try {
    return await ref.watch(platformApiProvider).flags();
  } catch (_) {
    return (await ref.watch(remoteConfigProvider.future))?.flags ?? const {};
  }
});

/// `true` only when the flag is known and on; unknown flags are off.
bool featureOn(WidgetRef ref, String key) => ref.watch(featureFlagsProvider).value?[key] ?? false;

final supportTicketsProvider = FutureProvider.autoDispose<List<SupportTicket>>(
  (ref) => ref.watch(platformApiProvider).tickets(),
);
