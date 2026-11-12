import 'package:flutter/material.dart';
import '../../core/platform/analytics.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/error_messages.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/trust/trust_api.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../core/widgets/ps_text_field.dart';
import '../../l10n/gen/app_localizations.dart';

String reportReasonLabel(AppLocalizations l10n, ReportReason r) => switch (r) {
      ReportReason.scam => l10n.reportReasonScam,
      ReportReason.payOutside => l10n.reportReasonPayOutside,
      ReportReason.impersonation => l10n.reportReasonImpersonation,
      ReportReason.pyramid => l10n.reportReasonPyramid,
      ReportReason.harassment => l10n.reportReasonHarassment,
      ReportReason.other => l10n.reportReasonOther,
    };

/// Report a person or a circle to the Pay&Save safety team. The reported
/// person is never told who reported them.
Future<void> showReportSheet(
  BuildContext context,
  WidgetRef ref, {
  String? userId,
  String? circleId,
  required String name,
}) {
  final l10n = AppLocalizations.of(context);
  return showPsSheet<void>(
    context: context,
    title: l10n.reportTitle(name),
    subtitle: l10n.reportBody,
    builder: (ctx) => _ReportForm(userId: userId, circleId: circleId),
  );
}

class _ReportForm extends ConsumerStatefulWidget {
  const _ReportForm({this.userId, this.circleId});

  final String? userId;
  final String? circleId;

  @override
  ConsumerState<_ReportForm> createState() => _ReportFormState();
}

class _ReportFormState extends ConsumerState<_ReportForm> {
  ReportReason? _reason;
  final _details = TextEditingController();
  bool _sending = false;

  @override
  void dispose() {
    _details.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final nav = Navigator.of(context);
    setState(() => _sending = true);
    try {
      await ref.read(trustApiProvider).report(
            userId: widget.userId,
            circleId: widget.circleId,
            reason: _reason!,
            details: _details.text,
          );
      ref.read(analyticsProvider).track('report_sent', {'reason': reportReasonWire(_reason!), 'target': widget.circleId != null ? 'circle' : 'person'});
      nav.pop();
      messenger.showSnackBar(SnackBar(content: Text(l10n.reportSentToast)));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
      if (mounted) setState(() => _sending = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final reasons = widget.circleId != null
        ? ReportReason.values
        : ReportReason.values.where((r) => r != ReportReason.pyramid);
    return RadioGroup<ReportReason>(
      groupValue: _reason,
      onChanged: (v) => setState(() => _reason = v),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        for (final r in reasons)
          RadioListTile<ReportReason>(
            value: r,
            title: Text(reportReasonLabel(l10n, r), style: AppText.callout),
            contentPadding: EdgeInsets.zero,
            activeColor: AppColors.forest700,
          ),
        const SizedBox(height: AppSpace.m),
        PsTextField(
          label: l10n.reportDetailsLabel,
          hint: l10n.reportDetailsHint,
          controller: _details,
          maxLines: 3,
          inputFormatters: [LengthLimitingTextInputFormatter(1000)],
        ),
        const SizedBox(height: AppSpace.l),
        Text(l10n.reportUrgent, style: AppText.footnote),
        const SizedBox(height: AppSpace.l),
        PsButton(
          label: l10n.reportSend,
          icon: Icons.flag_rounded,
          variant: PsButtonVariant.danger,
          loading: _sending,
          onPressed: _reason == null || _sending ? null : _send,
        ),
      ]),
    );
  }
}
