import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/error_messages.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_card.dart';
import '../core/widgets/ps_section.dart';
import '../core/widgets/ps_status_badge.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'console_widgets.dart';
import 'people_pages.dart';

String kycReasonLabel(AppLocalizations l10n, String r) => switch (r) {
  'nic_mismatch' => l10n.consoleKycNicMismatch,
  'name_mismatch' => l10n.consoleKycNameMismatch,
  'liveness_failed' => l10n.consoleKycLivenessFailed,
  'face_mismatch' => l10n.consoleKycFaceMismatch,
  'face_match_low' => l10n.consoleKycFaceLow,
  'nic_unreadable' => l10n.consoleKycNicUnreadable,
  _ => r,
};

Widget _check(AppLocalizations l10n, String label, bool? ok) => PsStatusPill(
  label:
      '$label: ${ok == null
          ? l10n.consoleUnknown
          : ok
          ? l10n.consoleYes
          : l10n.consoleNo}',
  tone: ok == null
      ? PsPillTone.neutral
      : ok
      ? PsPillTone.success
      : PsPillTone.danger,
  icon: ok == null
      ? Icons.help_outline_rounded
      : ok
      ? Icons.check_rounded
      : Icons.close_rounded,
);

/// Identity checks the automatic decision could not settle (needs_review).
class KycQueuePage extends ConsumerStatefulWidget {
  const KycQueuePage({super.key});

  @override
  ConsumerState<KycQueuePage> createState() => _KycQueuePageState();
}

class _KycQueuePageState extends ConsumerState<KycQueuePage> {
  late Future<List<KycReview>> _queue = ref.read(adminApiProvider).kycQueue();

  void _reload() => setState(() {
    _queue = ref.read(adminApiProvider).kycQueue();
  });

  Future<void> _decide(KycReview c, bool approve) async {
    final l10n = AppLocalizations.of(context);
    final note = await askReason(
      context,
      title: approve ? l10n.consoleKycApproveTitle(c.name ?? '') : l10n.consoleKycRejectTitle(c.name ?? ''),
      body: approve ? l10n.consoleKycApproveBody : l10n.consoleKycRejectBody,
      action: approve ? l10n.consoleApprove : l10n.consoleReject,
      danger: !approve,
    );
    if (note == null) return;
    try {
      await ref.read(adminApiProvider).decideKyc(c.id, approve: approve, note: note);
      if (mounted) consoleToast(context, approve ? l10n.consoleKycApprovedToast : l10n.consoleKycRejectedToast);
    } catch (e) {
      if (mounted) consoleToast(context, messageFor(l10n, e));
    }
    _reload();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return ConsolePage(
      title: l10n.consoleKycQueue,
      subtitle: l10n.consoleKycQueueHint,
      actions: [IconButton(tooltip: l10n.consoleRefresh, onPressed: _reload, icon: const Icon(Icons.refresh_rounded))],
      children: [
        FutureBuilder<List<KycReview>>(
          future: _queue,
          builder: (context, snap) => ConsoleAsync<List<KycReview>>(
            value: snap,
            onRetry: _reload,
            isEmpty: (d) => d.isEmpty,
            empty: l10n.consoleKycEmpty,
            builder: (checks) => Column(
              children: [
                for (final c in checks)
                  Padding(
                    padding: const EdgeInsets.only(bottom: AppSpace.m),
                    child: PsCard(
                      child: Column(
                        crossAxisAlignment: CrossAxisAlignment.stretch,
                        children: [
                          Row(
                            children: [
                              Expanded(child: Text(c.name ?? c.userId, style: AppText.headline)),
                              Text(consoleDate(l10n, c.createdAt), style: AppText.footnote),
                            ],
                          ),
                          const SizedBox(height: AppSpace.s),
                          Text(
                            c.reasons.isEmpty
                                ? l10n.consoleKycNoReason
                                : c.reasons.map((r) => kycReasonLabel(l10n, r)).join(' · '),
                            style: AppText.callout,
                          ),
                          const SizedBox(height: AppSpace.m),
                          Wrap(
                            spacing: AppSpace.s,
                            runSpacing: AppSpace.s,
                            children: [
                              _check(l10n, l10n.consoleKycNic, c.nicMatches),
                              _check(l10n, l10n.consoleKycName, c.nameMatches),
                              _check(l10n, l10n.consoleKycLiveness, c.livenessPassed),
                              if (c.faceMatchBp != null)
                                PsStatusPill(
                                  label: l10n.consoleKycFace((c.faceMatchBp! / 100).toStringAsFixed(0)),
                                  tone: PsPillTone.info,
                                  icon: Icons.face_rounded,
                                ),
                            ],
                          ),
                          const SizedBox(height: AppSpace.s),
                          Text(l10n.consoleKycProvider(c.provider), style: AppText.caption),
                          const SizedBox(height: AppSpace.l),
                          Wrap(
                            spacing: AppSpace.m,
                            runSpacing: AppSpace.m,
                            children: [
                              PsButton(
                                label: l10n.consoleApprove,
                                icon: Icons.verified_user_rounded,
                                expand: false,
                                onPressed: () => _decide(c, true),
                              ),
                              PsButton(
                                label: l10n.consoleReject,
                                icon: Icons.cancel_rounded,
                                variant: PsButtonVariant.danger,
                                expand: false,
                                onPressed: () => _decide(c, false),
                              ),
                              PsButton(
                                label: l10n.consoleOpenPerson,
                                variant: PsButtonVariant.secondary,
                                expand: false,
                                onPressed: () =>
                                    Navigator.of(context)
                                        .push(MaterialPageRoute(builder: (_) => PersonPage(id: c.userId))),
                              ),
                            ],
                          ),
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}

String reportReasonLabel(AppLocalizations l10n, String r) => switch (r) {
  'scam' => l10n.consoleReasonScam,
  'pay_outside' => l10n.consoleReasonPayOutside,
  'impersonation' => l10n.consoleReasonImpersonation,
  'pyramid' => l10n.consoleReasonPyramid,
  'harassment' => l10n.consoleReasonHarassment,
  _ => l10n.consoleReasonOther,
};

/// Reports from members, most-reported targets first.
class ReportsPage extends ConsumerStatefulWidget {
  const ReportsPage({super.key});

  @override
  ConsumerState<ReportsPage> createState() => _ReportsPageState();
}

class _ReportsPageState extends ConsumerState<ReportsPage> {
  ReportStatus _status = ReportStatus.open;
  late Future<List<Report>> _reports = _load();

  Future<List<Report>> _load() => ref.read(adminApiProvider).reports(_status);

  void _reload() => setState(() {
    _reports = _load();
  });

  Future<void> _resolve(Report r, bool actioned) async {
    final l10n = AppLocalizations.of(context);
    final resolution = await askReason(
      context,
      title: actioned ? l10n.consoleReportActionTitle : l10n.consoleReportDismissTitle,
      body: actioned ? l10n.consoleReportActionBody : null,
      action: actioned ? l10n.consoleReportAction : l10n.consoleReportDismiss,
    );
    if (resolution == null) return;
    try {
      await ref.read(adminApiProvider).resolveReport(r.id, actioned: actioned, resolution: resolution);
      if (mounted) consoleToast(context, l10n.consoleReportHandledToast);
    } catch (e) {
      if (mounted) consoleToast(context, messageFor(l10n, e));
    }
    _reload();
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return ConsolePage(
      title: l10n.consoleReports,
      subtitle: l10n.consoleReportsHint,
      actions: [IconButton(tooltip: l10n.consoleRefresh, onPressed: _reload, icon: const Icon(Icons.refresh_rounded))],
      children: [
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
        FutureBuilder<List<Report>>(
          future: _reports,
          builder: (context, snap) => ConsoleAsync<List<Report>>(
            value: snap,
            onRetry: _reload,
            isEmpty: (d) => d.isEmpty,
            empty: l10n.consoleReportsEmpty,
            builder: (reports) => Column(
              children: [
                for (final r in reports)
                  Padding(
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
                              PsStatusPill(
                                label: reportReasonLabel(l10n, r.reason),
                                tone: r.reason == 'other' ? PsPillTone.neutral : PsPillTone.warning,
                                icon: Icons.flag_rounded,
                              ),
                              if (r.reportsOnTarget > 1)
                                PsStatusPill(
                                  label: l10n.consoleReportsOnTarget(r.reportsOnTarget),
                                  tone: PsPillTone.danger,
                                  icon: Icons.warning_amber_rounded,
                                ),
                              Text(consoleDate(l10n, r.createdAt), style: AppText.footnote),
                            ],
                          ),
                          const SizedBox(height: AppSpace.m),
                          Text(
                            r.targetUserName != null
                                ? l10n.consoleReportAboutPerson(r.targetUserName!, r.reporterName)
                                : l10n.consoleReportAboutCircle(r.targetCircleName ?? '—', r.reporterName),
                            style: AppText.headline,
                          ),
                          if (r.details != null) ...[
                            const SizedBox(height: AppSpace.s),
                            Text('“${r.details}”', style: AppText.body),
                          ],
                          if (r.resolution != null) ...[
                            const SizedBox(height: AppSpace.s),
                            Text(l10n.consoleResolution(r.resolution!), style: AppText.footnote),
                          ],
                          if (r.status == ReportStatus.open || r.targetUserId != null) ...[
                            const SizedBox(height: AppSpace.l),
                            Wrap(
                              spacing: AppSpace.m,
                              runSpacing: AppSpace.m,
                              children: [
                                if (r.status == ReportStatus.open) ...[
                                  PsButton(
                                    label: l10n.consoleReportAction,
                                    icon: Icons.gavel_rounded,
                                    expand: false,
                                    onPressed: () => _resolve(r, true),
                                  ),
                                  PsButton(
                                    label: l10n.consoleReportDismiss,
                                    variant: PsButtonVariant.secondary,
                                    expand: false,
                                    onPressed: () => _resolve(r, false),
                                  ),
                                ],
                                if (r.targetUserId != null)
                                  PsButton(
                                    label: l10n.consoleOpenPerson,
                                    variant: PsButtonVariant.secondary,
                                    expand: false,
                                    onPressed: () =>
                                        Navigator.of(context)
                                            .push(MaterialPageRoute(builder: (_) => PersonPage(id: r.targetUserId!))),
                                  ),
                              ],
                            ),
                          ],
                        ],
                      ),
                    ),
                  ),
              ],
            ),
          ),
        ),
      ],
    );
  }
}
