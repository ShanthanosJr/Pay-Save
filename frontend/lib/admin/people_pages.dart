import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/api/error_messages.dart';
import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_card.dart';
import '../core/widgets/ps_icon_badge.dart';
import '../core/widgets/ps_list_row.dart';
import '../core/widgets/ps_section.dart';
import '../core/widgets/ps_status_badge.dart';
import '../core/widgets/ps_text_field.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'console_widgets.dart';

String kycTierLabel(AppLocalizations l10n, int tier) => switch (tier) {
  0 => l10n.consoleTierPhone,
  1 => l10n.consoleTierVerified,
  _ => l10n.consoleTierBank,
};

/// Status as icon + word (never colour alone).
Widget personStatusPill(AppLocalizations l10n, {DateTime? suspendedAt, DateTime? deletedAt}) {
  if (deletedAt != null) {
    return PsStatusPill(label: l10n.consoleStatusDeleted, tone: PsPillTone.neutral, icon: Icons.person_off_rounded);
  }
  if (suspendedAt != null) {
    return PsStatusPill(label: l10n.consoleStatusSuspended, tone: PsPillTone.danger, icon: Icons.block_rounded);
  }
  return PsStatusPill(label: l10n.consoleStatusActive, tone: PsPillTone.success, icon: Icons.check_circle_rounded);
}

/// Find a person by phone, NIC, email or id. Each person found is logged.
class PeoplePage extends ConsumerStatefulWidget {
  const PeoplePage({super.key});

  @override
  ConsumerState<PeoplePage> createState() => _PeoplePageState();
}

class _PeoplePageState extends ConsumerState<PeoplePage> {
  final _q = TextEditingController();
  Future<List<PersonHit>>? _results;

  @override
  void dispose() {
    _q.dispose();
    super.dispose();
  }

  void _search() {
    final q = _q.text.trim();
    if (q.length < 3) return;
    setState(() {
      _results = ref.read(adminApiProvider).searchPeople(q);
    });
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    return ConsolePage(
      title: l10n.consolePeople,
      subtitle: l10n.consolePeopleHint,
      children: [
        Row(
          children: [
            Expanded(
              child: PsTextField(
                label: l10n.consoleSearchLabel,
                hint: l10n.consoleSearchHint,
                controller: _q,
                textInputAction: TextInputAction.search,
                onSubmitted: (_) => _search(),
              ),
            ),
            const SizedBox(width: AppSpace.m),
            PsButton(label: l10n.consoleSearch, icon: Icons.search_rounded, expand: false, onPressed: _search),
          ],
        ),
        const SizedBox(height: AppSpace.xl),
        if (_results != null)
          FutureBuilder<List<PersonHit>>(
            future: _results,
            builder: (context, snap) => ConsoleAsync<List<PersonHit>>(
              value: snap,
              onRetry: _search,
              isEmpty: (d) => d.isEmpty,
              empty: l10n.consoleNoPeople,
              builder: (people) => Column(
                children: [
                  for (final p in people)
                    PsListRow(
                      icon: Icons.person_rounded,
                      tone: PsBadgeTone.mint,
                      title: p.name,
                      subtitle:
                          '${kycTierLabel(l10n, p.kycTier)} · ${l10n.consoleJoined(consoleDay(l10n, p.createdAt))}',
                      trailing: personStatusPill(l10n, suspendedAt: p.suspendedAt, deletedAt: p.deletedAt),
                      showChevron: true,
                      onTap: () => Navigator.of(context).push(MaterialPageRoute(builder: (_) => PersonPage(id: p.id))),
                    ),
                ],
              ),
            ),
          ),
      ],
    );
  }
}

/// One person: who they are, their plan, circles and history, and staff actions.
class PersonPage extends ConsumerStatefulWidget {
  const PersonPage({super.key, required this.id});

  final String id;

  @override
  ConsumerState<PersonPage> createState() => _PersonPageState();
}

class _PersonPageState extends ConsumerState<PersonPage> {
  late Future<Person> _person = _load();
  Future<List<AuditEntry>>? _audit;

  Future<Person> _load() => ref.read(adminApiProvider).person(widget.id);

  void _reload() => setState(() {
    _person = _load();
  });

  Future<void> _run(Future<void> Function() action, String done) async {
    final l10n = AppLocalizations.of(context);
    try {
      await action();
      if (mounted) consoleToast(context, done);
      _reload();
    } catch (e) {
      if (mounted) consoleToast(context, messageFor(l10n, e));
    }
  }

  Future<void> _suspend(Person p) async {
    final l10n = AppLocalizations.of(context);
    final reason = await askReason(
      context,
      title: l10n.consoleSuspendTitle(p.name),
      body: l10n.consoleSuspendBody,
      action: l10n.consoleSuspend,
      danger: true,
    );
    if (reason == null) return;
    await _run(() => ref.read(adminApiProvider).suspend(p.id, reason), l10n.consoleSuspendedToast);
  }

  Future<void> _unsuspend(Person p) async {
    final l10n = AppLocalizations.of(context);
    final reason = await askReason(context, title: l10n.consoleUnsuspendTitle(p.name), action: l10n.consoleUnsuspend);
    if (reason == null) return;
    await _run(() => ref.read(adminApiProvider).unsuspend(p.id, reason), l10n.consoleUnsuspendedToast);
  }

  Future<void> _grant(Person p) async {
    final l10n = AppLocalizations.of(context);
    final days = TextEditingController(text: '30');
    final reason = TextEditingController();
    final form = GlobalKey<FormState>();
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(l10n.consoleGrantTitle(p.name), style: AppText.section),
        content: SizedBox(
          width: 460,
          child: Form(
            key: form,
            child: Column(
              mainAxisSize: MainAxisSize.min,
              children: [
                PsTextField(
                  label: l10n.consoleGrantDays,
                  controller: days,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  validator: (v) {
                    final n = int.tryParse(v ?? '');
                    return n == null || n < 1 || n > 730 ? l10n.consoleDaysRange : null;
                  },
                ),
                const SizedBox(height: AppSpace.m),
                PsTextField(
                  label: l10n.consoleReasonLabel,
                  hint: l10n.consoleReasonHint,
                  controller: reason,
                  maxLines: 3,
                  maxLength: 500,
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
            onPressed: () => Navigator.of(ctx).pop(false),
          ),
          PsButton(
            label: l10n.consoleGrant,
            expand: false,
            onPressed: () {
              if (form.currentState!.validate()) Navigator.of(ctx).pop(true);
            },
          ),
        ],
      ),
    );
    if (ok != true) return;
    await _run(
      () => ref
          .read(adminApiProvider)
          .grantPlan(p.id, planCode: 'pro', days: int.parse(days.text), reason: reason.text.trim()),
      l10n.consoleGrantedToast,
    );
  }

  Future<void> _endGrant(PlanGrant g) async {
    final l10n = AppLocalizations.of(context);
    final reason = await askReason(
      context,
      title: l10n.consoleEndGrantTitle,
      body: l10n.consoleEndGrantBody,
      action: l10n.consoleEndGrant,
      danger: true,
    );
    if (reason == null) return;
    await _run(() => ref.read(adminApiProvider).endGrant(g.id, reason), l10n.consoleEndedGrantToast);
  }

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final staff = ref.watch(staffSessionProvider).staff!;
    final admin = staff.can(StaffRole.admin);
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppColors.canvas,
        leading: BackButton(onPressed: () => Navigator.of(context).pop()),
        title: Text(l10n.consolePerson, style: AppText.headline),
      ),
      body: FutureBuilder<Person>(
        future: _person,
        builder: (context, snap) => ConsolePage(
          title: snap.data?.name ?? l10n.consolePerson,
          subtitle: snap.data == null ? null : l10n.consolePersonLogged,
          actions: [
            if (snap.data != null)
              personStatusPill(l10n, suspendedAt: snap.data!.suspendedAt, deletedAt: snap.data!.deletedAt),
          ],
          children: [
            ConsoleAsync<Person>(
              value: snap,
              onRetry: _reload,
              builder: (p) => Column(
                crossAxisAlignment: CrossAxisAlignment.stretch,
                children: [
                  PsCard(
                    child: Column(
                      crossAxisAlignment: CrossAxisAlignment.stretch,
                      children: [
                        ConsoleField(label: l10n.consolePhone, value: p.phone ?? '—'),
                        ConsoleField(label: l10n.consoleNic, value: p.nicMasked ?? '—'),
                        ConsoleField(label: l10n.consoleEmail, value: p.email ?? '—'),
                        ConsoleField(label: l10n.consoleIdentity, value: kycTierLabel(l10n, p.kycTier)),
                        ConsoleField(label: l10n.consoleJoinedLabel, value: consoleDay(l10n, p.createdAt)),
                        ConsoleField(
                          label: l10n.consoleReportsLabel,
                          value: l10n.consoleReportsCounts(p.reportsAgainst, p.reportsMade),
                        ),
                        ConsoleField(label: l10n.consoleUserId, value: p.id),
                        if (p.bannedReason != null) ConsoleField(label: l10n.consoleBanReason, value: p.bannedReason!),
                      ],
                    ),
                  ),
                  if (admin && p.deletedAt == null) ...[
                    const SizedBox(height: AppSpace.l),
                    Wrap(
                      spacing: AppSpace.m,
                      runSpacing: AppSpace.m,
                      children: [
                        if (p.suspendedAt == null)
                          PsButton(
                            label: l10n.consoleSuspend,
                            icon: Icons.block_rounded,
                            variant: PsButtonVariant.danger,
                            expand: false,
                            onPressed: () => _suspend(p),
                          )
                        else
                          PsButton(
                            label: l10n.consoleUnsuspend,
                            icon: Icons.lock_open_rounded,
                            variant: PsButtonVariant.secondary,
                            expand: false,
                            onPressed: () => _unsuspend(p),
                          ),
                        PsButton(
                          label: l10n.consoleGrantPro,
                          icon: Icons.workspace_premium_rounded,
                          variant: PsButtonVariant.secondary,
                          expand: false,
                          onPressed: () => _grant(p),
                        ),
                      ],
                    ),
                  ],
                  const SizedBox(height: AppSpace.xxl),
                  PsSectionHeader(title: l10n.consolePlanSection),
                  PsListRow(
                    icon: Icons.workspace_premium_rounded,
                    tone: p.planCode == 'free' ? PsBadgeTone.mint : PsBadgeTone.forest,
                    title: p.planCode == 'free' ? l10n.planFreeName : l10n.planProName,
                    subtitle: p.planUntil == null
                        ? l10n.planFreeForever
                        : l10n.planUntil(consoleDay(l10n, p.planUntil!)),
                  ),
                  for (final g in p.grants)
                    PsListRow(
                      icon: g.running ? Icons.play_circle_rounded : Icons.history_rounded,
                      tone: PsBadgeTone.neutral,
                      title: '${g.planCode} · ${grantSourceLabel(l10n, g.source)}',
                      subtitle: [
                        '${consoleDay(l10n, g.startsAt)} – ${consoleDay(l10n, g.endedAt ?? g.endsAt)}',
                        if (g.endReason != null) g.endReason!,
                      ].join(' · '),
                      trailing: admin && g.running
                          ? PsButton(
                              label: l10n.consoleEndGrant,
                              variant: PsButtonVariant.secondary,
                              compact: true,
                              expand: false,
                              onPressed: () => _endGrant(g),
                            )
                          : null,
                    ),
                  const SizedBox(height: AppSpace.xxl),
                  PsSectionHeader(title: l10n.consoleCirclesSection),
                  if (p.circles.isEmpty) Text(l10n.consoleNoCircles, style: AppText.footnote),
                  for (final c in p.circles)
                    PsListRow(
                      icon: Icons.groups_rounded,
                      tone: PsBadgeTone.mint,
                      title: c.name,
                      subtitle: l10n.consoleCircleLine(
                        c.role == 'organizer' ? l10n.consoleOrganizer : l10n.consoleMember,
                        c.members,
                        circleStatusLabel(l10n, c.status),
                      ),
                    ),
                  if (admin) ...[
                    const SizedBox(height: AppSpace.xxl),
                    PsSectionHeader(
                      title: l10n.consoleAuditSection,
                      trailing: _audit == null
                          ? PsButton(
                              label: l10n.consoleShowAudit,
                              variant: PsButtonVariant.secondary,
                              compact: true,
                              expand: false,
                              onPressed: () => setState(() {
                                _audit = ref.read(adminApiProvider).audit('user', p.id);
                              }),
                            )
                          : null,
                    ),
                    if (_audit != null)
                      FutureBuilder<List<AuditEntry>>(
                        future: _audit,
                        builder: (context, s) => ConsoleAsync<List<AuditEntry>>(
                          value: s,
                          onRetry: () => setState(() {
                            _audit = ref.read(adminApiProvider).audit('user', p.id);
                          }),
                          builder: (entries) => Column(
                            children: [
                              for (final e in entries)
                                PsListRow(
                                  icon: Icons.receipt_long_rounded,
                                  tone: PsBadgeTone.neutral,
                                  title: '${e.action} · ${e.staffName}',
                                  subtitle: [consoleDate(l10n, e.at), if (e.reason != null) e.reason!].join(' · '),
                                ),
                            ],
                          ),
                        ),
                      ),
                  ],
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

String grantSourceLabel(AppLocalizations l10n, String source) => switch (source) {
  'promo' => l10n.consoleSourcePromo,
  'staff' => l10n.consoleSourceStaff,
  'payment' => l10n.consoleSourcePayment,
  _ => source,
};

String circleStatusLabel(AppLocalizations l10n, String status) => switch (status) {
  'draft' => l10n.consoleCircleDraft,
  'active' => l10n.consoleCircleActive,
  'completed' => l10n.consoleCircleCompleted,
  'cancelled' => l10n.consoleCircleCancelled,
  _ => status,
};
