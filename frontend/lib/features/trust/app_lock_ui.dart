import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/auth/auth_controller.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/trust/app_lock.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_logo.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../l10n/gen/app_localizations.dart';

/// Covers the app with the lock screen while it is locked, and re-locks it
/// after it has been in the background for a while.
class AppLockGate extends ConsumerStatefulWidget {
  const AppLockGate({super.key, required this.child});

  final Widget child;

  @override
  ConsumerState<AppLockGate> createState() => _AppLockGateState();
}

class _AppLockGateState extends ConsumerState<AppLockGate> with WidgetsBindingObserver {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addObserver(this);
  }

  @override
  void dispose() {
    WidgetsBinding.instance.removeObserver(this);
    super.dispose();
  }

  @override
  void didChangeAppLifecycleState(AppLifecycleState state) {
    final lock = ref.read(appLockProvider.notifier);
    if (state == AppLifecycleState.paused || state == AppLifecycleState.hidden) lock.onBackgrounded();
    if (state == AppLifecycleState.resumed) lock.onResumed();
  }

  @override
  Widget build(BuildContext context) {
    final signedIn = ref.watch(authControllerProvider.select((a) => a is AuthLoggedIn));
    final lock = ref.watch(appLockProvider);
    final show = signedIn && lock.enabled && lock.locked;
    return Stack(children: [
      // the screen underneath stays out of reach of screen readers too
      ExcludeSemantics(excluding: show, child: widget.child),
      if (show) const Positioned.fill(child: _LockScreen()),
    ]);
  }
}

class _LockScreen extends ConsumerStatefulWidget {
  const _LockScreen();

  @override
  ConsumerState<_LockScreen> createState() => _LockScreenState();
}

class _LockScreenState extends ConsumerState<_LockScreen> {
  String? _error;

  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) => _tryBiometrics());
  }

  Future<void> _tryBiometrics() async {
    if (!mounted || !ref.read(appLockProvider).biometrics) return;
    await ref.read(appLockProvider.notifier).unlockWithBiometrics(AppLocalizations.of(context).appLockBioReason);
  }

  Future<void> _submit(String pin) async {
    final l10n = AppLocalizations.of(context);
    final ok = await ref.read(appLockProvider.notifier).checkPin(pin);
    if (!mounted || ok) return;
    final left = kMaxPinAttempts - ref.read(appLockProvider).failedAttempts;
    setState(() => _error = l10n.appLockWrongPin(left));
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final lock = ref.watch(appLockProvider);
    return Material(
      child: DecoratedBox(
        decoration: const BoxDecoration(gradient: AppColors.headerGradient),
        child: SafeArea(
          child: Center(
            child: SingleChildScrollView(
              padding: const EdgeInsets.all(AppSpace.screen),
              child: ConstrainedBox(
                constraints: const BoxConstraints(maxWidth: 380),
                child: Column(mainAxisSize: MainAxisSize.min, children: [
                  const PsLogo(),
                  const SizedBox(height: AppSpace.xxxl),
                  Text(l10n.appLockEnterPin, style: AppText.title.copyWith(color: AppColors.onForest)),
                  const SizedBox(height: AppSpace.xl),
                  PinPad(onForest: true, onSubmit: _submit, error: _error),
                  if (lock.biometrics) ...[
                    const SizedBox(height: AppSpace.l),
                    PsButton(
                      label: l10n.appLockUseBiometrics,
                      icon: Icons.fingerprint_rounded,
                      variant: PsButtonVariant.glass,
                      onPressed: _tryBiometrics,
                    ),
                  ],
                  const SizedBox(height: AppSpace.l),
                  TextButton(
                    onPressed: () async {
                      await ref.read(appLockProvider.notifier).disable();
                      await ref.read(authControllerProvider.notifier).logout();
                    },
                    child: Text(
                      l10n.appLockForgot,
                      textAlign: TextAlign.center,
                      style: AppText.footnote.copyWith(color: AppColors.onForestMuted),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

/// Dots for the digits typed so far and a large number pad (48 dp keys).
class PinPad extends StatefulWidget {
  const PinPad({super.key, required this.onSubmit, this.error, this.onForest = false});

  final Future<void> Function(String pin) onSubmit;
  final String? error;
  final bool onForest;

  @override
  State<PinPad> createState() => _PinPadState();
}

class _PinPadState extends State<PinPad> {
  String _pin = '';
  bool _busy = false;

  void _tap(String d) {
    if (_pin.length >= 6) return;
    HapticFeedback.selectionClick();
    setState(() => _pin += d);
  }

  Future<void> _ok() async {
    if (_pin.length < 4 || _busy) return;
    setState(() => _busy = true);
    final pin = _pin;
    await widget.onSubmit(pin);
    if (mounted) {
      setState(() {
        _pin = '';
        _busy = false;
      });
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final fg = widget.onForest ? AppColors.onForest : AppColors.ink;
    final key = widget.onForest ? AppColors.glass : AppColors.mintSoft;

    Widget button(Widget child, VoidCallback? onTap, String label) => Semantics(
          button: true,
          label: label,
          child: Material(
            color: key,
            shape: const CircleBorder(),
            child: InkWell(
              customBorder: const CircleBorder(),
              onTap: onTap,
              child: SizedBox(width: 64, height: 64, child: Center(child: child)),
            ),
          ),
        );

    return Column(mainAxisSize: MainAxisSize.min, children: [
      Semantics(
        label: l10n.appLockDigitsEntered(_pin.length),
        child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
          for (var i = 0; i < 6; i++)
            Container(
              margin: const EdgeInsets.symmetric(horizontal: 6),
              width: 14,
              height: 14,
              decoration: BoxDecoration(
                shape: BoxShape.circle,
                color: i < _pin.length ? fg : Colors.transparent,
                border: Border.all(color: i < 4 ? fg : fg.withValues(alpha: 0.4), width: 2),
              ),
            ),
        ]),
      ),
      SizedBox(
        height: 44,
        child: Center(
          child: widget.error == null
              ? Text(l10n.appLockPinHint, style: AppText.footnote.copyWith(color: widget.onForest ? AppColors.onForestMuted : AppColors.inkMuted))
              : Row(mainAxisSize: MainAxisSize.min, children: [
                  Icon(Icons.error_outline_rounded, size: 18, color: widget.onForest ? AppColors.onForest : AppColors.danger),
                  const SizedBox(width: 6),
                  Flexible(
                    child: Text(
                      widget.error!,
                      style: AppText.label.copyWith(color: widget.onForest ? AppColors.onForest : AppColors.danger),
                    ),
                  ),
                ]),
        ),
      ),
      for (final row in const [
        ['1', '2', '3'],
        ['4', '5', '6'],
        ['7', '8', '9'],
      ])
        Padding(
          padding: const EdgeInsets.only(bottom: AppSpace.m),
          child: Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
            for (final d in row) button(Text(d, style: AppText.figureSmall.copyWith(color: fg)), () => _tap(d), d),
          ]),
        ),
      Row(mainAxisAlignment: MainAxisAlignment.spaceEvenly, children: [
        button(
          Icon(Icons.backspace_outlined, color: fg),
          _pin.isEmpty ? null : () => setState(() => _pin = _pin.substring(0, _pin.length - 1)),
          l10n.appLockDelete,
        ),
        button(Text('0', style: AppText.figureSmall.copyWith(color: fg)), () => _tap('0'), '0'),
        button(
          _busy ? SizedBox(width: 22, height: 22, child: CircularProgressIndicator(strokeWidth: 2, color: fg)) : Icon(Icons.check_rounded, color: fg),
          _pin.length >= 4 ? _ok : null,
          l10n.appLockOk,
        ),
      ]),
    ]);
  }
}

/// Asks for the PIN (or fingerprint / face) before a sensitive action.
/// Returns true straight away when app lock is off.
Future<bool> confirmSensitiveAction(BuildContext context, WidgetRef ref) async {
  final lock = ref.read(appLockProvider);
  if (!lock.enabled) return true;
  final l10n = AppLocalizations.of(context);
  if (lock.biometrics &&
      await ref.read(biometricUnlockProvider).authenticate(l10n.appLockConfirmReason)) {
    return true;
  }
  if (!context.mounted) return false;
  final ok = await showPsSheet<bool>(
    context: context,
    title: l10n.appLockConfirmTitle,
    subtitle: l10n.appLockConfirmBody,
    builder: (ctx) => _ConfirmPin(onDone: (v) => Navigator.of(ctx).pop(v)),
  );
  return ok ?? false;
}

class _ConfirmPin extends ConsumerStatefulWidget {
  const _ConfirmPin({required this.onDone});

  final ValueChanged<bool> onDone;

  @override
  ConsumerState<_ConfirmPin> createState() => _ConfirmPinState();
}

class _ConfirmPinState extends ConsumerState<_ConfirmPin> {
  String? _error;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PinPad(
      error: _error,
      onSubmit: (pin) async {
        final ok = await ref.read(appLockProvider.notifier).checkPin(pin);
        if (ok) return widget.onDone(true);
        final left = kMaxPinAttempts - ref.read(appLockProvider).failedAttempts;
        if (left <= 0) return widget.onDone(false);
        setState(() => _error = l10n.appLockWrongPin(left));
      },
    );
  }
}

/// Choose a PIN, then type it again.
Future<bool> showSetPinSheet(BuildContext context, WidgetRef ref) async {
  final l10n = AppLocalizations.of(context);
  final ok = await showPsSheet<bool>(
    context: context,
    title: l10n.appLockSetTitle,
    subtitle: l10n.appLockSetBody,
    builder: (ctx) => _SetPin(onDone: (v) => Navigator.of(ctx).pop(v)),
  );
  return ok ?? false;
}

class _SetPin extends ConsumerStatefulWidget {
  const _SetPin({required this.onDone});

  final ValueChanged<bool> onDone;

  @override
  ConsumerState<_SetPin> createState() => _SetPinState();
}

class _SetPinState extends ConsumerState<_SetPin> {
  String? _first;
  String? _error;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(mainAxisSize: MainAxisSize.min, children: [
      Text(_first == null ? l10n.appLockChoosePin : l10n.appLockRepeatPin, style: AppText.headline),
      const SizedBox(height: AppSpace.m),
      PinPad(
        key: ValueKey(_first == null),
        error: _error,
        onSubmit: (pin) async {
          if (_first == null) {
            setState(() {
              _first = pin;
              _error = null;
            });
            return;
          }
          if (pin != _first) {
            setState(() {
              _first = null;
              _error = l10n.appLockMismatch;
            });
            return;
          }
          await ref.read(appLockProvider.notifier).setPin(pin);
          widget.onDone(true);
        },
      ),
    ]);
  }
}
