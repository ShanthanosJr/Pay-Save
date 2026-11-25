import 'package:flutter/material.dart';
import '../../core/platform/analytics.dart';
import '../../core/auth/auth_controller.dart';
import '../../core/outbox/outbox.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:uuid/uuid.dart';

import '../../core/api/error_messages.dart';
import '../../core/circles/circle_labels.dart';
import '../../core/circles/circle_models.dart';
import '../../core/circles/circles_providers.dart';
import '../../core/format/money.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/ps_arithmetic_row.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_section.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../core/widgets/ps_status_badge.dart';
import '../../core/widgets/ps_text_field.dart';
import '../../l10n/gen/app_localizations.dart';
import '../auth/widgets/error_banner.dart';
import '../payouts/payout_ui.dart';
import 'pay_to.dart';

/// Records a payment the member already made (Pay&Save never moves money).
/// With [subject] set, the organizer records cash on that member's behalf.
Future<void> showRecordPaymentSheet(
  BuildContext context, {
  required CircleSummary circle,
  required int cycleNumber,
  CircleMember? subject,
  int? amountMinor,
  int? lateFeeMinor,
}) {
  final l10n = AppLocalizations.of(context);
  return showPsSheet<void>(
    context: context,
    title: subject == null ? l10n.recordPaymentTitle : l10n.recordForMember,
    // For a member's own payment the Pay-to card names the payee; it follows
    // the circle's collection mode, so no second (possibly wrong) name here.
    subtitle: subject != null ? l10n.recordForMemberSubtitle(subject.displayName, cycleNumber) : null,
    builder: (_) => _RecordPaymentBody(
      circle: circle,
      cycleNumber: cycleNumber,
      subject: subject,
      // what the server will record: unit × the member's slots
      amountMinor: amountMinor ?? (subject == null ? circle.myDueMinor : circle.contributionMinor * subject.slots),
      lateFeeMinor: lateFeeMinor ?? (subject == null ? circle.currentCycle?.myLateFeeMinor ?? 0 : 0),
    ),
  );
}

class _RecordPaymentBody extends ConsumerStatefulWidget {
  const _RecordPaymentBody({
    required this.circle,
    required this.cycleNumber,
    required this.amountMinor,
    this.lateFeeMinor = 0,
    this.subject,
  });

  final CircleSummary circle;
  final int cycleNumber;
  final CircleMember? subject;
  final int amountMinor;

  /// Recorded after the grace period: the fee the server will add.
  final int lateFeeMinor;

  @override
  ConsumerState<_RecordPaymentBody> createState() => _RecordPaymentBodyState();
}

class _RecordPaymentBodyState extends ConsumerState<_RecordPaymentBody> {
  // Kept for the life of the sheet so a retry can never create a second record.
  final _clientEntryId = const Uuid().v4();
  final _reference = TextEditingController();
  late PaymentMethod _method = widget.subject == null ? PaymentMethod.bankTransfer : PaymentMethod.cash;

  /// Until the member picks a method, follow how the payee wants to be paid.
  bool _methodTouched = false;
  String _provider = walletProviders.first;
  bool _busy = false;
  String? _error;
  LedgerEntry? _saved;
  bool _savedOffline = false;

  @override
  void dispose() {
    _reference.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final ref0 = _reference.text.trim();
      final auth = ref.read(authControllerProvider);
      // No signal: the outbox keeps it on this phone and sends it later with
      // the same id, so it can never be recorded twice (NFR-03).
      final entry = await ref.read(outboxProvider.notifier).record(PendingContribution(
            clientEntryId: _clientEntryId,
            userId: auth is AuthLoggedIn ? auth.user.id : '',
            circleId: widget.circle.id,
            cycleNumber: widget.cycleNumber,
            method: _method,
            deviceCreatedAt: DateTime.now(),
            provider: _method == PaymentMethod.mobileWallet ? _provider : null,
            receiptReference: ref0.isEmpty ? null : ref0,
            subjectUserId: widget.subject?.userId,
          ));
      ref.read(analyticsProvider).track('payment_recorded', {
        'method': wireName(_method),
        'offline': entry == null,
        'by_organizer': widget.subject != null,
      });
      if (!mounted) return;
      if (entry != null) refreshCircle(ref, widget.circle.id);
      setState(() {
        _saved = entry;
        _savedOffline = entry == null;
      });
    } catch (e) {
      if (mounted) setState(() => _error = messageFor(l10n, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final saved = _saved;
    if (saved != null) return _Confirmation(entry: saved);
    if (_savedOffline) return const _SavedOffline();
    if (widget.subject == null && !_methodTouched) {
      final preferred = ref.watch(payToProvider(widget.circle.id)).value?.methods.firstOrNull;
      if (preferred != null) _method = paymentMethodFor(preferred.kind);
    }

    final hint = switch (_method) {
      PaymentMethod.cash => l10n.receiptRefHintCash,
      PaymentMethod.mobileWallet => l10n.receiptRefHintWallet,
      _ => l10n.receiptRefHintBank,
    };

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (widget.subject == null) ...[
        PayToCard(
          circleId: widget.circle.id,
          onMethodChosen: (k) => setState(() {
            _methodTouched = true;
            _method = paymentMethodFor(k);
          }),
        ),
        const SizedBox(height: AppSpace.xl),
      ],
      PsInfoRow(label: l10n.amountLabel, value: formatLkr(widget.amountMinor)),
      if (widget.lateFeeMinor > 0) ...[
        PsInfoRow(label: l10n.lateFeeWord, value: formatLkr(widget.lateFeeMinor)),
        Padding(
          padding: const EdgeInsets.fromLTRB(4, 4, 4, 0),
          child: Text(l10n.lateFeeHelp, style: AppText.caption),
        ),
      ],
      if (widget.amountMinor > widget.circle.contributionMinor) ...[
        const SizedBox(height: AppSpace.s),
        PsArithmeticRow(
          summary: l10n.slotsArithmetic(
            widget.amountMinor ~/ widget.circle.contributionMinor,
            formatLkr(widget.circle.contributionMinor),
            formatLkr(widget.amountMinor),
          ),
        ),
      ],
      const SizedBox(height: AppSpace.s),
      PsGroupLabel(l10n.methodLabel),
      for (final m in PaymentMethod.values)
        Semantics(
          selected: _method == m,
          inMutuallyExclusiveGroup: true,
          child: PsListRow(
            icon: methodIcon(m),
            tone: _method == m ? PsBadgeTone.forest : PsBadgeTone.neutral,
            title: methodLabel(l10n, m),
            onTap: _busy
                ? null
                : () => setState(() {
                      _methodTouched = true;
                      _method = m;
                    }),
            trailing: Icon(
              _method == m ? Icons.radio_button_checked_rounded : Icons.radio_button_off_rounded,
              color: _method == m ? AppColors.forest600 : AppColors.strokeStrong,
            ),
          ),
        ),
      if (_method == PaymentMethod.mobileWallet) ...[
        PsGroupLabel(l10n.providerLabel),
        Wrap(spacing: 8, runSpacing: 8, children: [
          for (final p in [...walletProviders, l10n.providerOther])
            ChoiceChip(
              label: Text(p),
              selected: _provider == p,
              onSelected: (_) => setState(() => _provider = p),
              showCheckmark: false,
              labelStyle: AppText.label.copyWith(color: _provider == p ? AppColors.onForest : AppColors.ink),
              selectedColor: AppColors.forest700,
              backgroundColor: AppColors.surface,
              shape: const StadiumBorder(side: BorderSide(color: AppColors.stroke)),
              materialTapTargetSize: MaterialTapTargetSize.padded,
            ),
        ]),
        const SizedBox(height: AppSpace.m),
      ],
      const SizedBox(height: AppSpace.s),
      PsTextField(
        label: l10n.receiptRefLabel,
        hint: hint,
        controller: _reference,
        maxLength: 64,
        textInputAction: TextInputAction.done,
      ),
      if (_error != null) ...[
        const SizedBox(height: AppSpace.l),
        ErrorBanner(_error!),
      ],
      const SizedBox(height: AppSpace.xl),
      PsButton(label: l10n.recordPaymentCta, onPressed: _submit, loading: _busy, icon: Icons.check_rounded),
      const SizedBox(height: AppSpace.m),
      PsButton(
        label: l10n.cancelLabel,
        variant: PsButtonVariant.secondary,
        onPressed: _busy ? null : () => Navigator.of(context).pop(),
      ),
    ]);
  }
}

/// FR-01: an immediate, dated confirmation with the reference.
class _Confirmation extends StatelessWidget {
  const _Confirmation({required this.entry});

  final LedgerEntry entry;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Center(
        child: TweenAnimationBuilder<double>(
          tween: Tween(begin: 0.6, end: 1),
          duration: AppMotion.medium,
          curve: Curves.easeOutBack,
          builder: (context, s, child) => Transform.scale(scale: s, child: child),
          child: const PsIconBadge(icon: Icons.check_rounded, size: 76),
        ),
      ),
      const SizedBox(height: AppSpace.l),
      Text(entry.reference, textAlign: TextAlign.center, style: AppText.figure),
      const SizedBox(height: AppSpace.s),
      Center(child: PsStatusBadge(status: ContributionStatus.recorded, label: l10n.statusAwaiting)),
      const SizedBox(height: AppSpace.l),
      Text(
        l10n.recordedSuccessBody(entry.reference, dateTime(l10n, entry.createdAt)),
        textAlign: TextAlign.center,
        style: AppText.body,
      ),
      const SizedBox(height: AppSpace.l),
      Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(color: AppColors.mintSoft, borderRadius: BorderRadius.circular(AppRadii.small)),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Icon(Icons.shield_rounded, size: 20, color: AppColors.forest700),
          const SizedBox(width: 10),
          Expanded(child: Text(l10n.recordSafety, style: AppText.footnote.copyWith(color: AppColors.forest800))),
        ]),
      ),
      const SizedBox(height: AppSpace.xl),
      PsButton(label: l10n.doneLabel, onPressed: () => Navigator.of(context).pop()),
    ]);
  }
}

/// Shown instead of the confirmation when the payment could not reach the
/// server: it is on this phone only, and says so.
class _SavedOffline extends StatelessWidget {
  const _SavedOffline();

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const Center(child: PsIconBadge(icon: Icons.cloud_off_rounded, tone: PsBadgeTone.warning, size: 64)),
      const SizedBox(height: AppSpace.l),
      Text(l10n.savedOnPhoneTitle, style: AppText.title, textAlign: TextAlign.center),
      const SizedBox(height: AppSpace.s),
      Text(l10n.savedOnPhoneBody, style: AppText.body, textAlign: TextAlign.center),
      const SizedBox(height: AppSpace.xl),
      PsButton(label: l10n.doneLabel, onPressed: () => Navigator.of(context).pop()),
    ]);
  }
}
