import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/error_messages.dart';
import '../../core/circles/circle_models.dart';
import '../../core/circles/circles_providers.dart';
import '../../core/format/money.dart';
import '../../core/statements/file_sharer.dart';
import '../../core/theme/app_colors.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../core/widgets/ps_text_field.dart';
import '../../l10n/gen/app_localizations.dart';
import '../auth/widgets/error_banner.dart';

/// Default workflow (CF-CE-11): the organizer marks a missed payment as a
/// default, withdraws it if the member settles, and prints an evidence pack.
/// A member can print their own pack.

/// The member's actions sheet; [overdueCycle] is set when they have not
/// paid the open cycle and the grace period has passed.
Future<void> showMemberActionsSheet(
  BuildContext context, {
  required CircleDetail detail,
  required CircleMember member,
  int? overdueCycle,
  int? owedMinor,
}) {
  final l10n = AppLocalizations.of(context);
  final organizer = detail.summary.isOrganizer;
  return showPsSheet<void>(
    context: context,
    title: member.displayName,
    builder: (ctx) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (organizer && overdueCycle != null && !member.defaults.any((d) => d.cycleNumber == overdueCycle))
        PsListRow(
          icon: Icons.report_rounded,
          tone: PsBadgeTone.warning,
          title: l10n.markDefault(overdueCycle),
          showChevron: true,
          onTap: () {
            Navigator.of(ctx).pop();
            _showNoteSheet(
              context,
              title: l10n.markDefaultTitle,
              subtitle: l10n.markDefaultBody(member.displayName, formatLkr(owedMinor ?? 0), overdueCycle),
              label: l10n.defaultNoteLabel,
              hint: l10n.defaultNoteHint,
              action: l10n.markDefault(overdueCycle),
              run: (ref, note) =>
                  ref.read(circlesApiProvider).markDefault(detail.id, overdueCycle, member.userId, note),
              circleId: detail.id,
            );
          },
        ),
      if (organizer)
        for (final d in member.defaults)
          PsListRow(
            icon: Icons.undo_rounded,
            tone: PsBadgeTone.neutral,
            title: l10n.withdrawDefault(d.cycleNumber),
            subtitle: formatLkr(d.amountMinor),
            showChevron: true,
            onTap: () {
              Navigator.of(ctx).pop();
              _showNoteSheet(
                context,
                title: l10n.withdrawDefaultTitle,
                label: l10n.rejectReasonLabel,
                hint: l10n.withdrawReasonHint,
                action: l10n.withdrawDefault(d.cycleNumber),
                run: (ref, reason) => ref.read(circlesApiProvider).withdrawDefault(detail.id, d.entryId, reason),
                circleId: detail.id,
              );
            },
          ),
      Consumer(
        builder: (ctx, ref, _) => PsListRow(
          icon: Icons.picture_as_pdf_rounded,
          tone: PsBadgeTone.mint,
          title: l10n.evidencePack,
          subtitle: l10n.evidencePackBody,
          showChevron: true,
          onTap: () async {
            final nav = Navigator.of(ctx);
            final messenger = ScaffoldMessenger.of(ctx);
            try {
              final bytes = await ref.read(circlesApiProvider).evidencePack(detail.id, member.userId);
              nav.pop();
              await ref.read(fileSharerProvider)(
                bytes,
                name: 'pay-and-save-evidence-${detail.summary.publicCode}.pdf',
                mimeType: 'application/pdf',
              );
              refreshCircle(ref, detail.id);
            } catch (e) {
              nav.pop();
              messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
            }
          },
        ),
      ),
    ]),
  );
}

Future<void> _showNoteSheet(
  BuildContext context, {
  required String title,
  String? subtitle,
  required String label,
  required String hint,
  required String action,
  required Future<Object?> Function(WidgetRef ref, String note) run,
  required String circleId,
}) =>
    showPsSheet<void>(
      context: context,
      title: title,
      subtitle: subtitle,
      builder: (_) => _NoteBody(label: label, hint: hint, action: action, run: run, circleId: circleId),
    );

class _NoteBody extends ConsumerStatefulWidget {
  const _NoteBody({
    required this.label,
    required this.hint,
    required this.action,
    required this.run,
    required this.circleId,
  });

  final String label;
  final String hint;
  final String action;
  final Future<Object?> Function(WidgetRef ref, String note) run;
  final String circleId;

  @override
  ConsumerState<_NoteBody> createState() => _NoteBodyState();
}

class _NoteBodyState extends ConsumerState<_NoteBody> {
  final _note = TextEditingController();
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final l10n = AppLocalizations.of(context);
    final nav = Navigator.of(context);
    if (_note.text.trim().length < 3) {
      setState(() => _error = l10n.errRequired);
      return;
    }
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.run(ref, _note.text.trim());
      refreshCircle(ref, widget.circleId);
      nav.pop();
    } catch (e) {
      if (mounted) setState(() => _error = messageFor(l10n, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      PsTextField(label: widget.label, hint: widget.hint, controller: _note, maxLength: 200),
      if (_error != null) ...[const SizedBox(height: 12), ErrorBanner(_error!)],
      const SizedBox(height: AppSpace.l),
      PsButton(label: widget.action, loading: _busy, onPressed: _submit),
    ]);
  }
}
