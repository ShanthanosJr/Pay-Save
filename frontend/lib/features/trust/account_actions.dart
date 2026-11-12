import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/error_messages.dart';
import '../../core/auth/auth_controller.dart';
import '../../core/statements/file_sharer.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/trust/app_lock.dart';
import '../../core/trust/trust_api.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../core/widgets/ps_text_field.dart';
import '../../l10n/gen/app_localizations.dart';
import 'app_lock_ui.dart';

/// A copy of everything Pay&Save holds about me (PDPA), as a JSON file.
Future<void> exportMyData(BuildContext context, WidgetRef ref) async {
  final l10n = AppLocalizations.of(context);
  final messenger = ScaffoldMessenger.of(context);
  try {
    final json = await ref.read(trustApiProvider).exportMyData();
    await ref.read(fileSharerProvider)(
      utf8.encode(json),
      name: 'pay-and-save-my-data.json',
      mimeType: 'application/json',
    );
  } catch (e) {
    messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
  }
}

/// Deleting needs the password, and app lock if it is on. Circle records
/// stay, under "Deleted member", because other members rely on them.
Future<void> showDeleteAccountSheet(BuildContext context, WidgetRef ref) {
  final l10n = AppLocalizations.of(context);
  return showPsSheet<void>(
    context: context,
    title: l10n.deleteAccountTitle,
    subtitle: l10n.deleteAccountBody,
    builder: (ctx) => const _DeleteForm(),
  );
}

class _DeleteForm extends ConsumerStatefulWidget {
  const _DeleteForm();

  @override
  ConsumerState<_DeleteForm> createState() => _DeleteFormState();
}

class _DeleteFormState extends ConsumerState<_DeleteForm> {
  final _password = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _password.dispose();
    super.dispose();
  }

  Future<void> _delete() async {
    final l10n = AppLocalizations.of(context);
    final nav = Navigator.of(context);
    if (!await confirmSensitiveAction(context, ref)) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(trustApiProvider).deleteAccount(_password.text);
      await ref.read(appLockProvider.notifier).disable();
      nav.pop();
      await ref.read(authControllerProvider.notifier).logout();
    } catch (e) {
      if (mounted) {
        setState(() {
          _busy = false;
          _error = messageFor(l10n, e);
        });
      }
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final line in [l10n.deleteAccountWhatGoes, l10n.deleteAccountWhatStays, l10n.deleteAccountCircles])
        Padding(
          padding: const EdgeInsets.only(bottom: AppSpace.s),
          child: Text('• $line', style: AppText.footnote.copyWith(color: AppColors.ink)),
        ),
      const SizedBox(height: AppSpace.m),
      PsTextField(
        label: l10n.passwordLabel,
        controller: _password,
        obscure: true,
        textInputAction: TextInputAction.done,
        autofillHints: const [AutofillHints.password],
        showLabel: l10n.showPassword,
        hideLabel: l10n.hidePassword,
        onSubmitted: (_) => _delete(),
      ),
      if (_error != null) ...[
        const SizedBox(height: AppSpace.s),
        Text(_error!, style: AppText.label.copyWith(color: AppColors.danger)),
      ],
      const SizedBox(height: AppSpace.l),
      ValueListenableBuilder(
        valueListenable: _password,
        builder: (_, v, _) => PsButton(
          label: l10n.deleteAccountConfirm,
          icon: Icons.delete_forever_rounded,
          variant: PsButtonVariant.danger,
          loading: _busy,
          onPressed: v.text.isEmpty || _busy ? null : _delete,
        ),
      ),
    ]);
  }
}
