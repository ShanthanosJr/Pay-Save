import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import 'admin/console_app.dart';

/// Staff console entrypoint (web):
///   flutter run -d chrome -t lib/main_admin.dart --dart-define=API_BASE_URL=http://localhost:3000
///   flutter build web -t lib/main_admin.dart --dart-define=API_BASE_URL=https://api.example.com -o build/console
/// None of this code is reachable from lib/main.dart, so it never ships in the phone app.
void main() {
  runApp(const ProviderScope(child: ConsoleApp()));
}
