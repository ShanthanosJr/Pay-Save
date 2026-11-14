import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/error_messages.dart';
import '../core/format/money.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_arithmetic_row.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_card.dart';
import '../core/widgets/ps_section.dart';
import '../core/widgets/ps_status_badge.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'console_widgets.dart';
import 'people_pages.dart';

String riskRuleLabel(AppLocalizations l10n, String rule) => switch (rule) {
  'new_organizer_big_pot' => l10n.consoleRiskRuleBigPot,
  'payout_change_active' => l10n.consoleRiskRulePayoutChange,
  'many_reports' => l10n.consoleRiskRuleManyReports,
  'organizer_velocity' => l10n.consoleRiskRuleVelocity,
  'reused_receipt_reference' => l10n.consoleRiskRuleReusedRef,
  _ => l10n.consoleRiskRuleOther,
};

/// Severity as word + icon, never colour alone (AGENTS.md rule 12).
Widget severityPill(AppLocalizations l10n, SignalSeverity s) => switch (s) {
  SignalSeverity.high => PsStatusPill(label: l10n.consoleRiskHigh, tone: PsPillTone.danger, icon: Icons.error_rounded),
  SignalSeverity.medium => PsStatusPill(
    label: l10n.consoleRiskMedium,
    tone: PsPillTone.warning,
    icon: Icons.warning_amber_rounded,
  ),
  SignalSeverity.low => PsStatusPill(
    label: l10n.consoleRiskLow,
    tone: PsPillTone.neutral,
    icon: Icons.info_outline_rounded,
  ),
};

/// What the rule saw, in words. Totals keep their parts (rule 6).
List<Widget> _explain(AppLocalizations l10n, RiskSignal s) {
  Widget line(String t) => Padding(
    padding: const EdgeInsets.only(top: AppSpace.s),
    child: Text(t, style: AppText.body),
  );
  switch (s.rule) {
    case 'new_organizer_big_pot':
      final pot = (s.details['potPerTurn'] as Map<String, dynamic>?) ?? const {};
      int n(String k) => (pot[k] as num?)?.toInt() ?? 0;
      return [
        line(l10n.consoleRiskBigPotDetail(s.detailInt('accountAgeDays'), s.detailInt('organizerKycTier'))),
        const SizedBox(height: AppSpace.s),
        PsArithmeticRow(
          summary: l10n.consoleRiskPotArithmetic(n('count'), formatLkr(n('unitMinor')), formatLkr(n('totalMinor'))),
        ),
      ];
    case 'payout_change_active':
      return [
        line(l10n.consoleRiskPayoutChangeDetail(s.detailInt('changes'))),
        if (s.details['receivesOpenCycle'] == true) line(l10n.consoleRiskReceivesOpenCycle),
      ];
    case 'many_reports':
      return [line(l10n.consoleRiskReportsDetail(s.detailInt('reporters')))];
    case 'organizer_velocity':
      return [line(l10n.consoleRiskVelocityDetail(s.detailInt('circles'), s.detailInt('windowDays')))];
    case 'reused_receipt_reference':
      return [
        line(l10n.consoleRiskReusedDetail),
        if (s.details['otherPeople'] == true) line(l10n.consoleRiskReusedOtherPerson),
      ];
  }
  return const [];
}

/// Fraud rules v1 findings, highest severity first (CF-OP-02).
class RiskPage extends ConsumerStatefulWidget {
  const RiskPage({super.key});

  @override
  ConsumerState<RiskPage> createState() => _RiskPageState();
}

class _RiskPageState extends ConsumerState<RiskPage> {
  ReportStatus _status = ReportStatus.open;
  late Future<RiskQueue> _queue = _load();
  bool _scanning = false;

  Future<RiskQueue> _load() => ref.read(adminApiProvider).riskSignals(_status);

  void _reload() => setState(() {
    _queue = _load();
  });

  Future<void> _resolve(RiskSignal s, bool actioned) async {
    final l10n = AppLocalizations.of(context);
    final resolution = await askReason(
      context,
      title: actioned ? l10n.consoleRiskActionTitle : l10n.consoleRiskDismissTitle,
      body: actioned ? l10n.consoleRiskActionBody : l10n.consoleRiskDismissBody,
      action: actioned ? l10n.consoleReportAction : l10n.consoleReportDismiss,
    );
    if (resolution == null) return;
    try {
      await ref.read(adminApiProvider).resolveRisk(s.id, actioned: actioned, resolution: resolution);
      if (mounted) consoleToast(context, l10n.consoleRiskHandledToast);
    } catch (e) {
      if (mounted) consoleToast(context, messageFor(l10n, e));
    }
    _reload();
  }

  Future<void> _scan() async {
    final l10n = AppLocalizations.of(context);
    setState(() => _scanning = true);
    try {
      final n = await ref.read(adminApiProvider).scanRisk();
      if (mounted) consoleToast(context, l10n.consoleRiskScanToast(n));
    } catch (e) {
      if (mounted) consoleToast(context, messageFor(l10n, e));
    }
    if (mounted) setState(() => _scanning = false);
    _reload();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final isAdmin = ref.watch(staffSessionProvider).staff?.can(StaffRole.admin) ?? false;
    return ConsolePage(
      title: l10n.consoleRisk,
      subtitle: l10n.consoleRiskHint,
      actions: [IconButton(tooltip: l10n.consoleRefresh, onPressed: _reload, icon: const Icon(Icons.refresh_rounded))],
      children: [
        // in the body, not the header, so it fits on a phone-width window
        if (isAdmin) ...[
          Align(
            alignment: Alignment.centerLeft,
            child: PsButton(
              label: l10n.consoleRiskScan,
              icon: Icons.play_arrow_rounded,
              variant: PsButtonVariant.secondary,
              compact: true,
              expand: false,
              loading: _scanning,
              onPressed: _scanning ? null : _scan,
            ),
          ),
          const SizedBox(height: AppSpace.l),
        ],
        PsSegmented<ReportStatus>(
          segments: [
            (ReportStatus.open, l10n.consoleReportOpen),
            (ReportStatus.actioned, l10n.consoleReportActioned),
            (ReportStatus.dismissed, l10n.consoleReportDismissed),
          ],
          selected: _status,
          onChanged: (s) {
            _status = s;
            _reload();
          },
        ),
        const SizedBox(height: AppSpace.l),
        FutureBuilder<RiskQueue>(
          future: _queue,
          builder: (context, snap) => ConsoleAsync<RiskQueue>(
            value: snap,
            onRetry: _reload,
            builder: (q) => Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              children: [
                Text(l10n.consoleRiskOpenCount(q.openHigh, q.openMedium, q.openLow), style: AppText.label),
                const SizedBox(height: AppSpace.m),
                if (q.signals.isEmpty)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: AppSpace.xl),
                    child: Text(l10n.consoleRiskEmpty, style: AppText.body, textAlign: TextAlign.center),
                  ),
                for (final s in q.signals) _card(l10n, s),
              ],
            ),
          ),
        ),
      ],
    );
  }

  Widget _card(AppLocalizations l10n, RiskSignal s) => Padding(
    padding: const EdgeInsets.only(bottom: AppSpace.m),
    child: PsCard(
      child: Column(
        crossAxisAlignment: CrossAxisAlignment.stretch,
        children: [
          Wrap(
            spacing: AppSpace.s,
            runSpacing: AppSpace.s,
            crossAxisAlignment: WrapCrossAlignment.center,
            children: [
              severityPill(l10n, s.severity),
              Text(riskRuleLabel(l10n, s.rule), style: AppText.label),
              Text(l10n.consoleRiskEvidence(consoleDate(l10n, s.evidenceAt)), style: AppText.footnote),
            ],
          ),
          const SizedBox(height: AppSpace.m),
          Text(
            s.aboutPerson
                ? l10n.consoleRiskAboutPerson(s.subjectName ?? '—')
                : l10n.consoleRiskAboutCircle(s.subjectName ?? '—'),
            style: AppText.headline,
          ),
          ..._explain(l10n, s),
          if (s.resolution != null) ...[
            const SizedBox(height: AppSpace.s),
            Text(l10n.consoleResolution(s.resolution!), style: AppText.footnote),
          ],
          const SizedBox(height: AppSpace.l),
          Wrap(
            spacing: AppSpace.m,
            runSpacing: AppSpace.m,
            children: [
              if (s.status == ReportStatus.open) ...[
                PsButton(
                  label: l10n.consoleReportAction,
                  icon: Icons.gavel_rounded,
                  expand: false,
                  onPressed: () => _resolve(s, true),
                ),
                PsButton(
                  label: l10n.consoleReportDismiss,
                  variant: PsButtonVariant.secondary,
                  expand: false,
                  onPressed: () => _resolve(s, false),
                ),
              ],
              if (s.personId != null)
                PsButton(
                  label: s.aboutPerson ? l10n.consoleOpenPerson : l10n.consoleOpenOrganizer,
                  variant: PsButtonVariant.secondary,
                  expand: false,
                  onPressed: () =>
                      Navigator.of(context).push(MaterialPageRoute(builder: (_) => PersonPage(id: s.personId!))),
                ),
            ],
          ),
        ],
      ),
    ),
  );
}
