import 'package:flutter/material.dart';
import 'package:intl/intl.dart';

import '../core/api/error_messages.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_card.dart';
import '../core/widgets/ps_skeleton.dart';
import '../core/widgets/ps_text_field.dart';
import '../l10n/gen/app_localizations.dart';

String consoleDate(AppLocalizations l10n, DateTime d) => DateFormat.yMMMd(l10n.localeName).add_jm().format(d);

String consoleDay(AppLocalizations l10n, DateTime d) => DateFormat.yMMMd(l10n.localeName).format(d);

/// A page of the console: title, optional actions, and content in a centred column.
class ConsolePage extends StatelessWidget {
  const ConsolePage({super.key, required this.title, this.subtitle, this.actions = const [], required this.children});

  final String title;
  final String? subtitle;
  final List<Widget> actions;
  final List<Widget> children;

  @override
  Widget build(BuildContext context) {
    return ListView(
      padding: const EdgeInsets.all(AppSpace.xxl),
      children: [
        Center(
          child: ConstrainedBox(
            constraints: const BoxConstraints(maxWidth: 960),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Row(
                  crossAxisAlignment: CrossAxisAlignment.start,
                  children: [
                    Expanded(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          Semantics(header: true, child: Text(title, style: AppText.title)),
                          if (subtitle != null) ...[
                            const SizedBox(height: AppSpace.xs),
                            Text(subtitle!, style: AppText.footnote),
                          ],
                        ],
                      ),
                    ),
                    ...actions,
                  ],
                ),
                const SizedBox(height: AppSpace.xl),
                ...children,
              ],
            ),
          ),
        ),
      ],
    );
  }
}

/// Loading, error with retry, empty, or the content.
class ConsoleAsync<T> extends StatelessWidget {
  const ConsoleAsync({
    super.key,
    required this.value,
    required this.onRetry,
    required this.builder,
    this.isEmpty,
    this.empty,
  });

  final AsyncSnapshot<T> value;
  final VoidCallback onRetry;
  final Widget Function(T data) builder;
  final bool Function(T data)? isEmpty;
  final String? empty;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    if (value.hasError) {
      return PsCard(
        color: AppColors.dangerSoft,
        child: Row(
          children: [
            const Icon(Icons.error_outline_rounded, color: AppColors.danger),
            const SizedBox(width: AppSpace.m),
            Expanded(child: Text(messageFor(l10n, value.error!), style: AppText.callout)),
            PsButton(
              label: l10n.retryLabel,
              variant: PsButtonVariant.secondary,
              compact: true,
              expand: false,
              onPressed: onRetry,
            ),
          ],
        ),
      );
    }
    if (!value.hasData) return const PsSkeletonRows(count: 4, leading: PsSkeletonLeading.badge);
    final data = value.data as T;
    if (isEmpty != null && isEmpty!(data) && empty != null) {
      return PsCard(
        child: Row(
          children: [
            const Icon(Icons.check_circle_outline_rounded, color: AppColors.success),
            const SizedBox(width: AppSpace.m),
            Expanded(child: Text(empty!, style: AppText.callout)),
          ],
        ),
      );
    }
    return builder(data);
  }
}

/// Label on the left, value on the right; wraps on narrow screens.
class ConsoleField extends StatelessWidget {
  const ConsoleField({super.key, required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.symmetric(vertical: AppSpace.xs),
      child: Wrap(
        spacing: AppSpace.m,
        runSpacing: 2,
        children: [
          SizedBox(width: 180, child: Text(label, style: AppText.footnote)),
          SelectableText(value, style: AppText.bodyStrong),
        ],
      ),
    );
  }
}

/// Asks for the reason every staff change needs; it goes to the audit log.
/// Returns null when cancelled.
Future<String?> askReason(
  BuildContext context, {
  required String title,
  required String action,
  String? body,
  bool danger = false,
}) {
  final l10n = AppLocalizations.of(context);
  final controller = TextEditingController();
  final formKey = GlobalKey<FormState>();
  return showDialog<String>(
    context: context,
    builder: (ctx) => AlertDialog(
      title: Text(title, style: AppText.section),
      content: SizedBox(
        width: 460,
        child: Form(
          key: formKey,
          child: Column(
            mainAxisSize: MainAxisSize.min,
            crossAxisAlignment: CrossAxisAlignment.start,
            children: [
              if (body != null) ...[Text(body, style: AppText.body), const SizedBox(height: AppSpace.l)],
              PsTextField(
                label: l10n.consoleReasonLabel,
                hint: l10n.consoleReasonHint,
                controller: controller,
                maxLines: 3,
                maxLength: 500,
                textInputAction: TextInputAction.newline,
                validator: (v) => (v ?? '').trim().length < 3 ? l10n.consoleReasonRequired : null,
              ),
            ],
          ),
        ),
      ),
      actions: [
        PsButton(
          label: l10n.cancelLabel,
          variant: PsButtonVariant.secondary,
          expand: false,
          onPressed: () => Navigator.of(ctx).pop(),
        ),
        PsButton(
          label: action,
          variant: danger ? PsButtonVariant.danger : PsButtonVariant.primary,
          expand: false,
          onPressed: () {
            if (formKey.currentState!.validate()) Navigator.of(ctx).pop(controller.text.trim());
          },
        ),
      ],
    ),
  );
}

void consoleToast(BuildContext context, String text) =>
    ScaffoldMessenger.of(context).showSnackBar(SnackBar(content: Text(text)));
