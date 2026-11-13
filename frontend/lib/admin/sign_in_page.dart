import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/error_messages.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_card.dart';
import '../core/widgets/ps_logo.dart';
import '../core/widgets/ps_text_field.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'console_app.dart';

/// Email, password and the 6-digit code from the authenticator app, every time.
class SignInPage extends ConsumerStatefulWidget {
  const SignInPage({super.key});

  @override
  ConsumerState<SignInPage> createState() => _SignInPageState();
}

class _SignInPageState extends ConsumerState<SignInPage> {
  final _form = GlobalKey<FormState>();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _code = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    _code.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    if (!_form.currentState!.validate()) return;
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(staffSessionProvider.notifier).signIn(_email.text.trim(), _password.text, _code.text.trim());
    } catch (e) {
      _code.clear();
      if (mounted) setState(() => _error = messageFor(l10n, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final expired = ref.watch(staffSessionProvider.select((s) => s.expiredNotice));
    return Scaffold(
      backgroundColor: AppColors.canvas,
      body: Center(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(AppSpace.xxl),
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 420),
            child: PsCard(
              padding: const EdgeInsets.all(AppSpace.xxl),
              child: Form(
                key: _form,
                child: AutofillGroup(
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      Align(
                        alignment: Alignment.centerLeft,
                        child: PsLogo(onForest: false, wordmark: l10n.consoleBrand),
                      ),
                      const SizedBox(height: AppSpace.xl),
                      Semantics(header: true, child: Text(l10n.consoleSignInTitle, style: AppText.title)),
                      const SizedBox(height: AppSpace.xs),
                      Text(l10n.consoleSignInBody, style: AppText.footnote),
                      const SizedBox(height: AppSpace.xl),
                      if (expired) ...[
                        _Notice(
                          icon: Icons.schedule_rounded,
                          text: l10n.consoleSessionEnded,
                          color: AppColors.infoSoft,
                        ),
                        const SizedBox(height: AppSpace.l),
                      ],
                      if (_error != null) ...[
                        _Notice(icon: Icons.error_outline_rounded, text: _error!, color: AppColors.dangerSoft),
                        const SizedBox(height: AppSpace.l),
                      ],
                      PsTextField(
                        label: l10n.consoleEmail,
                        controller: _email,
                        keyboardType: TextInputType.emailAddress,
                        autofillHints: const [AutofillHints.username],
                        validator: (v) => (v ?? '').contains('@') ? null : l10n.consoleEmailRequired,
                      ),
                      const SizedBox(height: AppSpace.m),
                      PsTextField(
                        label: l10n.consolePassword,
                        controller: _password,
                        obscure: true,
                        showLabel: l10n.showPassword,
                        hideLabel: l10n.hidePassword,
                        autofillHints: const [AutofillHints.password],
                        validator: (v) => (v ?? '').isEmpty ? l10n.consolePasswordRequired : null,
                      ),
                      const SizedBox(height: AppSpace.m),
                      PsTextField(
                        label: l10n.consoleCode,
                        hint: l10n.consoleCodeHint,
                        controller: _code,
                        keyboardType: TextInputType.number,
                        textInputAction: TextInputAction.done,
                        autofillHints: const [AutofillHints.oneTimeCode],
                        inputFormatters: [FilteringTextInputFormatter.digitsOnly, LengthLimitingTextInputFormatter(6)],
                        validator: (v) => RegExp(r'^\d{6}$').hasMatch(v ?? '') ? null : l10n.consoleCodeRequired,
                        onSubmitted: (_) => _submit(),
                      ),
                      const SizedBox(height: AppSpace.xl),
                      PsButton(label: l10n.consoleSignIn, loading: _busy, onPressed: _busy ? null : _submit),
                      const SizedBox(height: AppSpace.l),
                      const ConsoleLanguagePicker(),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class _Notice extends StatelessWidget {
  const _Notice({required this.icon, required this.text, required this.color});
  final IconData icon;
  final String text;
  final Color color;

  @override
  Widget build(BuildContext context) => Container(
    padding: const EdgeInsets.all(AppSpace.m),
    decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(AppRadii.small)),
    child: Row(
      children: [
        Icon(icon, color: AppColors.ink, size: 20),
        const SizedBox(width: AppSpace.s),
        Expanded(child: Text(text, style: AppText.callout)),
      ],
    ),
  );
}
