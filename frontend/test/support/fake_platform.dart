import 'dart:async';

import 'package:dio/dio.dart';
import 'package:pay_and_save/core/platform/platform_api.dart';
import 'package:pay_and_save/core/platform/push.dart';

/// In-memory remote config, support desk and analytics sink.
class FakePlatformApi extends PlatformApi {
  FakePlatformApi({this.remote = const RemoteConfig()}) : super(Dio());

  RemoteConfig remote;
  final calls = <String>[];
  final ticketLog = <SupportTicket>[];
  final eventBatches = <Map<String, dynamic>>[];
  final devices = <String>[];

  @override
  Future<RemoteConfig> config(AppInfo app) async => remote;

  @override
  Future<Map<String, bool>> flags() async => remote.flags;

  @override
  Future<void> registerDevice(String token, AppInfo app) async {
    calls.add('register:$token');
    devices.add(token);
  }

  @override
  Future<void> unregisterDevice(String token) async {
    calls.add('unregister:$token');
    devices.remove(token);
  }

  @override
  Future<SupportTicket> createTicket({
    required SupportCategory category,
    required String message,
    required AppInfo app,
  }) async {
    final t = SupportTicket(
      reference: 'SR-${1001 + ticketLog.length}',
      category: category,
      message: message,
      status: 'open',
      createdAt: DateTime(2026, 11, 12),
    );
    ticketLog.insert(0, t);
    calls.add('ticket:${supportCategoryWire(category)}');
    return t;
  }

  @override
  Future<List<SupportTicket>> tickets() async => List.of(ticketLog);

  @override
  Future<void> sendEvents(Map<String, dynamic> batch) async => eventBatches.add(batch);
}

/// A phone with push: hands out a token and lets tests "tap" a notification.
class FakePushClient implements PushClient {
  final _opened = StreamController<PushTap>.broadcast();
  final _foreground = StreamController<PushTap>.broadcast();
  bool deleted = false;

  void tap(Map<String, String> data) => _opened.add(PushTap(data));

  @override
  bool get available => true;
  @override
  Future<String?> token() async => 'fake-fcm-token-0001';
  @override
  Stream<String> get tokenRefreshes => const Stream.empty();
  @override
  Stream<PushTap> get foreground => _foreground.stream;
  @override
  Stream<PushTap> get opened => _opened.stream;
  @override
  Future<PushTap?> initialTap() async => null;
  @override
  Future<void> deleteToken() async => deleted = true;
}
