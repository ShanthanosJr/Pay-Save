import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/error_messages.dart';
import '../../core/circles/circle_models.dart';
import '../../core/circles/circles_providers.dart';
import '../../core/theme/app_colors.dart';
import '../../core/theme/app_typography.dart';
import '../../core/widgets/ps_button.dart';
import '../../core/widgets/ps_card.dart';
import '../../core/widgets/ps_icon_badge.dart';
import '../../core/widgets/ps_list_row.dart';
import '../../core/widgets/ps_sheet.dart';
import '../../l10n/gen/app_localizations.dart';

/// Turn swaps (CF-CE-05): a member asks to trade one of their turns for
/// another member's; that member agrees; the organizer approves (or, when
/// the organizer is one of the two, both agreeing is enough).

/// My turns still to come that could be offered (whole turns only).
List<CycleInfo> myOpenTurns(CircleDetail d) {
  final me = d.me;
  if (me == null) return const [];
  return [
    for (final c in d.cycles)
      if (!c.closed && c.recipientUserId == me.userId && c.recipientPartnerUserId == null) c,
  ];
}

/// [c] is another member's turn still to come that I may ask for.
bool canAskSwap(CircleDetail d, CycleInfo c) {
  final me = d.me;
  if (me == null || d.summary.status != CircleStatus.active) return false;
  if (c.closed || c.recipientPartnerUserId != null || c.recipientUserId == null || c.recipientUserId == me.userId) {
    return false;
  }
  final busy = {for (final s in d.swaps) ...[s.fromCycle, s.toCycle]};
  return !busy.contains(c.number) && myOpenTurns(d).any((t) => !busy.contains(t.number));
}

Future<void> showAskSwapSheet(BuildContext context, CircleDetail d, CycleInfo theirs) {
  final l10n = AppLocalizations.of(context);
  final name = d.memberById(theirs.recipientUserId!)?.displayName ?? '';
  final busy = {for (final s in d.swaps) ...[s.fromCycle, s.toCycle]};
  final mine = myOpenTurns(d).where((t) => !busy.contains(t.number)).toList();
  return showPsSheet<void>(
    context: context,
    title: l10n.swapAskTitle(name),
    subtitle: l10n.swapAskBody(name),
    builder: (ctx) => Consumer(
      builder: (ctx, ref, _) => Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        for (final t in mine)
          PsListRow(
            icon: Icons.swap_vert_rounded,
            tone: PsBadgeTone.mint,
            title: l10n.swapOffer(t.number, theirs.number),
            showChevron: true,
            onTap: () async {
              final nav = Navigator.of(ctx);
              final messenger = ScaffoldMessenger.of(ctx);
              try {
                await ref.read(circlesApiProvider).requestSwap(d.id, myCycle: t.number, theirCycle: theirs.number);
                refreshCircle(ref, d.id);
                nav.pop();
                messenger.showSnackBar(SnackBar(content: Text(l10n.swapRequestedToast)));
              } catch (e) {
                nav.pop();
                messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
              }
            },
          ),
      ]),
    ),
  );
}

/// Swap requests waiting, with what I can do about each.
class SwapRequestsCard extends ConsumerStatefulWidget {
  const SwapRequestsCard({super.key, required this.detail});

  final CircleDetail detail;

  @override
  ConsumerState<SwapRequestsCard> createState() => _SwapRequestsCardState();
}

class _SwapRequestsCardState extends ConsumerState<SwapRequestsCard> {
  String? _busy;

  Future<void> _answer(SwapRequest s, String action) async {
    final l10n = AppLocalizations.of(context);
    final messenger = ScaffoldMessenger.of(context);
    setState(() => _busy = s.id);
    try {
      await ref.read(circlesApiProvider).answerSwap(widget.detail.id, s.id, action);
      refreshCircle(ref, widget.detail.id);
    } catch (e) {
      messenger.showSnackBar(SnackBar(content: Text(messageFor(l10n, e))));
      refreshCircle(ref, widget.detail.id);
    } finally {
      if (mounted) setState(() => _busy = null);
    }
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final d = widget.detail;
    final me = d.me?.userId;
    String name(String id) {
      final m = d.memberById(id);
      return m == null ? '—' : (m.isYou ? l10n.youLabel : m.displayName);
    }

    return PsCard(
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(children: [
          const PsIconBadge(icon: Icons.swap_vert_rounded, tone: PsBadgeTone.mint),
          const SizedBox(width: 14),
          Expanded(child: Text(l10n.swapsTitle, style: AppText.section)),
        ]),
        for (final s in d.swaps) ...[
          const SizedBox(height: AppSpace.m),
          Text(
            l10n.swapLine(name(s.requestedBy), s.fromCycle, name(s.toUserId), s.toCycle),
            style: AppText.bodyStrong,
          ),
          const SizedBox(height: 4),
          Text(
            s.accepted ? l10n.swapWaitingOrganizer : l10n.swapWaitingMember(name(s.toUserId)),
            style: AppText.footnote,
          ),
          const SizedBox(height: AppSpace.s),
          ..._actions(l10n, s, me, d.summary.isOrganizer),
        ],
      ]),
    );
  }

  List<Widget> _actions(AppLocalizations l10n, SwapRequest s, String? me, bool organizer) {
    final busy = _busy == s.id;
    Widget pair(String a, String aAction, String b, String bAction) => Row(children: [
          Expanded(child: PsButton(label: a, loading: busy, onPressed: () => _answer(s, aAction))),
          const SizedBox(width: AppSpace.s),
          Expanded(
            child: PsButton(
              label: b,
              variant: PsButtonVariant.secondary,
              onPressed: busy ? null : () => _answer(s, bAction),
            ),
          ),
        ]);
    return [
      if (!s.accepted && s.toUserId == me) pair(l10n.swapAccept, 'accept', l10n.swapDecline, 'decline'),
      if (s.accepted && organizer) pair(l10n.swapApprove, 'approve', l10n.swapReject, 'reject'),
      if (s.requestedBy == me)
        PsButton(
          label: l10n.swapCancel,
          variant: PsButtonVariant.secondary,
          onPressed: busy ? null : () => _answer(s, 'cancel'),
        ),
    ];
  }
}
