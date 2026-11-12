import 'dart:async';

import 'package:firebase_core/firebase_core.dart';
import 'package:flutter/foundation.dart';

import 'push.dart' show firebaseOptions;

/// Starts Firebase if this build is configured for it. Never throws and
/// never waits more than a few seconds: the app must open without it.
///
/// Android: the Google Services plugin turns android/app/google-services.json
/// into resources, so Firebase is already running natively, which also catches
/// crashes before Flutter starts. Other builds use the FIREBASE_* --dart-defines.
Future<bool> initFirebase() async {
  if (kIsWeb) return false;
  Future<bool> attempt(FirebaseOptions? options) async {
    await Firebase.initializeApp(options: options).timeout(const Duration(seconds: 4));
    return true;
  }

  if (defaultTargetPlatform == TargetPlatform.android) {
    try {
      return await attempt(null);
    } catch (_) {
      // no native resources in this build; try the dart-defines below
    }
  }
  final options = firebaseOptions();
  if (options == null) return false;
  try {
    return await attempt(options);
  } catch (e) {
    debugPrint('Firebase disabled: $e');
    return false;
  }
}
