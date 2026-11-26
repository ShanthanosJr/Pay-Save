import 'package:flutter/material.dart';
import '../../core/platform/analytics.dart';
import 'circle_tools.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/error_messages.dart';
import '../../core/circles/circle_labels.dart';
import '../../core/circles/circle_models.dart';
import '../../core/circles/circles_providers.dart';
import '../../core/format/money.dart';
import '../../core/format/status_label.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_card.dart';
import '../../core/widgets/ps_forest_page.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_section.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../core/widgets/ps_status_badge.dart';
import 'member_defaults.dart';
import 'turn_swaps.dart';
import '../../l10n/gen/app_localizations.dart';
import '../auth/widgets/error_banner.dart';
import '../home/member_home_screen.dart' show JoinCodeCard;
import '../shell/async_states.dart';
import '../shell/brand_header.dart';
import '../../core/widgets/ps_user_avatar.dart';
import '../../core/widgets/ps_skeleton.dart';
import 'circle_setup.dart';
import 'invitation_screen.dart' show InvitationsBanner;
import 'pay_to.dart';
import 'record_payment_sheet.dart';
import 'verify_actions.dart';

class CircleScreen extends ConsumerWidget {
  const CircleScreen({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final l10n = AppLocalizations.of(context);
    final active = ref.watch(activeCircleProvider);

    return PsForestPage(
      header: const BrandHeader(),
      children: active.when(
        loading: () => const [PsSkeletonDashboard(chip: false)],
        error: (e, _) => [SheetError(error: e, onRetry: () => ref.invalidate(myCirclesProvider))],
        data: (circle) {
          if (circle == null) {
            return [
              const InvitationsBanner(),
              EmptyState(
                icon: Icons.groups_rounded,
                title: l10n.noCirclesTitle,
                body: l10n.noCirclesBody,
                actions: [
                  PsButton(label: l10n.createCircle, icon: Icons.add_rounded, onPressed: () => context.push('/circles/new')),
                  PsButton(
                    label: l10n.joinCircle,
                    variant: PsButtonVariant.secondary,
                    onPressed: () => context.push('/circles/join'),
                  ),
                ],
              ),
            ];
          }
          final detail = ref.watch(circleDetailProvider(circle.id));
          return detail.when(
            loading: () => const [PsSkeletonDashboard(chip: false)],
            error: (e, _) => [SheetError(error: e, onRetry: () => ref.invalidate(circleDetailProvider(circle.id)))],
            data: (d) => [const InvitationsBanner(), _CircleBody(detail: d)],
          );
        },
      ),
    );
  }
}

class _CircleBody extends StatelessWidget {
  const _CircleBody({required this.detail});

  final CircleDetail detail;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final s = detail.summary;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      PsSectionHeader(
        title: s.name,
        large: true,
        trailing: Semantics(
          label: l10n.circleCodeLabel(s.publicCode),
          excludeSemantics: true,
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 9),
            decoration: BoxDecoration(color: AppColors.ink, borderRadius: BorderRadius.circular(AppRadii.pill)),
            child: Row(mainAxisSize: MainAxisSize.min, children: [
              const Icon(Icons.tag_rounded, size: 16, color: AppColors.onForest),
              const SizedBox(width: 4),
              Text(s.publicCode, style: AppText.label.copyWith(color: AppColors.onForest)),
            ]),
          ),
        ),
      ),
      PsCard(
        padding: const EdgeInsets.symmetric(vertical: 18, horizontal: 8),
        child: IntrinsicHeight(
          child: Row(children: [
            _Fact(label: l10n.contributionLabel, value: formatLkr(s.contributionMinor)),
            const VerticalDivider(color: AppColors.stroke, width: 1),
            _Fact(label: l10n.intervalLabel, value: intervalLabel(l10n, s.interval, s.intervalDays)),
            const VerticalDivider(color: AppColors.stroke, width: 1),
            _Fact(label: l10n.turnRuleLabel, value: turnRuleLabel(l10n, s.turnRule)),
          ]),
        ),
      ),
      if (s.status != CircleStatus.draft && (s.graceDays > 0 || s.lateFeeMinor > 0)) ...[
        const SizedBox(height: AppSpace.m),
        LateRulesRow(detail: detail),
      ],
      const SizedBox(height: AppSpace.xxxl),
      switch (s.status) {
        CircleStatus.draft => _DraftSetup(detail: detail),
        _ => _LiveCircle(detail: detail),
      },
      CircleTools(detail: detail),
    ]);
  }
}

class _Fact extends StatelessWidget {
  const _Fact({required this.label, required this.value});

  final String label;
  final String value;

  @override
  Widget build(BuildContext context) => Expanded(
        child: Padding(
          padding: const EdgeInsets.symmetric(horizontal: 10),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label, style: AppText.caption),
            const SizedBox(height: 6),
            Text(value, style: AppText.headline.copyWith(fontSize: 15)),
          ]),
        ),
      );
}

// ---------------------------------------------------------------- draft

class _DraftSetup extends ConsumerStatefulWidget {
  const _DraftSetup({required this.detail});

  final CircleDetail detail;

  @override
  ConsumerState<_DraftSetup> createState() => _DraftSetupState();
}

class _DraftSetupState extends ConsumerState<_DraftSetup> {
  /// One entry per turn: a member holding several slots appears once per slot.
  late List<String> _order = _reconcile(const []);
  bool _busy = false;
  String? _error;

  @override
  void didUpdateWidget(_DraftSetup old) {
    super.didUpdateWidget(old);
    _order = _reconcile(_order);
  }

  /// Keeps the organizer's arrangement; drops leavers and removed slots,
  /// appends newcomers and added slots. A shared slot is one turn, written
  /// as both partners' ids joined by '+'.
  List<String> _reconcile(List<String> previous) {
    final left = <String, int>{};
    for (final t in _turnTokens(widget.detail.members)) {
      left[t] = (left[t] ?? 0) + 1;
    }
    final kept = <String>[];
    for (final t in previous) {
      final n = left[t] ?? 0;
      if (n > 0) {
        kept.add(t);
        left[t] = n - 1;
      }
    }
    for (final t in _turnTokens(widget.detail.members)) {
      final n = left[t] ?? 0;
      if (n > 0) {
        kept.add(t);
        left[t] = n - 1;
      }
    }
    return kept;
  }

  /// Organizer, draft only: 1 to 5 slots, or share one slot with another
  /// single-slot member, or stop sharing.
  Future<void> _pickSlots(CircleMember member) async {
    final l10n = AppLocalizations.of(context);
    final d = widget.detail;
    final candidates = member.slots == 1 && !member.sharesSlot
        ? d.members.where((x) => x.userId != member.userId && x.slots == 1 && !x.sharesSlot).toList()
        : const <CircleMember>[];
    Widget option(BuildContext ctx, String value, String label, {bool selected = false, IconData? icon}) => ListTile(
          minTileHeight: 56,
          selected: selected,
          selectedTileColor: AppColors.mintSoft,
          leading: icon == null ? null : Icon(icon, color: AppColors.forest700),
          shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(AppRadii.small)),
          title: Text(label, style: AppText.bodyStrong.copyWith(color: AppColors.ink)),
          trailing: selected ? const Icon(Icons.check_rounded, color: AppColors.forest700) : null,
          onTap: () => Navigator.of(ctx).pop(value),
        );
    final picked = await showPsSheet<String>(
      context: context,
      title: l10n.slotsPickerTitle(member.displayName),
      subtitle: member.sharesSlot ? l10n.shareSlotHelp : l10n.slotsHelp,
      builder: (ctx) => Material(
        type: MaterialType.transparency,
        child: ConstrainedBox(
          constraints: const BoxConstraints(maxHeight: 440),
          child: ListView(shrinkWrap: true, children: [
            if (member.sharesSlot)
              option(ctx, 'unshare', l10n.stopSharing, icon: Icons.call_split_rounded)
            else
              for (var n = 1; n <= 5; n++) option(ctx, 'n:$n', l10n.slotsCount(n), selected: n == member.slots),
            if (candidates.isNotEmpty) ...[
              Padding(
                padding: const EdgeInsets.fromLTRB(16, 12, 16, 4),
                child: Text(l10n.shareSlotWith, style: AppText.footnote),
              ),
              for (final x in candidates) option(ctx, 'share:${x.userId}', x.displayName, icon: Icons.people_alt_rounded),
            ],
          ]),
        ),
      ),
    );
    if (picked == null) return;
    final api = ref.read(circlesApiProvider);
    if (picked == 'unshare') {
      await _run(() => api.stopSharing(d.id, member.userId));
    } else if (picked.startsWith('share:')) {
      await _run(() => api.shareSlot(d.id, member.userId, picked.substring(6)));
    } else {
      final n = int.parse(picked.substring(2));
      if (n != member.slots) await _run(() => api.setSlots(d.id, member.userId, n));
    }
  }

  /// "Slot 2 of 3" for the [i]th turn in [_order] of a member with several slots.
  String? _slotLabel(AppLocalizations l10n, CircleMember m, int i) {
    if (m.slots < 2) return null;
    final k = _order.take(i + 1).where((id) => id == m.userId).length;
    return l10n.slotOfSlots(k, m.slots);
  }

  void _move(int i, int delta) {
    final j = i + delta;
    if (j < 0 || j >= _order.length) return;
    setState(() {
      final t = _order[i];
      _order[i] = _order[j];
      _order[j] = t;
    });
  }

  Future<void> _run(Future<void> Function() action) async {
    final l10n = AppLocalizations.of(context);
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
      refreshCircle(ref, widget.detail.id);
    } catch (e) {
      if (mounted) setState(() => _error = messageFor(l10n, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  void _confirmStart() {
    final l10n = AppLocalizations.of(context);
    final s = widget.detail.summary;
    final lottery = s.turnRule == TurnRule.lottery;
    showPsSheet<void>(
      context: context,
      title: l10n.startConfirmTitle(s.name),
      subtitle: l10n.startConfirmBody,
      builder: (ctx) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        PsButton(
          label: lottery ? l10n.revealAndStart : l10n.startCircle,
          icon: Icons.play_arrow_rounded,
          onPressed: () {
            Navigator.of(ctx).pop();
            _run(() async {
              await ref.read(circlesApiProvider).start(s.id, order: lottery ? null : _order);
              ref.read(analyticsProvider).track('circle_started', {'rule': wireName(s.turnRule)});
            });
          },
        ),
        const SizedBox(height: 12),
        PsButton(label: l10n.cancelLabel, variant: PsButtonVariant.secondary, onPressed: () => Navigator.of(ctx).pop()),
      ]),
    );
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final d = widget.detail;
    final s = d.summary;
    final lottery = s.turnRule == TurnRule.lottery;
    final organizer = s.isOrganizer;
    final arranging = organizer && !lottery;
    // one row per turn while arranging (a shared slot is one row for both
    // partners), else one row per member
    final rows = arranging
        ? [
            for (final t in _order)
              if (d.memberById(t.split('+').first) case final m?)
                (m, t.contains('+') ? d.memberById(t.split('+').last) : null),
          ]
        : [for (final m in d.members) (m, null)];
    final ordered = [for (final r in rows) r.$1];

    final setup = d.setup;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SetupChecklist(detail: d),
      const SizedBox(height: AppSpace.l),
      AgreementCard(detail: d),
      const SizedBox(height: AppSpace.l),
      MyCirclePayoutCard(detail: d),
      if (organizer) ...[
        const SizedBox(height: AppSpace.l),
        InvitePalsButton(detail: d),
      ],
      const SizedBox(height: AppSpace.xxl),
      CollectionModeSelector(detail: d),
      const SizedBox(height: AppSpace.l),
      LateRulesRow(detail: d, editable: organizer && !_busy),
      const SizedBox(height: AppSpace.xxl),
      PsSectionHeader(title: organizer && !lottery ? l10n.turnOrderSetupTitle : l10n.circleMembers),
      Text(
        organizer
            ? l10n.draftBodyOrganizer(setup.seatsTaken, s.plannedCycles)
            : l10n.draftBodyMember(setup.seatsTaken, s.plannedCycles),
        style: AppText.footnote,
      ),
      const SizedBox(height: AppSpace.m),
      for (var i = 0; i < ordered.length; i++)
        PsListRow(
          leading: _MemberAvatar(member: ordered[i], position: organizer && !lottery ? i + 1 : null),
          title: rows[i].$2 != null
              ? l10n.sharedTurnTitle(ordered[i].displayName, rows[i].$2!.displayName)
              : ordered[i].isYou
                  ? '${ordered[i].displayName} (${l10n.youLabel})'
                  : ordered[i].displayName,
          subtitle: [
            if (rows[i].$2 != null)
              l10n.sharedSlotWord
            else ...[
              if (ordered[i].role == CircleRole.organizer) l10n.organizerLabel,
              if (arranging)
                ?_slotLabel(l10n, ordered[i], i)
              else if (ordered[i].slots > 1)
                l10n.slotsCount(ordered[i].slots)
              else if (ordered[i].sharesSlot)
                l10n.halfSlotWith(d.memberById(ordered[i].halfPartnerId!)?.displayName ?? ''),
            ],
            ordered[i].payoutReady ? l10n.payoutReadyWord : l10n.payoutMissingWord,
            d.agreement.signedUserIds.contains(ordered[i].userId) ? l10n.signedWord : l10n.notSignedWord,
            if (ordered[i].isVerified) l10n.identityVerified,
          ].join(' · '),
          onTap: organizer && !_busy ? () => _pickSlots(ordered[i]) : null,
          trailing: arranging
              ? Row(mainAxisSize: MainAxisSize.min, children: [
                  IconButton(
                    tooltip: l10n.moveUp(ordered[i].displayName),
                    onPressed: i == 0 || _busy ? null : () => _move(i, -1),
                    icon: const Icon(Icons.keyboard_arrow_up_rounded),
                  ),
                  IconButton(
                    tooltip: l10n.moveDown(ordered[i].displayName),
                    onPressed: i == ordered.length - 1 || _busy ? null : () => _move(i, 1),
                    icon: const Icon(Icons.keyboard_arrow_down_rounded),
                  ),
                ])
              : null,
        ),
      if (organizer) PendingInvitations(detail: d),
      if (s.joinCode != null && organizer) ...[
        const SizedBox(height: AppSpace.l),
        JoinCodeCard(code: s.joinCode!),
        Padding(
          padding: const EdgeInsets.only(top: AppSpace.s, left: 4),
          child: Text(l10n.joinCodePalsNote, style: AppText.caption),
        ),
      ],
      if (lottery && d.lottery.commitment != null) ...[
        const SizedBox(height: AppSpace.m),
        _FingerprintCard(label: l10n.lotteryFingerprint, value: d.lottery.commitment!, body: l10n.lotteryCommitBody),
      ],
      if (_error != null) ...[const SizedBox(height: AppSpace.l), ErrorBanner(_error!)],
      if (organizer) ...[
        const SizedBox(height: AppSpace.xl),
        if (lottery && d.lottery.commitment == null)
          PsButton(
            label: l10n.drawOrder,
            icon: Icons.casino_rounded,
            loading: _busy,
            onPressed: () => _run(() => ref.read(circlesApiProvider).commitLottery(s.id)),
          )
        else
          PsButton(
            label: lottery ? l10n.revealAndStart : l10n.startCircle,
            icon: Icons.play_arrow_rounded,
            loading: _busy,
            onPressed: setup.canStart ? _confirmStart : null,
          ),
        if (!setup.canStart) ...[
          const SizedBox(height: AppSpace.s),
          Text(
            d.members.length < 2
                ? l10n.errNotEnoughMembers
                : setup.membersMissingPayout.isNotEmpty
                    ? l10n.errPayoutMissingStart
                    : setup.membersMissingAgreement.isNotEmpty
                        ? l10n.errAgreementNotSigned
                        : l10n.errKycRequiredForTurns,
            style: AppText.caption,
            textAlign: TextAlign.center,
          ),
        ],
      ],
    ]);
  }
}

/// Avatar with a tiny readiness mark; the turn number in fixed-order setup.
class _MemberAvatar extends StatelessWidget {
  const _MemberAvatar({required this.member, this.position});

  final CircleMember member;
  final int? position;

  @override
  Widget build(BuildContext context) {
    final ok = member.payoutReady;
    return SizedBox(
      width: 44,
      height: 44,
      child: Stack(clipBehavior: Clip.none, children: [
        if (position != null)
          Container(
            width: 42,
            height: 42,
            alignment: Alignment.center,
            decoration: const BoxDecoration(color: AppColors.mintSoft, shape: BoxShape.circle),
            child: Text('$position', style: AppText.label.copyWith(color: AppColors.forest800)),
          )
        else
          PsUserAvatar(name: member.displayName, avatarUrl: member.avatarUrl, size: 42),
        Positioned(
          right: -2,
          bottom: -2,
          child: Container(
            width: 20,
            height: 20,
            decoration: BoxDecoration(
              color: ok ? AppColors.success : AppColors.warning,
              shape: BoxShape.circle,
              border: Border.all(color: AppColors.surface, width: 2),
            ),
            child: Icon(ok ? Icons.check_rounded : Icons.schedule_rounded, size: 11, color: AppColors.onForest),
          ),
        ),
      ]),
    );
  }
}

class _FingerprintCard extends StatelessWidget {
  const _FingerprintCard({required this.label, required this.value, this.body});

  final String label;
  final String value;
  final String? body;

  @override
  Widget build(BuildContext context) {
    return PsCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Row(children: [
          const PsIconBadge(icon: Icons.fingerprint_rounded, size: 34),
          const SizedBox(width: 10),
          Expanded(child: Text(label, style: AppText.headline)),
        ]),
        const SizedBox(height: AppSpace.m),
        SelectableText(
          value,
          style: AppText.caption.copyWith(
            fontFeatures: const [FontFeature.tabularFigures()],
            letterSpacing: 0.6,
            height: 1.5,
          ),
        ),
        if (body != null) ...[const SizedBox(height: AppSpace.m), Text(body!, style: AppText.footnote)],
      ]),
    );
  }
}

// ---------------------------------------------------------------- live

class _LiveCircle extends StatelessWidget {
  const _LiveCircle({required this.detail});

  final CircleDetail detail;

  @override
  Widget build(BuildContext context) {
    final me = detail.members.where((m) => m.isYou).firstOrNull;
    final l10n = AppLocalizations.of(context);
    final s = detail.summary;
    final current = detail.current;
    final statusById = {for (final m in current?.members ?? const <CycleMemberStatus>[]) m.userId: m};
    final members = [...detail.members]
      ..sort((a, b) => (a.payoutPosition ?? 999).compareTo(b.payoutPosition ?? 999));

    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      if (current != null) ...[
        PsListRow(
          icon: Icons.account_balance_wallet_rounded,
          title: l10n.whoToPay,
          subtitle: l10n.payToSubtitle(current.number, shortDate(l10n, current.dueDate)),
          showChevron: true,
          onTap: () => showPayToSheet(context, s.id),
        ),
        const SizedBox(height: AppSpace.xl),
      ],
      PsSectionHeader(title: l10n.circleMembers),
      if (current != null)
        Container(
          margin: const EdgeInsets.only(bottom: AppSpace.m),
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          decoration: BoxDecoration(color: AppColors.mintSoft, borderRadius: BorderRadius.circular(AppRadii.small)),
          child: Row(children: [
            const Icon(Icons.verified_rounded, size: 18, color: AppColors.forest700),
            const SizedBox(width: 8),
            Expanded(
              child: Text(
                '${l10n.cycleOf(current.number, s.plannedCycles)} · '
                '${l10n.membersVerifiedSummary(current.totals.verified.count, current.totals.sharesDue)}',
                style: AppText.footnote.copyWith(color: AppColors.forest800),
              ),
            ),
          ]),
        ),
      for (final m in members)
        _MemberRow(detail: detail, member: m, status: statusById[m.userId]),
      if (s.isOrganizer && current != null) ...[
        const SizedBox(height: AppSpace.m),
        PsButton(
          label: l10n.closeCycle(current.number),
          variant: PsButtonVariant.secondary,
          icon: Icons.lock_clock_rounded,
          onPressed: () => showCloseCycleSheet(context, detail: detail),
        ),
      ],
      const SizedBox(height: AppSpace.xxxl),
      if (detail.swaps.isNotEmpty) ...[
        SwapRequestsCard(detail: detail),
        const SizedBox(height: AppSpace.l),
      ],
      PsSectionHeader(title: l10n.cyclesTitle),
      for (final c in detail.cycles)
        PsListRow(
          // another member's turn still to come: ask to swap for it
          onTap: canAskSwap(detail, c) ? () => showAskSwapSheet(context, detail, c) : null,
          leading: Container(
            width: 42,
            height: 42,
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: c.closed ? AppColors.mintSoft : (c.number == current?.number ? AppColors.forest700 : AppColors.canvas),
              shape: BoxShape.circle,
            ),
            child: Text(
              '${c.number}',
              style: AppText.label.copyWith(
                color: c.number == current?.number && !c.closed ? AppColors.onForest : AppColors.forest800,
              ),
            ),
          ),
          title: () {
            String name(String? id) {
              final r = detail.memberById(id ?? '');
              return r == null ? '—' : (r.isYou ? l10n.youLabel : r.displayName);
            }

            return c.recipientPartnerUserId == null
                ? name(c.recipientUserId)
                : l10n.sharedTurnTitle(name(c.recipientUserId), name(c.recipientPartnerUserId));
          }(),
          subtitle: [
            longDate(l10n, c.dueDate),
            if (c.payoutConfirmedAt != null) l10n.payoutReceivedOn(shortDate(l10n, c.payoutConfirmedAt!)),
          ].join(' · '),
          // each partner of a shared turn confirms their own half
          trailing: c.closed &&
                  c.payoutConfirmedAt == null &&
                  me != null &&
                  c.receives(me.userId) &&
                  !c.payoutConfirmedBy.contains(me.userId)
              ? ConfirmPayoutButton(circleId: detail.id, cycleNumber: c.number)
              : c.closed
              ? PsStatusPill(label: l10n.cycleClosed, tone: PsPillTone.success, icon: Icons.check_rounded)
              : c.number == current?.number
                  ? PsStatusPill(label: l10n.cycleCurrent, tone: PsPillTone.info, filled: false)
                  : PsStatusPill(label: l10n.cycleUpcoming, tone: PsPillTone.neutral, filled: false),
        ),
      if (detail.lottery.seed != null) ...[
        const SizedBox(height: AppSpace.l),
        _FingerprintCard(label: l10n.lotteryFingerprint, value: detail.lottery.commitment ?? ''),
        const SizedBox(height: AppSpace.m),
        _FingerprintCard(label: l10n.lotterySeed, value: detail.lottery.seed!),
      ],
    ]);
  }
}

class _MemberRow extends StatelessWidget {
  const _MemberRow({required this.detail, required this.member, this.status});

  final CircleDetail detail;
  final CircleMember member;
  final CycleMemberStatus? status;

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final s = detail.summary;
    final st = status?.status;
    final current = detail.current;

    VoidCallback? onTap;
    if (s.isOrganizer && current != null && st != null) {
      if (st == ContributionStatus.recorded && status!.contributionEntryId != null) {
        onTap = () => showReviewPaymentSheet(
              context,
              circleId: s.id,
              p: PendingPayment(
                entryId: status!.contributionEntryId!,
                reference: status!.reference ?? '',
                subjectName: member.displayName,
                amountMinor: status!.dueMinor ?? s.contributionMinor * member.slots,
                lateFeeMinor: status!.lateFeeMinor,
                lateFeeEntryId: status!.lateFeeEntryId,
                cycleNumber: current.number,
                method: status!.method,
                recordedAt: status!.recordedAt,
              ),
            );
      } else if (st == ContributionStatus.verified && status!.contributionEntryId != null) {
        onTap = () => showReverseVerificationSheet(
              context,
              circleId: s.id,
              entryId: status!.contributionEntryId!,
              reference: status!.reference ?? '',
            );
      } else if (st == ContributionStatus.due || st == ContributionStatus.overdue) {
        onTap = () => showRecordPaymentSheet(
              context,
              circle: s,
              cycleNumber: current.number,
              subject: member,
              amountMinor: status!.dueMinor,
              // overdue means the grace period has passed: the fee applies
              lateFeeMinor: st == ContributionStatus.overdue ? s.lateFeeMinor : 0,
            );
      }
    }

    final subtitle = [
      if (member.turns.length > 1)
        l10n.turnsList(member.turns.join(', '))
      else if (member.payoutPosition != null)
        l10n.turnNumber(member.payoutPosition!),
      if (member.sharesSlot) l10n.halfSlotWith(detail.memberById(member.halfPartnerId!)?.displayName ?? ''),
      if (member.defaults.isNotEmpty) l10n.defaultedCycles(member.defaults.map((d) => d.cycleNumber).join(', ')),
      if (member.role == CircleRole.organizer) l10n.organizerLabel,
      if (member.isVerified) l10n.identityVerified,
      if (status?.reference != null) status!.reference!,
    ].join(' · ');

    final badge = st == null
        // no status this cycle: this member is the one being paid
        ? (current != null && detail.cycles.any((c) => c.number == current.number && c.receives(member.userId))
            ? PsStatusPill(label: l10n.turnCurrent, tone: PsPillTone.success, icon: Icons.south_west_rounded)
            : null)
        : PsStatusBadge(status: st, label: st == ContributionStatus.recorded ? l10n.filterPending : statusLabel(l10n, st));
    // defaults and the evidence pack: the organizer for anyone, a member for themself
    final more = s.isOrganizer || member.isYou
        ? IconButton(
            tooltip: l10n.memberActions(member.displayName),
            icon: const Icon(Icons.more_vert_rounded),
            onPressed: () => showMemberActionsSheet(
              context,
              detail: detail,
              member: member,
              overdueCycle: st == ContributionStatus.overdue ? current?.number : null,
              owedMinor: status?.dueMinor,
            ),
          )
        : null;
    return PsListRow(
      leading: PsAvatar(name: member.displayName, size: 46),
      title: member.isYou ? '${member.displayName} (${l10n.youLabel})' : member.displayName,
      subtitle: subtitle.isEmpty ? null : subtitle,
      trailing: more == null ? badge : Row(mainAxisSize: MainAxisSize.min, children: [?badge, more]),
      showChevron: onTap != null,
      onTap: onTap,
    );
  }
}


/// The recipient confirms the pot of a closed cycle reached them.
class ConfirmPayoutButton extends ConsumerStatefulWidget {
  const ConfirmPayoutButton({super.key, required this.circleId, required this.cycleNumber});

  final String circleId;
  final int cycleNumber;

  @override
  ConsumerState<ConfirmPayoutButton> createState() => _ConfirmPayoutButtonState();
}

class _ConfirmPayoutButtonState extends ConsumerState<ConfirmPayoutButton> {
  bool _busy = false;

  Future<void> _confirm() async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    final ok = await showPsSheet<bool>(
      context: context,
      title: l10n.confirmPayoutTitle(widget.cycleNumber),
      subtitle: l10n.confirmPayoutBody,
      builder: (ctx) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        PsButton(label: l10n.confirmPayoutYes, icon: Icons.task_alt_rounded, onPressed: () => Navigator.of(ctx).pop(true)),
        const SizedBox(height: AppSpace.m),
        PsButton(label: l10n.notYetLabel, variant: PsButtonVariant.secondary, onPressed: () => Navigator.of(ctx).pop(false)),
      ]),
    );
    if (ok != true) return;
    setState(() => _busy = true);
    try {
      await ref.read(circlesApiProvider).confirmPayout(widget.circleId, widget.cycleNumber);
      ref.read(analyticsProvider).track('payout_confirmed');
      refreshCircle(ref, widget.circleId);
      messenger.showSnackBar(SnackBar(content: Text(l10n.payoutConfirmedToast)));
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return PsButton(
      label: l10n.confirmReceived,
      icon: Icons.south_west_rounded,
      compact: true,
      expand: false,
      loading: _busy,
      onPressed: _busy ? null : _confirm,
    );
  }
}

/// Every turn to arrange: each member once per whole slot, each shared slot
/// once as "idA+idB" (ids sorted, as the server writes them).
List<String> _turnTokens(List<CircleMember> members) => [
      for (final m in members) ...List.filled(m.slots, m.userId),
      for (final m in members)
        if (m.halfPartnerId != null && m.userId.compareTo(m.halfPartnerId!) < 0) '${m.userId}+${m.halfPartnerId}',
    ];
