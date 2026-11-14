import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/theme/app_colors.dart';
import '../core/theme/app_typography.dart';
import '../core/widgets/ps_button.dart';
import '../core/widgets/ps_logo.dart';
import '../l10n/gen/app_localizations.dart';
import 'admin_api.dart';
import 'people_pages.dart';
import 'promos_page.dart';
import 'review_pages.dart';
import 'risk_page.dart';

class _Section {
  const _Section(this.icon, this.label, this.needs, this.page);
  final IconData icon;
  final String label;
  final StaffRole needs;
  final Widget page;
}

String roleLabel(AppLocalizations l10n, StaffRole r) => switch (r) {
  StaffRole.support => l10n.consoleRoleSupport,
  StaffRole.reviewer => l10n.consoleRoleReviewer,
  StaffRole.admin => l10n.consoleRoleAdmin,
};

/// Navigation shows only what the person's role can open; the API enforces the same rule.
class ConsoleShell extends ConsumerStatefulWidget {
  const ConsoleShell({super.key});

  @override
  ConsumerState<ConsoleShell> createState() => _ConsoleShellState();
}

class _ConsoleShellState extends ConsumerState<ConsoleShell> {
  int _index = 0;

  /// Sections are built on first visit only: opening a queue is an audited
  /// read, so nothing loads until the person actually looks.
  final _opened = <int>{0};

  void _select(int i) => setState(() {
    _index = i;
    _opened.add(i);
  });

  @override
  Widget build(BuildContext context) {
    final l10n = AppLocalizations.of(context);
    final staff = ref.watch(staffSessionProvider).staff!;
    final sections = [
      _Section(Icons.people_alt_rounded, l10n.consolePeople, StaffRole.support, const PeoplePage()),
      _Section(Icons.badge_rounded, l10n.consoleKycQueue, StaffRole.reviewer, const KycQueuePage()),
      _Section(Icons.flag_rounded, l10n.consoleReports, StaffRole.reviewer, const ReportsPage()),
      _Section(Icons.shield_rounded, l10n.consoleRisk, StaffRole.reviewer, const RiskPage()),
      _Section(Icons.redeem_rounded, l10n.consolePromos, StaffRole.admin, const PromosPage()),
    ].where((s) => staff.can(s.needs)).toList();
    final index = _index.clamp(0, sections.length - 1);
    final wide = MediaQuery.sizeOf(context).width >= 900;

    final signOut = PsButton(
      label: l10n.consoleSignOut,
      icon: Icons.logout_rounded,
      variant: PsButtonVariant.secondary,
      compact: true,
      expand: false,
      onPressed: () => ref.read(staffSessionProvider.notifier).signOut(),
    );
    final who = Text(
      '${staff.name} · ${roleLabel(l10n, staff.role)}',
      style: AppText.footnote,
      overflow: TextOverflow.ellipsis,
    );
    // each section keeps its own navigator, so person pages open inside it
    final body = IndexedStack(
      index: index,
      children: [
        for (final (i, s) in sections.indexed)
          _opened.contains(i)
              ? Navigator(onGenerateRoute: (_) => MaterialPageRoute(builder: (_) => s.page))
              : const SizedBox.shrink(),
      ],
    );

    if (wide) {
      return Scaffold(
        body: Row(
          children: [
            NavigationRail(
              extended: true,
              minExtendedWidth: 232,
              backgroundColor: AppColors.surface,
              selectedIndex: index,
              onDestinationSelected: (i) => _select(i),
              leading: Padding(
                padding: const EdgeInsets.fromLTRB(AppSpace.s, AppSpace.l, AppSpace.s, AppSpace.xl),
                child: PsLogo(onForest: false, wordmark: l10n.consoleBrand),
              ),
              trailing: Expanded(
                child: Align(
                  alignment: Alignment.bottomLeft,
                  child: Padding(
                    padding: const EdgeInsets.all(AppSpace.l),
                    child: SizedBox(
                      width: 200,
                      child: Column(
                        mainAxisSize: MainAxisSize.min,
                        crossAxisAlignment: CrossAxisAlignment.start,
                        children: [
                          who,
                          const SizedBox(height: AppSpace.s),
                          signOut,
                        ],
                      ),
                    ),
                  ),
                ),
              ),
              destinations: [
                for (final s in sections) NavigationRailDestination(icon: Icon(s.icon), label: Text(s.label)),
              ],
            ),
            const VerticalDivider(width: 1, color: AppColors.stroke),
            Expanded(child: body),
          ],
        ),
      );
    }
    return Scaffold(
      appBar: AppBar(
        backgroundColor: AppColors.surface,
        // the wordmark only where it fits next to Sign out
        title: PsLogo(onForest: false, wordmark: MediaQuery.sizeOf(context).width >= 420 ? l10n.consoleBrand : null),
        actions: [
          Padding(
            padding: const EdgeInsets.only(right: AppSpace.s),
            child: signOut,
          ),
        ],
        bottom: PreferredSize(
          preferredSize: const Size.fromHeight(24),
          child: Padding(
            padding: const EdgeInsets.only(bottom: AppSpace.xs),
            child: who,
          ),
        ),
      ),
      body: body,
      bottomNavigationBar: sections.length < 2
          ? null
          : NavigationBar(
              selectedIndex: index,
              labelBehavior: NavigationDestinationLabelBehavior.alwaysShow,
              onDestinationSelected: (i) => _select(i),
              destinations: [for (final s in sections) NavigationDestination(icon: Icon(s.icon), label: s.label)],
            ),
    );
  }
}
